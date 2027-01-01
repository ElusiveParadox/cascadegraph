"""Analyzes a project on its owner's computer and prints results without source text.

The measuring tool runs this in a container with no network and the project
mounted read-only: `python -m cascadegraph_runtime.local_analysis /project compose.yaml [caller>target ...]`.
Only what it prints leaves the computer.
"""

import asyncio
import json
import os
import sys
from pathlib import Path

from .analysis import analyze
from .models import Analysis, DependencyEdge, ProjectReport
from .parsers import yaml_service_evidence
from .security import (
    IGNORED,
    MAX_FILE,
    MAX_FILES,
    MAX_SOURCE,
    InputError,
    supported_source,
    validate_source_path,
)

COMPOSE_NAMES = {"compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"}
MAX_OUTPUT = 500 * 1024


def read_project(root: Path, compose: str) -> tuple[dict[str, str], int]:
    """The files an upload would keep, and how many supported files had to be left out."""
    files, skipped, total = {}, 0, 0
    for directory, folders, names in os.walk(root):
        folders[:] = sorted(f for f in folders if f not in IGNORED and not f.startswith(".env"))
        for name in sorted(names):
            file = Path(directory, name)
            path = file.relative_to(root).as_posix()
            chosen = path == compose
            # Other Compose files are not the ones being run.
            if not chosen and (name in COMPOSE_NAMES or not supported_source(path)):
                continue
            if file.is_symlink() or not file.is_file():
                continue
            try:
                validate_source_path(path)
                if file.stat().st_size > MAX_FILE:
                    raise InputError("too large")
                text = file.read_bytes().decode("utf-8")
                if "\0" in text:
                    raise InputError("binary")
            except (OSError, ValueError):
                skipped += 1
                continue
            total += len(text.encode())
            if total > MAX_SOURCE or len(files) >= MAX_FILES:
                raise InputError("This project has more source than the analyzer reads (2000 files, 20 MiB)")
            files[path] = text
    return files, skipped


def add_observed_calls(result: Analysis, files: dict[str, str], calls: list[str]) -> None:
    """Adds `caller>target` pairs the tool read from the resolved Compose settings.

    They show the calls of services whose client code is not read. No retry policy
    is attached to them.
    """
    services = {node.id for node in result.nodes}
    for call in calls:
        caller, _, target = call.partition(">")
        edge_id = f"{caller}--{target}"
        if caller not in services or target not in services or any(e.id == edge_id for e in result.edges):
            continue
        result.edges.append(DependencyEdge(
            id=edge_id, source=caller, target=target, evidence_kind="endpoint_setting",
            evidence=[yaml_service_evidence("compose.yaml", files["compose.yaml"], caller)],
        ))
        result.findings = [f for f in result.findings if f.title != "No evidence-backed call edges"]
    result.edges = result.edges[:40]


def _clean(value, renamed):
    """Drops every source excerpt and bounds every text and list."""
    if isinstance(value, dict):
        result = {str(k)[:200]: _clean(v, renamed) for k, v in value.items()}
        if "excerpt" in result:
            result["excerpt"] = ""
            result["path"] = renamed.get(result["path"], result["path"])
        if "evidence" in result:
            result["evidence"] = result["evidence"][:20]
        return result
    if isinstance(value, list):
        return [_clean(item, renamed) for item in value]
    return value[:600] if isinstance(value, str) else value


async def report_for(root: Path, compose: str, calls: list[str]) -> dict:
    files, skipped = read_project(root, compose)
    if compose not in files:
        raise InputError("The Compose file could not be read")
    renamed = {}
    if compose != "compose.yaml":
        files["compose.yaml"] = files.pop(compose)
        renamed["compose.yaml"] = compose
    result = await analyze(files, "project", "computer")
    add_observed_calls(result, files, calls)
    for finding in result.findings:
        # A parser's error message can quote the source it failed on.
        if finding.title == "Unsupported source file":
            finding.detail = f"{finding.detail.split(':', 1)[0]}: the supported parsers could not read it."
    assumptions = [
        "Static references and explicit declarations are not observations of runtime traffic.",
        "Analyzed on the owner's computer. The server received these results, not the source, and cannot verify them.",
        "Analyses expire after 24 hours.",
    ]
    if skipped:
        assumptions.append(f"{skipped} files were left out: over 512 KiB, not UTF-8 text or unreadable.")
    data = result.model_dump()
    data["assumptions"] = assumptions
    data["findings"] = data["findings"][:200]
    data = {key: data[key] for key in ProjectReport.model_fields}
    return ProjectReport.model_validate(_clean(data, renamed)).model_dump()


def main(arguments: list[str]) -> int:
    root, compose, calls = Path(arguments[0]), arguments[1], arguments[2:]
    try:
        output = json.dumps(asyncio.run(report_for(root, compose, calls)), separators=(",", ":"))
        if len(output.encode()) > MAX_OUTPUT:
            raise InputError("The results of this project are too large to send")
    except InputError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except Exception as exc:
        # The message could quote source, so only the kind of error is shown.
        print(f"This project could not be analyzed ({type(exc).__name__})", file=sys.stderr)
        return 1
    print(output)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
