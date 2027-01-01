# CascadeGraph

An evidence-backed, pre-deployment retry-policy analyzer for backend and platform
engineers. Safely inspect a public GitHub URL, supported source files, bundled sample or bounded repository ZIP, review
source-backed policies and call edges, then run deterministic what-if simulations.

## Working scope
- Public GitHub URLs with pinned-commit provenance, ZIPs up to 50 MiB, and
  supported individual source/configuration files with missing-file guidance.
- Compose service definitions and explicit `cascadegraph.yaml` call topology.
- Evidence-labelled supported environment/client references; startup ordering is
  never treated as proof of request traffic.
- Python AST extraction for supported Tenacity and urllib3/requests patterns.
- Istio retry/timeout extraction, with unknown proxy backoff kept unresolved.
- Optional real AI extraction of the bundled custom loop, with schema and local
  source checks. Disabled by default per analysis; no mock fallback in production.
- Seeded discrete-event simulation of retries, backoff, jitter, timeouts,
  deadlines, worker concurrency, FIFO queues and controlled leaf failures.
- Policy correction, baseline/candidate comparison, session history, deletion,
  source evidence inspection and JSON report export.
- A real three-service Compose experiment and least-privilege GitHub Actions.

## Run it for free
```sh
./scripts/run-local.sh   # then open http://127.0.0.1:8000
```
See [free local and online hosting](docs/FREE_HOSTING.md).

## Run in Replit
Use the managed workflows:
`artifacts/cascadegraph: web` and `artifacts/api-server: API Server`.
They provide ports/routing. The Python API lives under `/api`; React under `/`.
The unused Express and PostgreSQL scaffolds are not the runtime backend.

Restore dependencies with `pnpm install --frozen-lockfile` and `uv sync --frozen`.
For a fresh PostgreSQL development database, run
`uv run --frozen python -m cascadegraph_runtime.setup_database` before starting
the API. See [PostgreSQL setup and local data migration](docs/POSTGRESQL.md).
Python 3.13 and Node 24 are used. Do not install uploaded project dependencies.

## Verify
```sh
uv run --frozen pytest -q
uv run --frozen ruff check src tests
pnpm --filter @workspace/api-spec run codegen
pnpm run typecheck
pnpm --filter @workspace/cascadegraph test
```
Generated API helpers come from the workspace OpenAPI specification. Production
builds receive `PORT` and `BASE_PATH` from the managed artifact workflow.

## Real validation
Run **Real Compose validation** in GitHub Actions. It starts three actual services,
injects faults, collects independent HTTP counters, runs equivalent simulation
scenarios, compares counts and uploads JSON results. See
[the protocol](docs/VALIDATION_PROTOCOL.md). A workflow definition alone is not
proof of a successful run; check the workflow's run history.

## Security and limitations
No uploaded or downloaded source is executed. Public imports use fixed GitHub
hosts, reject redirects/non-public destinations, and never use the creator's
connected account. No Docker socket or privileged workload is used
in the Replit application. AI transmission is opt-in and redacted heuristically,
not guaranteed secret-free. No arbitrary-host URL ingestion or private multi-user
mode. Private repositories require an archive or source-file upload.

PostgreSQL stores normalized snapshots with verified account ownership (a browser cookie where sign-in is off) and 24-hour
retention. An explicit SQLite path is supported only for local/tests. Export important reports. Model output
is a prediction under explicit assumptions, never a production safety guarantee.
See [threat model](docs/THREAT_MODEL.md), and
[limitations](docs/KNOWN_LIMITATIONS.md).

A deployment requires a Google, GitHub or email account, handled by Clerk;
signed-out visitors see a homepage that explains the product and gives the
Homebrew install command. `cascadegraph-measure login` then shows a 12-character
code, which the user signs in to enter. Tests run on the user's computer. The tool
also analyzes the project there and sends the results (service names and calls,
retry settings, security findings, file names, line numbers and function names), so
the graph, simulation, security and report pages work; source code is not sent.
Local runs without
Clerk keys are open and have no accounts. See
[authentication setup and ownership](docs/AUTHENTICATION.md).
