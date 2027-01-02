"""Versioned domain contracts. None is unknown, never an implied default."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MODEL_VERSION = "des-1.0"


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Evidence(StrictModel):
    path: str
    line_start: int
    line_end: int
    excerpt: str
    sha256: str


class Backoff(StrictModel):
    kind: Literal["none", "fixed", "exponential", "unknown"] = "unknown"
    delay_ms: float | None = None
    multiplier: float = 2
    cap_ms: float | None = None
    jitter_ms: float = 0


class Policy(StrictModel):
    id: str
    framework: str
    symbol: str
    service_id: str | None = None
    edge_id: str | None = None
    source_semantics: str
    source_value: int | None = None
    max_total_attempts: int | None = None
    retry_on: list[str] = Field(default_factory=list)
    backoff: Backoff = Field(default_factory=Backoff)
    per_attempt_timeout_ms: float | None = None
    overall_deadline_ms: float | None = None
    resolution_status: str = "unresolved"
    extraction_method: str = "python_ast"
    confidence: str = "deterministic"
    evidence: list[Evidence] = Field(default_factory=list)
    unresolved: list[str] = Field(default_factory=list)
    confirmed: bool = False
    confirmation_note: str | None = None
    category_limits: dict[str, int | None] = Field(default_factory=dict)
    allowed_methods: list[str] | None = None


class ServiceNode(StrictModel):
    id: str
    name: str
    startup_dependencies: list[str] = Field(default_factory=list)
    evidence: list[Evidence] = Field(default_factory=list)


class DependencyEdge(StrictModel):
    id: str
    source: str
    target: str
    evidence_kind: str
    confirmed: bool = False
    policy_ids: list[str] = Field(default_factory=list)
    evidence: list[Evidence] = Field(default_factory=list)
    confirmation_note: str | None = None


class Finding(StrictModel):
    severity: str
    title: str
    detail: str
    category: Literal["analysis", "security"] = "analysis"
    evidence: list[Evidence] = Field(default_factory=list)


class RepositorySource(StrictModel):
    repository_url: str
    commit_sha: str
    ref: str
    project_path: str = "."
    supplemented_paths: list[str] = Field(default_factory=list)


ServiceName = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")]


class MeasuredCall(StrictModel):
    caller: ServiceName
    target: ServiceName
    # Times the caller reached the target, one number per request.
    attempts: list[Annotated[int, Field(ge=0, le=100000, strict=True)]] = Field(min_length=1, max_length=20)


class MeasuredScenarioUpload(StrictModel):
    fault: Literal["none", "error", "delay"]
    target: ServiceName | None = None
    delay_ms: int | None = Field(default=None, ge=1, le=10000, strict=True)
    statuses: list[Annotated[int, Field(ge=0, le=599, strict=True)]] = Field(min_length=1, max_length=20)
    durations_ms: list[Annotated[int, Field(ge=0, le=600000, strict=True)]] = Field(min_length=1, max_length=20)
    calls: list[MeasuredCall] = Field(min_length=1, max_length=20)


class MeasurementUpload(StrictModel):
    """What the user-run tool sends: numbers and service names, nothing else."""

    schema_version: Literal[1]
    tool_version: str = Field(max_length=20, pattern=r"^\d+\.\d+\.\d+$")
    entry_service: ServiceName
    requests_per_scenario: int = Field(ge=1, le=20, strict=True)
    scenarios: list[MeasuredScenarioUpload] = Field(min_length=1, max_length=10)


class MeasuredScenario(MeasuredScenarioUpload):
    # Simulator attempts per request into each called service; added by the server.
    predicted: dict[str, float] | None = None


class UserMeasurement(StrictModel):
    received_at: str
    tool_version: str
    entry_service: str
    requests_per_scenario: int
    scenarios: list[MeasuredScenario]
    prediction_unavailable: str | None = None


class ConnectRequest(StrictModel):
    """The code shown by `login`, typed by the signed-in user."""

    # SHA-256 of the code in capitals, so the code itself never leaves the page.
    code_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    # Attach the computer to this uploaded project; omit to connect without source.
    analysis_id: str | None = Field(default=None, max_length=64)


class AgentHello(StrictModel):
    """What the connected tool says about the project: service names only."""

    tool_version: str = Field(max_length=20, pattern=r"^\d+\.\d+\.\d+$")
    entry_service: ServiceName
    targets: list[ServiceName] = Field(min_length=1, max_length=8)
    # Services that make the counted calls; some may be neither the entry nor a target.
    callers: list[ServiceName] = Field(default_factory=list, max_length=20)


class TestRequest(StrictModel):
    """A test chosen in the web page. The tool enforces the same limits itself."""

    kind: Literal["retries", "stress"]
    requests: int = Field(ge=1, le=1000, strict=True)
    concurrency: int = Field(default=1, ge=1, le=50, strict=True)
    fault: Literal["none", "error", "delay"] = "none"
    target: ServiceName | None = None
    delay_ms: int | None = Field(default=None, ge=1, le=10000, strict=True)

    @model_validator(mode="after")
    def consistent(self):
        if (self.fault == "none") != (self.target is None) or (self.fault == "delay") != (self.delay_ms is not None):
            raise ValueError("A fault needs a target service, and only a delay takes delay_ms")
        if self.kind == "retries" and (self.requests > 20 or self.concurrency != 1 or self.fault == "error"):
            raise ValueError("A retry check sends 1-20 requests one at a time and fails every service in turn")
        return self


class TestJob(TestRequest):
    id: str
    status: Literal["queued", "running"]
    created_at: str
    started_at: str | None = None


class Agent(StrictModel):
    sha256: str
    expires_at: str
    # None until the services are up and the tool first asks for work.
    last_seen: str | None = None
    tool_version: str
    entry_service: str
    targets: list[str]
    job: TestJob | None = None
    last_error: str | None = None


class StatusCount(StrictModel):
    status: int = Field(ge=0, le=599, strict=True)
    count: int = Field(ge=1, le=1000, strict=True)


class StressCall(StrictModel):
    caller: ServiceName
    target: ServiceName
    total: int = Field(ge=0, le=10_000_000, strict=True)


Milliseconds = Annotated[int, Field(ge=0, le=600000, strict=True)]


class StressUpload(StrictModel):
    requests: int = Field(ge=1, le=1000, strict=True)
    elapsed_ms: Milliseconds
    p50_ms: Milliseconds
    p95_ms: Milliseconds
    p99_ms: Milliseconds
    max_ms: Milliseconds
    statuses: list[StatusCount] = Field(min_length=1, max_length=40)
    calls: list[StressCall] = Field(min_length=1, max_length=20)


class StressRun(StressUpload):
    # The test settings and the prediction are added by the server.
    received_at: str
    entry_service: str
    planned_requests: int
    concurrency: int
    fault: str
    target: str | None = None
    delay_ms: int | None = None
    predicted: dict[str, float] | None = None


class JobResult(StrictModel):
    job_id: str = Field(max_length=64)
    retries: MeasurementUpload | None = None
    stress: StressUpload | None = None
    error: str | None = Field(default=None, max_length=300)


class ProjectReport(StrictModel):
    """Analysis of a project made on its owner's computer. It carries no source text."""

    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    file_count: int = Field(ge=0, le=2000, strict=True)
    status: Literal["succeeded", "partial"]
    requested_files: list[str] = Field(default_factory=list, max_length=10)
    nodes: list[ServiceNode] = Field(default_factory=list, max_length=20)
    edges: list[DependencyEdge] = Field(default_factory=list, max_length=40)
    policies: list[Policy] = Field(default_factory=list, max_length=100)
    findings: list[Finding] = Field(default_factory=list, max_length=200)
    stages: list[str] = Field(default_factory=list, max_length=20)
    assumptions: list[str] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def consistent(self):
        services = [node.id for node in self.nodes]
        policies = [policy.id for policy in self.policies]
        edges = [edge.id for edge in self.edges]
        if any(len(set(ids)) != len(ids) for ids in (services, policies, edges)):
            raise ValueError("A service, policy or call is listed twice")
        if any(len(name) > 80 for name in services):
            raise ValueError("A service name is too long")
        for edge in self.edges:
            if edge.source not in services or edge.target not in services or not set(edge.policy_ids) <= set(policies):
                raise ValueError("A call names a service or policy that is not in the report")
        for policy in self.policies:
            backoff = policy.backoff
            numbers = (backoff.delay_ms, backoff.multiplier, backoff.cap_ms, backoff.jitter_ms,
                       policy.per_attempt_timeout_ms, policy.overall_deadline_ms)
            if any(value is not None and not 0 <= value <= 1e12 for value in numbers):
                raise ValueError("A policy has a value out of range")
            if policy.max_total_attempts is not None and not 0 <= policy.max_total_attempts <= 101:
                raise ValueError("A policy has a value out of range")
        items = [*self.nodes, *self.edges, *self.policies, *self.findings]
        if any(evidence.excerpt for item in items for evidence in item.evidence):
            raise ValueError("A report must not contain source text")
        pending = [self.model_dump()]
        while pending:
            value = pending.pop()
            if isinstance(value, str) and len(value) > 600:
                raise ValueError("A text in the report is too long")
            if isinstance(value, dict):
                pending.extend([*value.keys(), *value.values()])
            elif isinstance(value, list):
                pending.extend(value)
        return self


class Analysis(StrictModel):
    id: str
    name: str
    source_type: str
    status: str
    created_at: str
    expires_at: str
    file_count: int
    service_count: int = 0
    policy_count: int = 0
    fingerprint: str
    repository: RepositorySource | None = None
    requested_files: list[str] = Field(default_factory=list)
    nodes: list[ServiceNode] = Field(default_factory=list)
    edges: list[DependencyEdge] = Field(default_factory=list)
    policies: list[Policy] = Field(default_factory=list)
    findings: list[Finding] = Field(default_factory=list)
    stages: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    agent: Agent | None = None
    user_measurement: UserMeasurement | None = None
    stress_runs: list[StressRun] = Field(default_factory=list)
    # Set once the connected computer has sent its own analysis of the project.
    local_fingerprint: str | None = None

    @model_validator(mode="before")
    @classmethod
    def drop_retired_fields(cls, data):
        """Analyses stored before `login` replaced one-time commands still carry this key."""
        if isinstance(data, dict) and "measure_code" in data:
            return {key: value for key, value in data.items() if key != "measure_code"}
        return data


class AnalysisInput(StrictModel):
    source_type: Literal["sample"]
    use_ai: bool = False


class RepositoryInput(StrictModel):
    repository_url: str = Field(min_length=10, max_length=300)
    ref: str = Field(default="", max_length=200)
    project_path: str = Field(default=".", max_length=200)
    use_ai: bool = False


class PolicyConfirmation(StrictModel):
    max_total_attempts: int = Field(ge=1, le=10, strict=True)
    note: str = Field(min_length=3, max_length=300)
    per_attempt_timeout_ms: float | None = Field(default=None, ge=1, le=60000)
    overall_deadline_ms: float | None = Field(default=None, ge=1, le=120000)


class EdgeConfirmation(StrictModel):
    note: str = Field(min_length=3, max_length=300)


class Scenario(StrictModel):
    name: str = Field(default="Downstream failure", min_length=1, max_length=80)
    mode: Literal["healthy", "latency", "timeout", "intermittent", "correlated"] = "intermittent"
    seed: int = Field(default=42, ge=0, le=2147483647, strict=True)
    requests: int = Field(default=50, ge=1, le=500, strict=True)
    arrival_rate: float = Field(default=5, ge=0.1, le=100)
    service_time_ms: float = Field(default=20, ge=1, le=5000)
    fault_latency_ms: float = Field(default=200, ge=0, le=10000)
    failure_rate: float = Field(default=0.5, ge=0, le=1)
    per_attempt_timeout_ms: float = Field(default=500, ge=1, le=10000)
    deadline_ms: float = Field(default=5000, ge=1, le=60000)
    concurrency: int = Field(default=10, ge=1, le=100, strict=True)
    queue_limit: int = Field(default=50, ge=0, le=1000, strict=True)
    candidate_attempts: int | None = Field(default=None, ge=1, le=10, strict=True)
    candidate_backoff_ms: float = Field(default=100, ge=0, le=5000)
    candidate_jitter_ms: float = Field(default=25, ge=0, le=5000)
    entry_service: str | None = None
