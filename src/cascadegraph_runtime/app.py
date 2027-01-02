"""HTTP boundary for the computational core; no uploaded code is executed."""

import asyncio
import hashlib
import json
import logging
import os
import secrets
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from . import keepalive, measurement, pairing, store
from .ai import OpenAIProvider, ai_available
from .ai_connection import connection_from_headers
from .analysis import analyze, refresh_policy_findings, utcnow
from .auth import PROXY_PATH, AuthVerifier, clerk_proxy, sign_in_required
from .models import (
    MODEL_VERSION,
    Agent,
    AgentHello,
    Analysis,
    AnalysisInput,
    ConnectRequest,
    EdgeConfirmation,
    JobResult,
    PolicyConfirmation,
    ProjectReport,
    RepositoryInput,
    Scenario,
    TestJob,
    TestRequest,
)
from .repository import fetch_repository
from .security import (
    MAX_ARCHIVE,
    MAX_BODY,
    MAX_EXPANDED,
    MAX_FILE,
    MAX_FILES,
    MAX_SOURCE,
    ROOT,
    InputError,
    ingest_zip,
    redact,
    sample_files,
    select_project,
    validate_source_path,
    validate_sources,
)
from .simulation import simulate
from .storage_execution import StorageExecutor, StorageUnavailable

logger = logging.getLogger("cascadegraph")
# Called by the measuring tool, which has no browser session; each route checks its token.
AGENT_PREFIX = "/api/v1/agent/"
AGENT_POLL_PATH = AGENT_PREFIX + "poll"
LOGIN_STATUS_PATH = AGENT_PREFIX + "login/status"
AGENT_REPORT_PATH = AGENT_PREFIX + "analysis"
MAX_REPORT = 512 * 1024
AGENT_MINUTES = 6 * 60
logging.basicConfig(level=logging.INFO, format="%(message)s")
LIMITATIONS = [
    "Supports bounded Python Tenacity/urllib3, Istio VirtualService and Compose syntax only.",
    "Security checks cover a few serious Compose settings only; finding none does not mean an application is secure.",
    "Custom-loop AI support is restricted to the bundled range-loop pattern and requires explicit opt-in.",
    "Public GitHub root URLs only; no arbitrary hosts, redirect following or private GitHub credentials. Private source must be uploaded, or analyzed on your own computer with the measuring tool.",
    "An analysis sent by a connected computer holds no source text, and the server cannot verify it. Retry code is read in Python and Istio YAML only.",
    "Analyses expire after 24 hours and belong to your account, or to the browser session where sign-in is off; export important reports.",
    "The simulator supports acyclic call paths and sequential fan-out, not arbitrary production behavior.",
    "Measured validation describes only the committed sample and matching CI scenarios, never an uploaded application.",
]


def signed_out_response():
    if not os.getenv("CLERK_SECRET_KEY"):
        return JSONResponse({"error": "Sign-in is not configured on this server.",
                             "code": "SIGN_IN_UNCONFIGURED"}, 503)
    return JSONResponse({"error": "Sign in to use CascadeGraph.", "code": "SIGN_IN_REQUIRED"}, 401)


class SafetyMiddleware(BaseHTTPMiddleware):
    def __init__(self, app):
        super().__init__(app)
        self.rates = defaultdict(deque)
        self.semaphore = asyncio.Semaphore(2)

    async def dispatch(self, request, call_next):
        correlation = str(uuid.uuid4())
        request.state.correlation = correlation
        started = time.monotonic()
        try:
            response = await self.handle(request, call_next)
        except StorageUnavailable as exc:
            response = storage_error(request, exc)
        except HTTPException as exc:
            response = JSONResponse({"error": exc.detail}, exc.status_code)
        except Exception:
            logger.error(json.dumps({"correlation_id": correlation, "event": "unexpected_error"}))
            response = JSONResponse({"error": "Operation failed.", "code": "INTERNAL_ERROR",
                                     "correlation_id": correlation}, 500)
        response.headers.update({
            "X-Correlation-ID": correlation, "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        })
        if request.url.path.startswith("/assets/") and response.status_code == 200:
            # Vite puts a content hash in every asset name.
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        logger.info(json.dumps({"correlation_id": correlation, "method": request.method,
                               "status": response.status_code,
                               "duration_ms": round((time.monotonic() - started) * 1000)}))
        return response

    async def handle(self, request, call_next):
        if request.url.path == PROXY_PATH or request.url.path.startswith(PROXY_PATH + "/"):
            # Clerk owns authentication, CSRF and its raw request/response bytes.
            return await call_next(request)
        if request.url.path in {"/api/healthz", "/api/v1/health/live", "/api/v1/health/ready"}:
            # Operational health is independent of client rate/session state.
            return await call_next(request)
        if request.method in {"GET", "HEAD"} and not request.url.path.startswith("/api"):
            # Frontend files need no session; the cookie is scoped to /api anyway.
            return await call_next(request)
        mutating = request.method in {"POST", "PATCH", "DELETE"}
        # Bodyless polls every few seconds: only the general per-peer limit applies to them.
        if request.url.path in {AGENT_POLL_PATH, LOGIN_STATUS_PATH}:
            mutating = False
        origin = request.headers.get("origin")
        if mutating and origin and urlparse(origin).netloc != request.headers.get("host"):
            return JSONResponse({"error": "Cross-origin mutation rejected", "code": "ORIGIN_REJECTED"}, 403)
        if request.url.path == "/api/v1/auth/sign-out":
            # Browser cleanup must work even during a storage/auth outage.
            return await call_next(request)
        try:
            length = int(request.headers.get("content-length", "0"))
        except ValueError:
            return JSONResponse({"error": "Invalid Content-Length"}, 400)
        body_limit = MAX_BODY if request.url.path in {"/api/v1/analyses/archive", "/api/v1/analyses/sources"} else 65536
        if request.url.path == AGENT_REPORT_PATH:
            body_limit = MAX_REPORT
        if length < 0 or length > body_limit:
            return JSONResponse({"error": "Request exceeds its input limit; ZIP/source uploads allow 50 MiB plus multipart overhead", "code": "INPUT_TOO_LARGE"}, 413)
        peer = request.client.host if request.client else "unknown"
        now = time.monotonic()
        reads = self.rates["all:" + peer]
        while reads and reads[0] < now - 60:
            reads.popleft()
        if len(reads) >= 240:
            return JSONResponse({"error": "Request limit reached. Retry in one minute."}, 429)
        reads.append(now)
        # Health and informational endpoints do not depend on owner history.
        if request.url.path in {
            "/api/v1/validation", "/api/docs", "/api/openapi.json",
        }:
            return await call_next(request)
        token, new = "", False
        if not request.url.path.startswith(AGENT_PREFIX):
            token = request.cookies.get("cg_session", "")
            if len(token) > 64 or token.startswith("acct:"):
                token = ""
            try:
                account = await request.app.state.auth.owner(request)
                if account:
                    token = await request.app.state.storage.run(store.resolve_account, account, mutation=True)
                elif sign_in_required():
                    return signed_out_response()
                else:
                    token, new = await request.app.state.storage.run(store.resolve_session, token, mutation=True)
            except ValueError:
                return JSONResponse({"error": "Demo session capacity reached"}, 429)
            request.state.owner = token
        if mutating:
            # Peer+session limits prevent bypass by discarding the cookie.
            peer = request.client.host if request.client else "unknown"
            now = time.monotonic()
            for key in ["ip:" + peer] + (["session:" + token] if token else []):
                q = self.rates[key]
                while q and q[0] < now - 60:
                    q.popleft()
                if len(q) >= (60 if key.startswith("ip:") else 20):
                    return JSONResponse({"error": "Too many requests. Retry in one minute.", "code": "RATE_LIMITED"}, 429)
                q.append(now)
            if len(self.rates) > 10000:
                self.rates = defaultdict(deque, {k: v for k, v in self.rates.items() if v and v[-1] > now - 60})
        try:
            if mutating:
                try:
                    await asyncio.wait_for(self.semaphore.acquire(), timeout=2)
                except TimeoutError:
                    raise HTTPException(429, detail="Analysis capacity is busy; retry shortly") from None
                try:
                    # Hold admission while buffering/parsing, not only during analysis.
                    async def read_body():
                        body = bytearray()
                        async for chunk in request.stream():
                            body.extend(chunk)
                            if len(body) > body_limit:
                                raise HTTPException(413, detail="Request body exceeds the upload limit")
                        request._body = bytes(body)
                    try:
                        await asyncio.wait_for(read_body(), timeout=30)
                    except TimeoutError:
                        raise HTTPException(408, detail="Upload timed out; retry with the relevant source files") from None
                    response = await call_next(request)
                finally:
                    self.semaphore.release()
            else:
                response = await call_next(request)
        except HTTPException as exc:
            response = JSONResponse({"error": exc.detail}, exc.status_code)
        if new and response.status_code < 500:
            secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
            response.set_cookie("cg_session", token, max_age=86400, httponly=True, secure=secure, samesite="strict", path="/api")
        return response


@asynccontextmanager
async def lifespan(application):
    storage = getattr(application.state, "storage", None)
    if storage is None or storage.users == 0:
        if store.uses_postgres():
            from .postgres_execution import PostgresExecutor

            storage = PostgresExecutor()
        else:
            storage = StorageExecutor()
        application.state.storage = storage
        application.state.auth = AuthVerifier()
        try:
            await storage.run(store.initialize, mutation=True)
        except StorageUnavailable:
            # A storage outage must not prevent the liveness server from starting.
            pass
    storage.users += 1
    target = keepalive.settings()
    pinger = asyncio.create_task(keepalive.run(*target)) if target else None
    try:
        yield
    finally:
        if pinger:
            pinger.cancel()
            with suppress(asyncio.CancelledError):
                await pinger
        storage.users -= 1
        if storage.users == 0:
            try:
                await storage.close()
            finally:
                await application.state.auth.close()


def storage_error(request, exc):
    uncertain = exc.code == "STORAGE_OUTCOME_UNCERTAIN"
    message = (
        "Storage outcome is uncertain. Check history after recovery; do not blindly replay this mutation."
        if uncertain else "History storage is temporarily unavailable. Mutations are not automatically retried."
    )
    logger.warning(json.dumps({"correlation_id": request.state.correlation, "event": exc.code}))
    headers = {} if request.method in {"POST", "PATCH", "DELETE"} else {"Retry-After": "2"}
    return JSONResponse({"error": message, "code": exc.code,
                         "correlation_id": request.state.correlation}, 503, headers=headers)


app = FastAPI(title="CascadeGraph", version="1.0.0", docs_url="/api/docs", lifespan=lifespan,
              openapi_url="/api/openapi.json", redoc_url=None)
app.add_middleware(SafetyMiddleware)


app.add_api_route(PROXY_PATH, clerk_proxy, methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
                  include_in_schema=False)
app.add_api_route(PROXY_PATH + "/{path:path}", clerk_proxy,
                  methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"], include_in_schema=False)


@app.post("/api/v1/auth/sign-out", status_code=204, operation_id="clearBrowserSession")
async def clear_browser_session():
    response = Response(status_code=204)
    response.delete_cookie("cg_session", path="/api")
    return response


@app.exception_handler(StorageUnavailable)
async def unavailable(request, exc):
    return storage_error(request, exc)


@app.exception_handler(PermissionError)
async def inaccessible(request, exc):
    return JSONResponse({"error": "Object not found or expired"}, 404)


@app.exception_handler(InputError)
async def bad_input(request, exc):
    return JSONResponse({"error": str(exc), "code": "UNSUPPORTED_INPUT"}, 422)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    # FastAPI's default error includes raw input values; avoid echoing secrets.
    return JSONResponse({"error": "Invalid request fields", "code": "VALIDATION_ERROR",
                         "fields": [{"location": list(e["loc"]), "message": e["msg"]} for e in exc.errors()]}, 422)


async def owned(request, aid) -> Analysis:
    data = await request.app.state.storage.run(store.get_analysis, request.state.owner, aid)
    if not data:
        raise HTTPException(404, detail="Analysis not found or expired")
    return Analysis.model_validate(data)


@app.get("/api/healthz", operation_id="healthCheck")
@app.get("/api/v1/health/live")
async def health():
    return {"status": "ok"}


@app.get("/api/v1/health/ready")
async def ready(request: Request):
    await request.app.state.storage.ready()
    return {"status": "ok"}


@app.get("/api/v1/status", operation_id="getSystemStatus")
def system_status():
    return dict(version="1.0.0", model_version=MODEL_VERSION, ai_available=ai_available(),
                ai_provider=os.getenv("LLM_PROVIDER", "replit_openai"),
                storage=store.storage_description(),
                supported_parsers=["Docker Compose", "Tenacity", "urllib3 / requests", "Istio VirtualService", "Sample custom loop (opt-in AI)"],
                limitations=LIMITATIONS, max_archive_mb=MAX_ARCHIVE // (1024 * 1024), max_files=MAX_FILES,
                max_expanded_mb=MAX_EXPANDED // (1024 * 1024), max_source_mb=MAX_SOURCE // (1024 * 1024),
                max_file_kb=MAX_FILE // 1024, max_source_files=100)


@app.get("/api/v1/analyses", operation_id="listAnalyses")
async def list_runs(request: Request):
    keys = {"id", "name", "source_type", "status", "created_at", "expires_at", "file_count", "service_count", "policy_count"}
    rows = await request.app.state.storage.run(store.list_analyses, request.state.owner)
    return [{k: v for k, v in row.items() if k in keys} for row in rows]


@app.post("/api/v1/analyses", status_code=201, operation_id="createAnalysis")
async def create_run(data: AnalysisInput, request: Request):
    connection = connection_from_headers(request.headers, data.use_ai)
    provider = OpenAIProvider(connection) if connection else None
    result = await asyncio.wait_for(analyze(sample_files(), "Checkout reliability sample", "sample", data.use_ai, provider), 90)
    try:
        await request.app.state.storage.run(store.save_analysis, request.state.owner, result.model_dump(), mutation=True)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    return result


@app.post("/api/v1/analyses/archive", status_code=201, operation_id="uploadArchive")
async def upload(request: Request, file: UploadFile = File(...), use_ai: bool = Form(False), project_path: str = Form(".", max_length=200)):
    try:
        raw = await file.read(MAX_ARCHIVE + 1)
        files = ingest_zip(raw)
        result = await analyze_submission(request, files, "Uploaded repository", "archive", use_ai, project_path)
        return result
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    finally:
        await file.close()


async def analyze_submission(request, files, name, source_type, use_ai, project_path=".", repository=None):
    files = select_project(validate_sources(files), project_path)
    connection = connection_from_headers(request.headers, use_ai)
    provider = OpenAIProvider(connection) if connection else None
    try:
        result = await asyncio.wait_for(analyze(files, name, source_type, use_ai, provider), 90)
    except TimeoutError:
        raise InputError("Analysis exceeded its time budget. Select a smaller project folder or upload relevant source files") from None
    result.repository = repository
    if repository:
        repository.project_path = project_path.strip() or "."
        result.assumptions.append(f"Public GitHub snapshot pinned to commit {repository.commit_sha}; no repository code was executed.")
        if repository.supplemented_paths:
            result.assumptions.append("User-uploaded source supplements/overrides repository paths; those excerpts are not claimed to originate from the pinned commit.")
    try:
        await request.app.state.storage.run(store.save_analysis, request.state.owner, result.model_dump(), mutation=True)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    return result


@app.post("/api/v1/analyses/repository", status_code=201, operation_id="analyzeRepository")
async def repository_analysis(data: RepositoryInput, request: Request):
    files, repository = await fetch_repository(data.repository_url, data.ref)
    return await analyze_submission(request, files, repository.repository_url, "github", data.use_ai,
                                    data.project_path, repository)


@app.post("/api/v1/analyses/sources", status_code=201, operation_id="analyzeSources")
async def source_analysis(
    request: Request, files: list[UploadFile] = File(...), paths: list[str] | None = Form(None),
    repository_url: str = Form("", max_length=300), ref: str = Form("", max_length=200),
    project_path: str = Form(".", max_length=200), use_ai: bool = Form(False),
):
    try:
        if not 1 <= len(files) <= 100 or paths is not None and len(paths) != len(files):
            raise InputError("Provide 1–100 source files with one relative path per file")
        source = {}
        for index, file in enumerate(files):
            path = validate_source_path(paths[index] if paths is not None else file.filename or "")
            if path in source:
                raise InputError("Duplicate uploaded source path")
            raw = await file.read(MAX_FILE + 1)
            if len(raw) > MAX_FILE:
                raise InputError("A supported source file exceeds 512 KiB")
            try:
                source[path] = raw.decode("utf-8")
            except UnicodeDecodeError:
                raise InputError("Source files must be UTF-8 text") from None
        validate_sources(source)
        repository = None
        if repository_url.strip():
            base, repository = await fetch_repository(repository_url, ref)
            repository.supplemented_paths = sorted(source)
            base.update(source)
            source = base
        return await analyze_submission(request, source, "Uploaded source files" if not repository else repository.repository_url,
                                        "source_files" if not repository else "github_with_sources", use_ai, project_path, repository)
    finally:
        for file in files:
            await file.close()


@app.get("/api/v1/analyses/{analysisId}", operation_id="getAnalysis")
async def analysis_detail(analysisId: str, request: Request):
    return await owned(request, analysisId)


@app.delete("/api/v1/analyses/{analysisId}", status_code=204, operation_id="deleteAnalysis")
async def delete_run(analysisId: str, request: Request):
    await owned(request, analysisId)
    await request.app.state.storage.run(store.delete_analysis, request.state.owner, analysisId, mutation=True)
    return Response(status_code=204)


@app.patch("/api/v1/analyses/{analysisId}/policies/{policyId}", operation_id="confirmPolicy")
async def confirm_policy(analysisId: str, policyId: str, data: PolicyConfirmation, request: Request):
    a = await owned(request, analysisId)
    p = next((p for p in a.policies if p.id == policyId), None)
    if p is None:
        raise HTTPException(404, detail="Policy not found")
    p.max_total_attempts = data.max_total_attempts
    if "per_attempt_timeout_ms" in data.model_fields_set:
        p.per_attempt_timeout_ms = data.per_attempt_timeout_ms
    if "overall_deadline_ms" in data.model_fields_set:
        p.overall_deadline_ms = data.overall_deadline_ms
    p.confirmed, p.confirmation_note = True, redact(data.note)
    p.confidence = "user_confirmed"
    # Original source_value and source evidence remain immutable.
    refresh_policy_findings(a)
    await request.app.state.storage.run(store.save_analysis, request.state.owner, a.model_dump(), mutation=True)
    return a


@app.post("/api/v1/analyses/{analysisId}/edges/{edgeId}/confirm", operation_id="confirmEdge")
async def confirm_edge(analysisId: str, edgeId: str, data: EdgeConfirmation, request: Request):
    a = await owned(request, analysisId)
    e = next((e for e in a.edges if e.id == edgeId), None)
    if not e:
        raise HTTPException(404, detail="Edge not found")
    e.confirmed, e.confirmation_note = True, redact(data.note)
    await request.app.state.storage.run(store.save_analysis, request.state.owner, a.model_dump(), mutation=True)
    return a


@app.post("/api/v1/analyses/{analysisId}/simulations", status_code=201, operation_id="runSimulation")
async def run_simulation(analysisId: str, data: Scenario, request: Request):
    a = await owned(request, analysisId)
    result = dict(id=str(uuid.uuid4()), analysis_id=a.id, created_at=utcnow(), model_version=MODEL_VERSION,
                  scenario=data.model_dump(), baseline=simulate(a, data),
                  candidate=simulate(a, data, candidate=True) if data.candidate_attempts is not None else None,
                  policies=[p.model_dump() for p in a.policies])
    try:
        await request.app.state.storage.run(store.save_simulation, request.state.owner, result, mutation=True)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    return result


@app.get("/api/v1/simulations/{simulationId}", operation_id="getSimulation")
async def simulation_detail(simulationId: str, request: Request):
    data = await request.app.state.storage.run(store.get_simulation, request.state.owner, simulationId)
    if data is None:
        raise HTTPException(404, detail="Simulation not found or expired")
    return data


def digest_of(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


async def change_analysis(request, aid, change, *args, write=True):
    return await request.app.state.storage.run(store.update_analysis, aid, change, *args, mutation=write)


@app.post("/api/v1/analyses/{analysisId}/test-runs", status_code=202, operation_id="createTestRun")
async def create_test_run(analysisId: str, data: TestRequest, request: Request):
    await owned(request, analysisId)
    job = TestJob(**data.model_dump(), id=str(uuid.uuid4()), status="queued", created_at=utcnow())
    problem = await change_analysis(request, analysisId, measurement.queue, job.model_dump())
    if problem != "":
        raise HTTPException(409, detail=problem or "Analysis not found or expired")
    return job


@app.delete("/api/v1/analyses/{analysisId}/agent", status_code=204, operation_id="disconnectAgent")
async def disconnect_from_browser(analysisId: str, request: Request):
    await owned(request, analysisId)
    await change_analysis(request, analysisId, measurement.disconnect)


def refused():
    return HTTPException(401, detail="The code or connection is wrong, already used or ended. Run the login command again.")


def bearer(request) -> tuple[str, str]:
    """(analysis id, secret digest) from `Authorization: Bearer <id>.<secret>`."""
    scheme, _, code = request.headers.get("authorization", "").partition(" ")
    aid, _, secret = code.rpartition(".")
    if scheme != "Bearer" or not aid or not secret or len(code) > 200:
        raise refused()
    return aid, digest_of(secret)


# Logins waiting for their code to be typed into the web page.
logins = pairing.Logins()


@app.post(AGENT_PREFIX + "login", status_code=201, operation_id="startLogin")
async def start_login(data: AgentHello):
    secret = secrets.token_urlsafe(32)
    started = logins.start(data, digest_of(secret))
    if not started:
        raise HTTPException(429, detail="Too many computers are waiting to connect. Retry in a few minutes.")
    code, expires = started
    return {"code": code, "secret": secret, "expires_at": expires}


@app.post(LOGIN_STATUS_PATH, operation_id="getLoginStatus")
async def login_status(request: Request):
    code, digest = bearer(request)
    login = logins.find(code)
    if not login or not secrets.compare_digest(login.secret_sha256, digest):
        raise refused()
    # Repeated until the code expires, so a lost reply does not strand the tool.
    if not login.connection:
        return {"token": None, "expires_at": None, "expires_in": None}
    return {**login.connection, "expires_in": measurement.seconds_left(login.connection["expires_at"])}


async def computer_analysis(request, hello: AgentHello) -> Analysis:
    """The record for a project connected without its source, reused while it lasts long enough."""
    names = ",".join([hello.entry_service, *sorted({*hello.targets, *hello.callers})])
    fingerprint = digest_of(f"{measurement.COMPUTER}:{names}")
    storage = request.app.state.storage
    for row in await storage.run(store.list_analyses, request.state.owner):
        if (row["source_type"] == measurement.COMPUTER and row["fingerprint"] == fingerprint
                and row["expires_at"] >= measurement.expiry(AGENT_MINUTES)):
            return Analysis.model_validate(row)
    created = measurement.computer_analysis(hello, fingerprint)
    try:
        await storage.run(store.save_analysis, request.state.owner, created.model_dump(), mutation=True)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    return created


@app.post("/api/v1/connections", status_code=201, operation_id="connectComputer")
async def connect_computer(data: ConnectRequest, request: Request):
    login = logins.claim(data.code_sha256)
    if not login:
        raise InputError("That code is wrong, already used or expired. Run the login command again")
    connected = False
    try:
        hello = login.hello
        if data.analysis_id:
            analysis = await owned(request, data.analysis_id)
        else:
            analysis = await computer_analysis(request, hello)
        # A wrong project is refused without using up the code.
        measurement.check_services(analysis, [hello.entry_service, *hello.targets, *hello.callers])
        secret = secrets.token_urlsafe(32)
        # Never outlasts the record it is stored in.
        expires = min(measurement.expiry(AGENT_MINUTES), analysis.expires_at, key=datetime.fromisoformat)
        agent = Agent(sha256=digest_of(secret), expires_at=expires, **hello.model_dump(exclude={"callers"}))
        if not await change_analysis(request, analysis.id, measurement.connect, agent.model_dump()):
            raise HTTPException(404, detail="Analysis not found or expired")
        connected = True
    finally:
        if not connected:
            login.claimed = False
    login.connection = {"token": f"{analysis.id}.{secret}", "expires_at": expires}
    return {"analysis_id": analysis.id}


@app.post(AGENT_PREFIX + "session", operation_id="resumeAgent")
async def resume_agent(request: Request):
    aid, digest = bearer(request)
    reply = await change_analysis(request, aid, measurement.resume, digest)
    if not reply:
        raise refused()
    return reply


@app.post(AGENT_POLL_PATH, operation_id="pollAgent")
async def poll_agent(request: Request):
    aid, digest = bearer(request)
    reply = await change_analysis(request, aid, measurement.poll, digest)
    if not reply:
        raise refused()
    return reply


@app.post(AGENT_REPORT_PATH, status_code=201, operation_id="submitProjectReport")
async def submit_report(data: ProjectReport, request: Request):
    aid, digest = bearer(request)
    if not await change_analysis(request, aid, measurement.attach_report, digest, data.model_dump()):
        raise refused()
    return {"status": "received"}


@app.post(AGENT_PREFIX + "disconnect", status_code=204, operation_id="endAgent")
async def end_agent(request: Request):
    aid, digest = bearer(request)
    if not await change_analysis(request, aid, measurement.disconnect, digest):
        raise refused()


@app.post(AGENT_PREFIX + "results", status_code=201, operation_id="submitResult")
async def submit_result(data: JobResult, request: Request):
    aid, digest = bearer(request)
    found = await change_analysis(request, aid, measurement.read, digest, write=False)
    if not found:
        raise refused()
    analysis = Analysis.model_validate(found)
    job = analysis.agent.job
    if not job or job.id != data.job_id:
        raise HTTPException(409, detail="This test is no longer waiting for results")
    measured = stress = None
    if data.error is None:
        if job.kind == "retries" and data.retries and not data.stress:
            measured = measurement.build(analysis, data.retries).model_dump()
        elif job.kind == "stress" and data.stress and not data.retries:
            stress = measurement.build_stress(analysis, data.stress).model_dump()
        else:
            raise InputError("The results are not of the kind this test asked for")
    if not await change_analysis(request, aid, measurement.finish, digest, data.job_id, measured, stress, data.error):
        raise refused()
    return {"status": "received"}


def validation_status():
    # Only a release-maintainer verified, tracked sample report is trusted.
    path = ROOT / "validation" / "verified-sample.json"
    if not path.exists():
        return dict(status="unavailable", detail="No verified CI measurement has been bundled. Run the committed Compose validation workflow; simulated values are not measurements.",
                    workflow_url=None, commit_sha=None, measured_at=None, cases=[])
    return json.loads(path.read_text())


@app.get("/api/v1/validation", operation_id="getValidation")
def validation():
    return validation_status()


@app.get("/api/v1/analyses/{analysisId}/report", operation_id="getReport")
async def report(analysisId: str, request: Request):
    a = await owned(request, analysisId)
    return dict(schema_version="1.0", generated_at=utcnow(), analysis=a.model_copy(update={"agent": None}),
                simulations=await request.app.state.storage.run(store.simulations, request.state.owner, analysisId),
                measured_validation=validation_status(), limitations=LIMITATIONS)


class CompressAssets(GZipMiddleware):
    """Gzip for the built files only. API responses can mix secrets with input, so they stay as they are."""

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/assets/"):
            await super().__call__(scope, receive, send)
        else:
            await self.app(scope, receive, send)


def serve_frontend(application: FastAPI, directory: str) -> None:
    """Serve the built workbench from the API process, so one free service hosts both."""
    root = Path(directory).resolve()
    index = root / "index.html"
    if not index.is_file():
        raise RuntimeError("CASCADEGRAPH_STATIC_DIR has no index.html; build the frontend first")
    application.add_middleware(CompressAssets, compresslevel=6)

    @application.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def frontend(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, detail="Not found")
        file = (root / path).resolve()
        if file.is_relative_to(root) and file.is_file():
            return FileResponse(file)
        if path.startswith("assets/"):
            raise HTTPException(404, detail="Not found")
        # Client-side routes such as /analyses/{id} load the application shell.
        return FileResponse(index)


# Registered last so every API route takes precedence.
if os.getenv("CASCADEGRAPH_STATIC_DIR"):
    serve_frontend(app, os.environ["CASCADEGRAPH_STATIC_DIR"])
