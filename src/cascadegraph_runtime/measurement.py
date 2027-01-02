"""The connection to the user-run measuring tool, and what it reports.

The web page queues a test, the tool on the user's computer runs it and sends
back numbers. They come from a computer this server cannot inspect, so they are
stored as unverified user results and never mixed with the verified CI sample.

The functions taking `data` change one stored analysis inside a transaction
(see `store.update_analysis`) and return (result, whether to write).
"""

import secrets
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from .models import (
    AgentHello,
    Analysis,
    MeasuredScenario,
    MeasurementUpload,
    Scenario,
    ServiceNode,
    StressRun,
    StressUpload,
    UserMeasurement,
)
from .security import InputError
from .simulation import simulate

# The tool polls every 3 seconds while idle and stops polling while it runs a job.
ONLINE_SECONDS = 30
JOB_SECONDS = 360
SEEN_EVERY_SECONDS = 10
KEPT_STRESS_RUNS = 5
COMPUTER = "computer"
NO_SOURCE = "Your computer has not sent an analysis of this project."


def _now() -> datetime:
    return datetime.now(UTC)


def _age(moment: str) -> float:
    return (_now() - datetime.fromisoformat(moment)).total_seconds()


def _valid(record, digest: str) -> bool:
    return bool(record) and _age(record["expires_at"]) < 0 and secrets.compare_digest(record["sha256"], digest)


def _lost(job) -> bool:
    """A job no tool can still be working on."""
    return _age(job["started_at"] or job["created_at"]) > (JOB_SECONDS if job["started_at"] else ONLINE_SECONDS)


def connect(data, agent):
    """Replaces any tool connected earlier, whose token then stops working."""
    data.update(agent=agent)
    return True, True


def attach_report(data, digest, report):
    """Fills a computer's record with the analysis that computer made.

    An uploaded analysis is never replaced, and an unchanged project keeps what
    its owner has since confirmed.
    """
    if not _valid(data.get("agent"), digest):
        return False, False
    if data["source_type"] != COMPUTER or data.get("local_fingerprint") == report["fingerprint"]:
        return True, False
    known = {node["id"] for node in report["nodes"]}
    # Services the tool named stay, so its results are accepted even if Compose could not be read here.
    nodes = report["nodes"] + [node for node in data["nodes"] if node["id"] not in known]
    copied = ("file_count", "status", "requested_files", "edges", "policies", "findings", "stages", "assumptions")
    data.update({key: report[key] for key in copied})
    data.update(nodes=nodes, service_count=len(nodes), policy_count=len(report["policies"]),
                local_fingerprint=report["fingerprint"])
    return True, True


def poll(data, digest):
    agent = data.get("agent")
    if not _valid(agent, digest):
        return None, False
    write = False
    if not agent["last_seen"] or _age(agent["last_seen"]) > SEEN_EVERY_SECONDS:
        agent["last_seen"], write = _now().isoformat(), True
    job = agent["job"]
    if not job or job["status"] != "queued":
        return {"job": None}, write
    job.update(status="running", started_at=_now().isoformat())
    return {"job": job}, True


def queue(data, job):
    agent = data.get("agent")
    seen = agent and agent["last_seen"]
    current = agent and agent["job"]
    if current and not _lost(current):
        return "A test is already running. Wait for it to finish", False
    # A lost running job means the tool is gone, unless it has asked for work since.
    if not seen or _age(agent["expires_at"]) >= 0 or _age(seen) > ONLINE_SECONDS:
        return "No computer is connected. Run the login command first", False
    if job["target"] is not None and job["target"] not in agent["targets"]:
        return "Choose one of the services the connected tool reported", False
    agent.update(job=job, last_error=None)
    return "", True


def read(data, digest):
    return (data if _valid(data.get("agent"), digest) else None), False


def finish(data, digest, job_id, measured, stress_run, error):
    agent = data.get("agent")
    if not _valid(agent, digest) or not agent["job"] or agent["job"]["id"] != job_id:
        return False, False
    agent.update(job=None, last_error=error, last_seen=_now().isoformat())
    if measured:
        data["user_measurement"] = measured
    if stress_run:
        data["stress_runs"] = [stress_run, *data.get("stress_runs", [])][:KEPT_STRESS_RUNS]
    return True, True


def seconds_left(expires_at: str) -> int:
    return max(0, int(-_age(expires_at)))


def resume(data, digest):
    """A tool starting again with the connection it saved."""
    agent = data.get("agent")
    if not _valid(agent, digest):
        return None, False
    # It has only just started, so it cannot be working on an earlier test, and one
    # queued long ago must not suddenly run.
    if agent["job"]:
        agent.update(job=None, last_error="The tool was restarted before the test finished")
    agent.update(last_seen=None)
    return {"expires_in": seconds_left(agent["expires_at"])}, True


def disconnect(data, digest=None):
    """The owner's browser ends a connection; so does the tool when it is uninstalled."""
    if digest is not None and not _valid(data.get("agent"), digest):
        return None, False
    data.update(agent=None)
    return True, True


def expiry(minutes: int) -> str:
    return (_now() + timedelta(minutes=minutes)).isoformat()


def check_services(analysis: Analysis, names):
    services = {node.id for node in analysis.nodes}
    if any(name not in services for name in names):
        raise InputError("The tool named a service that is not in this analysis. Connect the same project you uploaded")


def computer_analysis(hello: AgentHello, fingerprint: str) -> Analysis:
    """Holds tests for a project whose source was never uploaded: service names only."""
    names = sorted({hello.entry_service, *hello.targets, *hello.callers})
    return Analysis(
        id=str(uuid4()), name=f"{hello.entry_service} on your computer", source_type=COMPUTER,
        status="succeeded", created_at=_now().isoformat(), expires_at=expiry(24 * 60), file_count=0,
        service_count=len(names), fingerprint=fingerprint,
        nodes=[ServiceNode(id=name, name=name) for name in names],
        assumptions=["No source code was uploaded. This records tests run on your own computer."],
    )


def _check_retries(analysis: Analysis, data: MeasurementUpload):
    check_services(analysis, [data.entry_service])
    for scenario in data.scenarios:
        if scenario.target is not None:
            check_services(analysis, [scenario.target])
        if (scenario.fault == "none") != (scenario.target is None) or (scenario.fault == "delay") != (scenario.delay_ms is not None):
            raise InputError("Inconsistent fault description in the results")
        pairs = [(call.caller, call.target) for call in scenario.calls]
        if len(set(pairs)) != len(pairs):
            raise InputError("A call is listed twice in the results")
        check_services(analysis, [name for pair in pairs for name in pair])
        lengths = [len(scenario.statuses), len(scenario.durations_ms), *(len(call.attempts) for call in scenario.calls)]
        if any(length != data.requests_per_scenario for length in lengths):
            raise InputError("The results do not have one value per request")


def _analyzed(analysis: Analysis) -> bool:
    """A computer's record has nothing to predict from until its analysis arrives."""
    return analysis.source_type != COMPUTER or bool(analysis.local_fingerprint)


def _predict(analysis: Analysis, entry: str, fault, target, delay_ms) -> dict[str, float]:
    """One request through the model with the same fault, so attempts are per request."""
    model = Scenario(
        name="Measured comparison", mode="healthy", requests=1, arrival_rate=1, service_time_ms=1,
        # A call with no timeout in the code waits; these are the model's longest values.
        per_attempt_timeout_ms=10000, deadline_ms=60000, entry_service=entry,
    )
    injected = None if fault == "none" else (fault, target, delay_ms or 0)
    result = simulate(analysis, model, injected=injected)
    return {m["service_id"]: m["attempts"] for m in result["per_service"] if m["service_id"] != entry}


def build(analysis: Analysis, data: MeasurementUpload) -> UserMeasurement:
    _check_retries(analysis, data)
    analyzed = _analyzed(analysis)
    scenarios, unavailable = [], None if analyzed else NO_SOURCE
    for scenario in data.scenarios:
        predicted = None
        if analyzed:
            try:
                predicted = _predict(analysis, data.entry_service, scenario.fault, scenario.target, scenario.delay_ms)
            except InputError as exc:
                unavailable = str(exc)
        scenarios.append(MeasuredScenario(**scenario.model_dump(), predicted=predicted))
    return UserMeasurement(
        received_at=_now().isoformat(),
        tool_version=data.tool_version,
        entry_service=data.entry_service,
        requests_per_scenario=data.requests_per_scenario,
        scenarios=scenarios,
        prediction_unavailable=unavailable,
    )


def build_stress(analysis: Analysis, data: StressUpload) -> StressRun:
    """Joins the counts with the settings of the job that asked for them."""
    job, entry = analysis.agent.job, analysis.agent.entry_service
    pairs = [(call.caller, call.target) for call in data.calls]
    if len(set(pairs)) != len(pairs):
        raise InputError("A call is listed twice in the results")
    check_services(analysis, [name for pair in pairs for name in pair])
    if data.requests > job.requests or sum(item.count for item in data.statuses) != data.requests:
        raise InputError("The results do not match the number of requests in this test")
    predicted = None
    if _analyzed(analysis):
        try:
            predicted = _predict(analysis, entry, job.fault, job.target, job.delay_ms)
        except InputError:
            pass
    return StressRun(
        **data.model_dump(), received_at=_now().isoformat(), entry_service=entry,
        planned_requests=job.requests, concurrency=job.concurrency, fault=job.fault,
        target=job.target, delay_ms=job.delay_ms, predicted=predicted,
    )
