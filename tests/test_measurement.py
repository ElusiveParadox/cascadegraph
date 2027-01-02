"""The login code, the connected tool, queued tests and the like-for-like prediction."""

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from cascadegraph_runtime import pairing, store
from cascadegraph_runtime.analysis import analyze
from cascadegraph_runtime.app import app, lifespan, logins

CLIENT = """import os
import requests
from tenacity import retry, stop_after_attempt, wait_fixed

BASE = os.environ["{variable}"]


@retry(stop=stop_after_attempt({attempts}), wait=wait_fixed(0.1))
def {name}():
    response = requests.get(f"{{BASE}}/x", timeout=2)
    response.raise_for_status()
"""
SHOP = {
    "compose.yaml": """services:
  gateway:
    build: ./gateway
    environment:
      ORDERS_URL: http://orders:8000
  orders:
    build: ./orders
    environment:
      INVENTORY_URL: http://inventory:8000
  inventory:
    image: example
""",
    "gateway/app.py": CLIENT.format(variable="ORDERS_URL", attempts=3, name="fetch_order"),
    "orders/app.py": CLIENT.format(variable="INVENTORY_URL", attempts=2, name="fetch_stock"),
}


def scenario(fault, target, to_orders, to_inventory, **extra):
    return {
        "fault": fault, "target": target, "statuses": [200, 200], "durations_ms": [5, 6], **extra,
        "calls": [
            {"caller": "gateway", "target": "orders", "attempts": [to_orders] * 2},
            {"caller": "orders", "target": "inventory", "attempts": [to_inventory] * 2},
        ],
    }


def payload(**changes):
    body = {
        "schema_version": 1, "tool_version": "0.1.0", "entry_service": "gateway", "requests_per_scenario": 2,
        "scenarios": [
            scenario("none", None, 1, 1),
            scenario("error", "inventory", 3, 6),
            scenario("error", "orders", 3, 0),
        ],
    }
    body.update(changes)
    return body


@pytest.fixture(autouse=True)
def database(monkeypatch, tmp_path):
    monkeypatch.setenv("CASCADEGRAPH_DB_PATH", str(tmp_path / "measure.sqlite3"))
    monkeypatch.setenv("LLM_ENABLED", "false")
    # Fresh middleware state, so one test's requests do not count against the next.
    app.middleware_stack = None
    logins.pending.clear()


async def with_shop(check):
    """Runs `check(browser, tool, analysis_id)` against an app holding the demo shop."""
    async with lifespan(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as browser:
            # A separate client without cookies, like the command-line tool.
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as tool:
                await browser.get("/api/v1/analyses")
                result = await analyze(SHOP, "shop", "archive", False, None)
                await app.state.storage.run(
                    store.save_analysis, browser.cookies["cg_session"], result.model_dump(), mutation=True)
                await check(browser, tool, result.id)


HELLO = {"tool_version": "0.2.0", "entry_service": "gateway", "targets": ["inventory", "orders"]}


def bearer(code):
    return {"Authorization": f"Bearer {code}"}


async def login(tool, hello=HELLO):
    response = await tool.post("/api/v1/agent/login", json=hello)
    assert response.status_code == 201, response.text
    return response.json()


def status(tool, started):
    return tool.post("/api/v1/agent/login/status", headers=bearer(f"{started['code']}.{started['secret']}"))


def claim(browser, code, aid=None):
    """As the web page sends it: only the code's SHA-256."""
    body = {"code_sha256": hashlib.sha256(code.encode()).hexdigest(), "analysis_id": aid}
    return browser.post("/api/v1/connections", json=body)


def poll(tool, token):
    return tool.post("/api/v1/agent/poll", headers=bearer(token))


def results(tool, token, body):
    return tool.post("/api/v1/agent/results", json=body, headers=bearer(token))


async def connected(browser, tool, aid):
    started = await login(tool)
    response = await claim(browser, started["code"], aid)
    assert response.status_code == 201, response.text
    token = (await status(tool, started)).json()["token"]
    assert (await poll(tool, token)).json() == {"job": None}
    return token


async def run_test(browser, aid, **test):
    return await browser.post(f"/api/v1/analyses/{aid}/test-runs", json=test)


async def read(browser, aid):
    return (await browser.get(f"/api/v1/analyses/{aid}")).json()


async def change_agent(browser, aid, **changes):
    data = await read(browser, aid)
    data["agent"].update(changes)
    await app.state.storage.run(store.save_analysis, browser.cookies["cg_session"], data, mutation=True)


LONG_AGO = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
STRESS = {"kind": "stress", "requests": 10, "concurrency": 5, "fault": "error", "target": "inventory"}


def load(**changes):
    body = {
        "requests": 10, "elapsed_ms": 900, "p50_ms": 40, "p95_ms": 80, "p99_ms": 90, "max_ms": 90,
        "statuses": [{"status": 200, "count": 7}, {"status": 500, "count": 3}],
        "calls": [
            {"caller": "gateway", "target": "orders", "total": 30},
            {"caller": "orders", "target": "inventory", "total": 60},
        ],
    }
    body.update(changes)
    return body


def test_retry_check_runs_through_the_connection_and_matches_the_prediction():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        queued = await run_test(browser, aid, kind="retries", requests=2)
        assert queued.status_code == 202, queued.text
        job = (await poll(tool, token)).json()["job"]
        assert (job["id"], job["status"], job["requests"]) == (queued.json()["id"], "running", 2)
        assert (await poll(tool, token)).json() == {"job": None}, "a job is handed out once"

        body = {"job_id": job["id"], "retries": payload()}
        assert (await results(tool, token, body)).status_code == 201
        assert (await results(tool, token, body)).status_code == 409
        assert not tool.cookies, "the tool gets no browser session"

        stored = await read(browser, aid)
        assert stored["agent"]["job"] is None
        predicted = [s["predicted"] for s in stored["user_measurement"]["scenarios"]]
        assert predicted == [
            {"inventory": 1, "orders": 1},
            {"inventory": 6, "orders": 3},
            {"inventory": 0, "orders": 3},
        ]

    asyncio.run(with_shop(check))


def test_stress_results_carry_the_test_settings_and_keep_the_latest_five():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        for number in range(6):
            assert (await run_test(browser, aid, **STRESS)).status_code == 202
            job = (await poll(tool, token)).json()["job"]
            sent = await results(tool, token, {"job_id": job["id"], "stress": load(elapsed_ms=number)})
            assert sent.status_code == 201, sent.text

        runs = (await read(browser, aid))["stress_runs"]
        assert [run["elapsed_ms"] for run in runs] == [5, 4, 3, 2, 1]
        assert (runs[0]["planned_requests"], runs[0]["concurrency"], runs[0]["target"]) == (10, 5, "inventory")
        assert runs[0]["predicted"] == {"inventory": 6, "orders": 3}
        report = (await browser.get(f"/api/v1/analyses/{aid}/report")).json()
        assert report["analysis"]["agent"] is None, "the connection is not part of an exported report"

    asyncio.run(with_shop(check))


def test_a_login_code_is_twelve_capitals_and_digits_and_waits_for_the_user():
    async def check(browser, tool, aid):
        started = await login(tool)
        assert len(started["code"]) == 12 and set(started["code"]) <= set(pairing.ALPHABET)
        assert (await status(tool, started)).json() == {"token": None, "expires_at": None, "expires_in": None}
        assert started["code"] not in logins.pending, "the server keeps no readable code"
        plain = await browser.post("/api/v1/connections", json={"code": started["code"], "analysis_id": aid})
        assert plain.status_code == 422, "the code itself is not accepted"
        assert (await claim(browser, started["code"], aid)).json() == {"analysis_id": aid}
        token = (await status(tool, started)).json()["token"]
        # A lost reply does not strand the tool.
        assert (await status(tool, started)).json()["token"] == token
        assert (await poll(tool, token)).json() == {"job": None}

    asyncio.run(with_shop(check))


def test_a_connection_lasts_six_hours_unless_the_owner_ends_it():
    async def check(browser, tool, aid):
        before = datetime.now(UTC)
        token = await connected(browser, tool, aid)
        expires = datetime.fromisoformat((await read(browser, aid))["agent"]["expires_at"])
        assert timedelta(hours=6) <= expires - before < timedelta(hours=6, minutes=1)
        assert (await browser.delete(f"/api/v1/analyses/{aid}/agent")).status_code == 204
        assert (await poll(tool, token)).status_code == 401

    asyncio.run(with_shop(check))


def test_a_connection_does_not_outlast_its_analysis():
    async def check(browser, tool, aid):
        data = await read(browser, aid)
        data["expires_at"] = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
        await app.state.storage.run(store.save_analysis, browser.cookies["cg_session"], data, mutation=True)
        await connected(browser, tool, aid)
        assert (await read(browser, aid))["agent"]["expires_at"] == data["expires_at"]

    asyncio.run(with_shop(check))


def test_the_code_alone_cannot_collect_the_token():
    async def check(browser, tool, aid):
        started = await login(tool)
        assert (await claim(browser, started["code"], aid)).status_code == 201
        for secret in ("guess", started["code"]):
            assert (await status(tool, {**started, "secret": secret})).status_code == 401
        assert (await poll(tool, f"{aid}.{started['secret']}")).status_code == 401

    asyncio.run(with_shop(check))


def test_wrong_used_and_expired_codes_are_refused():
    async def check(browser, tool, aid):
        started = await login(tool)
        assert (await claim(browser, "A" * 12, aid)).status_code == 422
        assert (await claim(browser, started["code"], aid)).status_code == 201
        assert (await claim(browser, started["code"], aid)).status_code == 422
        late = await login(tool)
        logins.pending[pairing.fingerprint(late["code"])].expires_at = datetime.now(UTC)
        assert (await claim(browser, late["code"], aid)).status_code == 422
        assert (await status(tool, late)).status_code == 401

    asyncio.run(with_shop(check))


def test_the_wrong_project_does_not_use_up_the_code():
    async def check(browser, tool, aid):
        for hello in ({**HELLO, "targets": ["payments"]}, {**HELLO, "callers": ["cron"]}):
            started = await login(tool, hello)
            assert (await claim(browser, started["code"], aid)).status_code == 422
            assert (await read(browser, aid))["agent"] is None
            # Still usable for a project it does match: here, one without uploaded source.
            assert (await claim(browser, started["code"])).status_code == 201

    asyncio.run(with_shop(check))


def test_a_computer_connects_without_uploading_source():
    async def check(browser, tool, _):
        hello = {**HELLO, "callers": ["gateway", "orders", "worker"]}
        started = await login(tool, hello)
        response = await claim(browser, started["code"])
        assert response.status_code == 201, response.text
        aid = response.json()["analysis_id"]
        stored = await read(browser, aid)
        assert stored["source_type"] == "computer" and stored["file_count"] == 0
        assert [node["id"] for node in stored["nodes"]] == ["gateway", "inventory", "orders", "worker"]
        token = (await status(tool, started)).json()["token"]
        await poll(tool, token)

        job = (await run_test(browser, aid, kind="retries", requests=2)).json()
        await poll(tool, token)
        response = await results(tool, token, {"job_id": job["id"], "retries": payload()})
        assert response.status_code == 201, response.text
        measured = (await read(browser, aid))["user_measurement"]
        assert measured["prediction_unavailable"] and all(s["predicted"] is None for s in measured["scenarios"])

        # Logging in again returns to the same record, with its results.
        again = await login(tool, hello)
        assert (await claim(browser, again["code"])).json() == {"analysis_id": aid}
        assert (await read(browser, aid))["user_measurement"]
        assert (await poll(tool, token)).status_code == 401

    asyncio.run(with_shop(check))


def test_too_many_waiting_logins_are_refused(monkeypatch):
    monkeypatch.setattr(pairing, "CAPACITY", 2)

    async def check(browser, tool, aid):
        await login(tool)
        await login(tool)
        assert (await tool.post("/api/v1/agent/login", json=HELLO)).status_code == 429

    asyncio.run(with_shop(check))


def test_an_analysis_stored_with_the_old_command_code_still_opens():
    async def check(browser, tool, aid):
        data = await read(browser, aid)
        data["measure_code"] = None
        await app.state.storage.run(store.save_analysis, browser.cookies["cg_session"], data, mutation=True)
        assert (await browser.get(f"/api/v1/analyses/{aid}")).status_code == 200

    asyncio.run(with_shop(check))


def test_tests_need_a_live_connection_and_run_one_at_a_time():
    async def check(browser, tool, aid):
        assert (await run_test(browser, aid, **STRESS)).status_code == 409
        started = await login(tool)
        await claim(browser, started["code"], aid)
        token = (await status(tool, started)).json()["token"]
        # Connected but not asking for work yet: the services are still starting.
        assert (await run_test(browser, aid, **STRESS)).status_code == 409
        await poll(tool, token)
        assert (await run_test(browser, aid, **{**STRESS, "target": "gateway"})).status_code == 409
        assert (await run_test(browser, aid, **STRESS)).status_code == 202
        assert (await run_test(browser, aid, **STRESS)).status_code == 409
        # A job nobody picked up is replaced.
        await change_agent(browser, aid, job={**(await read(browser, aid))["agent"]["job"], "created_at": LONG_AGO})
        assert (await run_test(browser, aid, **STRESS)).status_code == 202
        await change_agent(browser, aid, last_seen=LONG_AGO, job=None)
        assert (await run_test(browser, aid, **STRESS)).status_code == 409

    asyncio.run(with_shop(check))


def test_limits_on_what_can_be_asked():
    async def check(browser, tool, aid):
        await connected(browser, tool, aid)
        for test in (
            {**STRESS, "requests": 1001},
            {**STRESS, "concurrency": 51},
            {**STRESS, "fault": "delay"},
            {**STRESS, "target": None},
            {**STRESS, "path": "/admin"},
            {"kind": "retries", "requests": 21},
            {"kind": "retries", "requests": 2, "concurrency": 3},
        ):
            assert (await run_test(browser, aid, **test)).status_code == 422, test

    asyncio.run(with_shop(check))


def resume(tool, token):
    return tool.post("/api/v1/agent/session", headers=bearer(token))


def test_the_web_page_can_disconnect():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        # Stopping the tool ends nothing, so it can resume.
        left = (await resume(tool, token)).json()["expires_in"]
        assert 6 * 3600 - 60 < left <= 6 * 3600
        assert (await browser.delete(f"/api/v1/analyses/{aid}/agent")).status_code == 204
        assert (await read(browser, aid))["agent"] is None
        assert (await poll(tool, token)).status_code == 401
        assert (await resume(tool, token)).status_code == 401

    asyncio.run(with_shop(check))


def test_an_uninstalled_tool_ends_its_own_connection_and_no_other():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        end = "/api/v1/agent/disconnect"
        assert (await tool.post(end, headers=bearer(f"{aid}.wrong"))).status_code == 401
        assert (await read(browser, aid))["agent"] is not None
        assert (await tool.post(end, headers=bearer(token))).status_code == 204
        assert (await read(browser, aid))["agent"] is None
        assert (await resume(tool, token)).status_code == 401
        assert (await tool.post(end, headers=bearer(token))).status_code == 401

    asyncio.run(with_shop(check))


def test_a_resumed_tool_does_not_run_a_test_left_over_from_before():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        assert (await run_test(browser, aid, **STRESS)).status_code == 202
        assert (await resume(tool, token)).status_code == 200
        agent = (await read(browser, aid))["agent"]
        assert agent["job"] is None and agent["last_seen"] is None
        assert "restarted" in agent["last_error"]
        assert (await poll(tool, token)).json() == {"job": None}
        assert (await resume(tool, f"{aid}.wrong")).status_code == 401

    asyncio.run(with_shop(check))


def test_only_the_owner_can_control_the_tool():
    async def check(browser, tool, aid):
        # Another visitor with a code of their own cannot attach to this analysis.
        assert (await claim(tool, (await login(tool))["code"], aid)).status_code == 404
        await connected(browser, tool, aid)
        assert (await tool.post(f"/api/v1/analyses/{aid}/test-runs", json=STRESS)).status_code == 404
        assert (await tool.delete(f"/api/v1/analyses/{aid}/agent")).status_code == 404

    asyncio.run(with_shop(check))


def test_bad_results_are_refused_and_keep_the_job():
    async def check(browser, tool, aid):
        token = await connected(browser, tool, aid)
        await run_test(browser, aid, kind="retries", requests=2)
        job = (await poll(tool, token)).json()["job"]["id"]
        stranger = payload()
        stranger["scenarios"][0]["calls"][0]["target"] = "payments"
        short = payload(requests_per_scenario=3)
        no_target = payload()
        no_target["scenarios"][1]["target"] = None
        bad = [{"retries": r} for r in (stranger, short, no_target, payload(source="secret"), payload(scenarios=[]))]
        for body in [*bad, {"stress": load()}, {}]:
            response = await results(tool, token, {"job_id": job, **body})
            assert response.status_code == 422, response.text
        assert (await results(tool, token, {"job_id": job, "error": "Port 8000 is busy"})).status_code == 201
        assert (await read(browser, aid))["agent"]["last_error"] == "Port 8000 is busy"

        await run_test(browser, aid, **STRESS)
        job = (await poll(tool, token)).json()["job"]["id"]
        for body in (load(requests=11), load(statuses=[{"status": 200, "count": 1}])):
            assert (await results(tool, token, {"job_id": job, "stress": body})).status_code == 422

    asyncio.run(with_shop(check))
