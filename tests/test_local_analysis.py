"""The analysis made on a user's computer, and how the server accepts it."""

import asyncio
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from test_measurement import (
    HELLO,
    SHOP,
    bearer,
    claim,
    database,
    login,
    payload,
    poll,
    results,
    run_test,
    status,
    with_shop,
)

from cascadegraph_runtime.local_analysis import report_for
from cascadegraph_runtime.security import ROOT

__all__ = ["database"]
TOOL = ROOT / "tools/cascadegraph-measure"
SECRET = "canary-password-9c1f"


def project(root: Path, files=SHOP):
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text)
    return root


def report(root, compose="compose.yaml", calls=()):
    return asyncio.run(report_for(root, compose, list(calls)))


def test_the_report_holds_results_and_no_source(tmp_path):
    compose = SHOP["compose.yaml"] + f"    environment:\n      DB_PASSWORD: {SECRET}\n"
    files = {**SHOP, "compose.yaml": compose, ".env": f"TOKEN={SECRET}", "broken.py": f"def (:  # {SECRET}"}
    result = report(project(tmp_path, files))
    text = json.dumps(result)
    assert SECRET not in text
    assert not any(line.strip() in text for line in SHOP["gateway/app.py"].splitlines() if len(line) > 20)
    assert [node["id"] for node in result["nodes"]] == ["gateway", "orders", "inventory"]
    assert [edge["id"] for edge in result["edges"]] == ["gateway--orders", "orders--inventory"]
    assert all(edge["policy_ids"] for edge in result["edges"])
    assert sorted(policy["max_total_attempts"] for policy in result["policies"]) == [2, 3]
    assert any(finding["category"] == "security" for finding in result["findings"])
    assert result["edges"][0]["evidence"][0]["line_start"] and result["edges"][0]["evidence"][0]["excerpt"] == ""


def test_only_the_compose_file_in_use_is_read_and_keeps_its_name(tmp_path):
    files = {**SHOP, "deploy.yaml": SHOP["compose.yaml"], "compose.yaml": "services: {other: {image: x}}\n"}
    result = report(project(tmp_path, files), "deploy.yaml")
    assert "other" not in [node["id"] for node in result["nodes"]]
    assert result["nodes"][0]["evidence"][0]["path"] == "deploy.yaml"


def test_calls_the_tool_read_appear_when_the_client_code_is_not_understood(tmp_path):
    result = report(project(tmp_path, {"compose.yaml": SHOP["compose.yaml"]}), calls=["gateway>orders", "gateway>nowhere"])
    assert [(edge["id"], edge["policy_ids"]) for edge in result["edges"]] == [("gateway--orders", [])]


def test_the_modules_built_into_the_tool_are_enough(tmp_path):
    names = re.findall(r'module!\("(\w+\.py)"\)', (TOOL / "src/analyzer.rs").read_text())
    package = tmp_path / "cascadegraph_runtime"
    package.mkdir()
    (package / "__init__.py").write_text("")
    for name in names:
        (package / name).write_text((ROOT / "src/cascadegraph_runtime" / name).read_text())
    script = (
        "import sys, cascadegraph_runtime as package\n"
        "assert list(package.__path__) == [sys.argv[1]]\n"
        "from cascadegraph_runtime import local_analysis\n"
        "sys.exit(local_analysis.main(sys.argv[2:]))\n"
    )
    run = subprocess.run(
        [sys.executable, "-c", script, str(package), str(ROOT / "sample-app"), "compose.yaml"],
        cwd=tmp_path, env={**os.environ, "PYTHONPATH": str(tmp_path)}, capture_output=True, text=True, check=False,
    )
    assert run.returncode == 0, run.stderr
    assert json.loads(run.stdout)["edges"]


def test_the_analyzer_dependencies_match_the_lock_file():
    locked = dict(re.findall(r'name = "([^"]+)"\nversion = "([^"]+)"', (ROOT / "uv.lock").read_text()))
    pinned = re.findall(r"^([a-z0-9-]+)==(\S+)", (TOOL / "analyzer-requirements.txt").read_text(), re.MULTILINE)
    assert pinned and all(locked[name] == version for name, version in pinned)


def send(tool, token, body):
    return tool.post("/api/v1/agent/analysis", json=body, headers=bearer(token))


def test_a_connected_computer_gets_the_graph_simulation_and_report(tmp_path):
    made = asyncio.run(report_for(project(tmp_path), "compose.yaml", []))

    async def check(browser, tool, uploaded):
        started = await login(tool)
        aid = (await claim(browser, started["code"])).json()["analysis_id"]
        token = (await status(tool, started)).json()["token"]
        await poll(tool, token)
        assert (await send(tool, "wrong.token", made)).status_code == 401
        assert (await send(tool, token, made)).status_code == 201

        url = f"/api/v1/analyses/{aid}"
        stored = (await browser.get(url)).json()
        assert stored["source_type"] == "computer" and stored["local_fingerprint"] == made["fingerprint"]
        assert stored["edges"] and stored["policies"] and stored["agent"]
        simulated = await browser.post(f"{url}/simulations", json={})
        assert simulated.status_code == 201, simulated.text
        assert (await browser.get(f"{url}/report")).json()["simulations"]

        job = (await run_test(browser, aid, kind="retries", requests=2)).json()
        await poll(tool, token)
        assert (await results(tool, token, {"job_id": job["id"], "retries": payload()})).status_code == 201
        measured = (await browser.get(url)).json()["user_measurement"]
        assert not measured["prediction_unavailable"] and measured["scenarios"][0]["predicted"]

        # An unchanged project keeps what its owner confirmed.
        policy = stored["policies"][0]["id"]
        confirmed = await browser.patch(f"{url}/policies/{policy}", json={"max_total_attempts": 4, "note": "checked"})
        assert confirmed.status_code == 200, confirmed.text
        assert (await send(tool, token, made)).status_code == 201
        assert (await browser.get(url)).json()["policies"][0]["confirmed"]

        # An analysis of uploaded source is never replaced by one from the computer.
        again = await login(tool, HELLO)
        assert (await claim(browser, again["code"], uploaded)).status_code == 201
        other = (await status(tool, again)).json()["token"]
        before = (await browser.get(f"/api/v1/analyses/{uploaded}")).json()
        assert (await send(tool, other, made)).status_code == 201
        after = (await browser.get(f"/api/v1/analyses/{uploaded}")).json()
        assert after["local_fingerprint"] is None and after["fingerprint"] == before["fingerprint"]
        assert after["edges"] == before["edges"]

    asyncio.run(with_shop(check))


def test_a_report_with_source_text_or_broken_references_is_refused(tmp_path):
    made = asyncio.run(report_for(project(tmp_path), "compose.yaml", []))

    async def check(browser, tool, aid):
        started = await login(tool)
        await claim(browser, started["code"])
        token = (await status(tool, started)).json()["token"]
        with_source = json.loads(json.dumps(made))
        with_source["nodes"][0]["evidence"][0]["excerpt"] = "password = 'hunter2'"
        unknown_policy = json.loads(json.dumps(made))
        unknown_policy["edges"][0]["policy_ids"] = ["missing"]
        long_text = {**made, "assumptions": ["x" * 601]}
        for bad in (with_source, unknown_policy, long_text, {**made, "source": "x"}):
            assert (await send(tool, token, bad)).status_code == 422
        # Larger than other requests may be, but still bounded.
        big = {**made, "findings": made["findings"] + [
            {"severity": "info", "title": "t", "detail": "y" * 500, "evidence": []}] * 150}
        assert (await send(tool, token, big)).status_code == 201
        huge = {**made, "assumptions": ["z" * 600000]}
        assert (await send(tool, token, huge)).status_code == 413

    asyncio.run(with_shop(check))

