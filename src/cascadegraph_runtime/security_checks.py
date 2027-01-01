"""Fixed rules for serious Compose misconfigurations. Source is read, never run."""

import re
from pathlib import PurePosixPath

import yaml

from .parsers import evidence
from .security import SECRET_NAME, InputError, safe_yaml

MAX_FINDINGS = 50
COMPOSE_NAME = re.compile(r"(docker-)?compose(\.[\w-]+)?\.ya?ml")
# Names that mention a secret but hold a location, lifetime or setting instead.
NOT_A_SECRET = re.compile(
    r"(?i)(_file|_path|_url|_uri|_id|_name|_header|_algorithm|_length|_ttl|_lifetime|_seconds|_minutes|_days"
    r"|_expir\w*|max_tokens)$"
)
URL_PASSWORD = re.compile(r"[a-z][a-z0-9+.-]*://[^\s/:@]*:([^\s/]+)@", re.I)
# ${NAME}, ${NAME:?message} and $NAME take the value from outside the file.
REFERENCE = re.compile(r"\$(\{\w+(:?\?[^}]*)?\}|\w+)")
TRUE = {"true", "yes", "on"}
HARMLESS_ETC = {"/etc/localtime", "/etc/timezone", "/etc/ssl/certs"}


def is_compose(path: str) -> bool:
    return bool(COMPOSE_NAME.fullmatch(PurePosixPath(path).name))


def _pairs(node):
    return [(k.value, v) for k, v in node.value] if isinstance(node, yaml.MappingNode) else []


def _items(node):
    return node.value if isinstance(node, yaml.SequenceNode) else []


def _text(node) -> str:
    return node.value if isinstance(node, yaml.ScalarNode) else ""


def _literal(value: str) -> bool:
    """True when something secret-shaped is written in the file itself."""
    return bool(REFERENCE.sub("", value).strip()) and value.lower() not in TRUE | {"false", "no", "off"}


def _environment(node):
    """(name, value, value node, replacement prefix) for both Compose spellings."""
    for name, value in _pairs(node):
        yield name, "" if value.tag.endswith(":null") else _text(value), value, ""
    for item in _items(node):
        name, separator, value = _text(item).partition("=")
        if separator:
            yield name, value, item, f"{name}="


def _volume(node) -> str:
    """The host side of a mount, or an empty string for container-only volumes."""
    if isinstance(node, yaml.MappingNode):
        return _text(dict(_pairs(node)).get("source"))
    match = re.match(r"((?:\$\{[^}]*\}|[^:])+):", _text(node))
    return match[1] if match else ""


def _service_problems(name, config, masks):
    """Yield (severity, title, detail, node) and record the values to hide."""
    fields = dict(_pairs(config))
    if _text(fields.get("privileged")).lower() in TRUE:
        yield ("error", "Privileged container",
               f"{name}: privileged: true gives the container close to full control of the host. Remove it.",
               fields["privileged"])
    for key, value, node, prefix in _environment(fields.get("environment")):
        label = f"{name}: {key[:80]}"
        url = URL_PASSWORD.search(value)
        if url and _literal(url[1]):
            masks.append((node, f"{prefix}[REDACTED]"))
            yield ("error", "Password written in a connection URL",
                   f"{label} contains a password. Supply it from outside the file, and change it if the file was shared.",
                   node)
        elif SECRET_NAME.search(key) and not NOT_A_SECRET.search(key) and _literal(value):
            masks.append((node, f"{prefix}[REDACTED]"))
            yield ("error", "Secret written in the Compose file",
                   f"{label} has its value in the file. Use an untracked .env file or a secrets manager, "
                   "and change the value if the file was shared.", node)
        elif key.upper().endswith("DEBUG") and value.lower() in TRUE | {"1"}:
            yield ("warning", "Debug mode enabled",
                   f"{label} is on and can expose internal details. Turn it off outside development.", node)
    for item in _items(fields.get("volumes")):
        source = _volume(item)
        path = source.rstrip("/") or source
        if path.endswith("docker.sock"):
            yield ("error", "Docker socket mounted",
                   f"{name}: access to the Docker socket amounts to control of the host.", item)
        elif path in {"/", "~", "$HOME", "${HOME}", "/etc", "/root"} or (path.startswith("/etc/") and path not in HARMLESS_ETC):
            yield ("error", "Sensitive host directory mounted",
                   f"{name}: {source[:80]} is shared with the container. Mount only the files it needs.", item)
        elif path in {".", "..", "$PWD", "${PWD}"}:
            yield ("warning", "Whole project directory mounted",
                   f"{name}: files such as .env and .git are exposed to the container. Mount only the needed folder.",
                   item)
    for item in _items(fields.get("cap_add")):
        capability = _text(item).upper().removeprefix("CAP_")
        if capability in {"ALL", "SYS_ADMIN"}:
            yield ("error", "Powerful Linux capability added",
                   f"{name}: {capability} allows actions that can affect the host. Remove it.", item)
    for key, title in (("network_mode", "Host network shared"), ("pid", "Host process list shared")):
        if _text(fields.get(key)) == "host":
            yield ("warning", title, f"{name}: {key}: host removes isolation from the host.", fields[key])


def _mask(text: str, masks) -> str:
    """Replace secret values by position, keeping line numbers unchanged."""
    for node, replacement in sorted(masks, key=lambda m: m[0].start_mark.index, reverse=True):
        start, end = node.start_mark.index, node.end_mark.index
        text = text[:start] + replacement + "\n" * text[start:end].count("\n") + text[end:]
    return text


def scan_compose(path: str, text: str) -> tuple[list[dict], str]:
    """Return findings for one Compose file and a copy of it with secrets hidden."""
    try:
        safe_yaml(text)  # Rejects aliases, duplicate keys and oversized input first.
        root = yaml.compose(text, Loader=yaml.SafeLoader)
    except (InputError, yaml.YAMLError, ValueError, RecursionError):
        return [{"severity": "warning", "title": "Security checks could not read a Compose file",
                 "detail": f"{path}: it was not checked.", "evidence": []}], text
    masks, problems = [], []
    for name, config in _pairs(dict(_pairs(root)).get("services")):
        problems.extend(_service_problems(str(name)[:80], config, masks))
    shown = _mask(text, masks)
    findings = []
    for severity, title, detail, node in problems[:MAX_FINDINGS]:
        line = node.start_mark.line + 1
        excerpt = evidence(path, shown, line)
        excerpt.sha256 = evidence(path, text).sha256  # Identify the file as submitted.
        findings.append({"severity": severity, "title": title, "detail": detail, "evidence": [excerpt]})
    if len(problems) > MAX_FINDINGS:
        findings.append({"severity": "warning", "title": "More security problems not listed",
                         "detail": f"{path}: only the first {MAX_FINDINGS} are shown.", "evidence": []})
    return findings, shown
