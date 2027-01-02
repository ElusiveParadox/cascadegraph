# Threat model

## Assets and boundaries
Untrusted archives/source → bounded in-memory ingestion → safe parsers → normalized
session-owned snapshots. Optional redacted source → external LLM → untrusted
proposal → source/schema validation. Trusted committed sample → ephemeral GitHub
runner → measured artifact → maintainer-verified report. The browser never gets
provider or GitHub credentials. PostgreSQL retains only minimal redacted evidence.

## Threats and controls
| Threat | Control | Residual risk / verification |
|---|---|---|
| Code execution | AST and SafeLoader only; never import/eval source | Parser library bugs; dependency auditing and fixtures |
| ZIP traversal, symlinks, bombs | No filesystem extraction; reject unsafe names, links, duplicates, encrypted members; per-entry/count/ratio/expanded limits | 50 MiB compressed, 200 MiB declared expanded, 20 MiB retained supported source, 512 KiB/source file, 2,000 entries |
| YAML bombs and duplicate keys | Reject aliases, custom tags, duplicate keys, non-string keys and deep nesting | Parser recursion bounded by file-size checks |
| SSRF / credential confusion | Parse only public GitHub root URLs; construct API/codeload URLs ourselves, reject redirects and non-public DNS results, fixed HTTPS hosts, time/byte limits, no ambient proxy or OAuth credentials | Trusted GitHub DNS/TLS and upstream availability; adversarial regression tests required before release |
| Prompt injection | Source is data, no tools, bounded opt-in context, schema and local AST evidence checks | Source-understanding remains limited; unknown on failure |
| Secret disclosure | Drop env files, redact evidence/LLM context, never log input or provider errors | Heuristic redaction cannot guarantee detection of all secrets; review uploads |
| Cross-session access | Verified Clerk session cookies for accounts; sign-in required where configured; high-entropy HttpOnly SameSite cookies only where it is off; separate owner namespaces; ownership queries for every record; deletion cascades | No guest recovery; guest cookie possession grants its session. No team sharing or roles |
| CSRF | SameSite strict plus origin/netloc checks on mutations; no permissive CORS | Host/proxy configuration must remain trusted |
| Exhaustion | 2,000 archive entries, 100 direct uploads, 20 services, 40 edges, 100 policies, 200k simulation events; admission held before body buffering, bounded waiting/body-read time, rate limits and retention | Single-process limits are not distributed quotas; GitHub's unauthenticated public API quota is shared |
| CI compromise | Trusted branch/sample only, minimal permissions, pinned action SHAs, no production secrets, no Docker socket in app | Base image / dependency supply chain |
| Artifact forgery | No public upload endpoint trusts measurements; verified report bundled by maintainer with actual CI provenance | Maintainer verification is a trust boundary, not cryptographic remote attestation |
| Misuse of a connected measuring tool | Tool shows a 12-character code (single use, 10 minutes, held in memory as a hash with at most 1000 pending) that a signed-in user types into the web page, which shows only `*` and sends only the SHA-256; only the tool that asked, holding a separate secret, receives the six-hour token: a random value, stored hashed by the server and kept by the tool in the macOS Keychain so it can resume without a new code, deleted when it ends; tool connects outward only; asks locally before starting and names the server; server can choose only request count, concurrency and a known failing service, with limits also enforced by the tool; `GET` to a locally typed path; the owner can disconnect from the page at any time, and `cg uninstall` ends its own connections | Whoever controls the connected browser session, or whose command the user pastes, can send load to the local project within those limits and sees its service names and counts. Someone who persuades a user to type the attacker's own code gets the attacker's computer listed in the user's account, not access to the user's computer. A connection stays usable for up to six hours even after the tool is stopped: software that can read the user's unlocked Keychain item could use its token until the owner disconnects. Masking does not stop anyone who can watch the browser while the code is typed |
| Source leaving a connected computer | The tool analyzes in a container with no network, a read-only root filesystem and project mount, no capabilities and memory, process and time limits; `.env*` files are skipped; excerpts are blanked before sending; the server rejects a report that has excerpts, unknown fields, long strings or more than 512 KiB | File names, function names, service names and finding text are sent and can themselves be sensitive. A modified tool can send anything within these limits |
| Forged analysis from a connected computer | Token-bound to one record; never replaces an uploaded or downloaded analysis; labeled as read on the owner's computer and unverifiable | The server cannot check the results against source it does not have |
| Persistence loss | PostgreSQL transactional snapshots, explicit 24-hour retention, JSON export; read-only legacy-copy source | Anonymous sessions have no account recovery. Production publication and backups need explicit verification |
| Storage outage / lock exhaustion | Lifecycle-owned async PostgreSQL pool: 8 connections, 8 waiters, 1 s acquisition, 1.5 s statements, 500 ms locks, 5 s whole-call budget; no shared web-thread-pool work | Network failures remain possible. Local/test SQLite retains isolated terminable workers and strict deadlines |
| Health probe storm | Liveness bypasses database, cookies and rate limits; readiness is read-only, one in flight, 500 ms failure cooldown; read/health Retry-After 2 s with jitter/backoff guidance | Readiness tests availability of existing schema, not write success or durability |
| Owner replacement on outage | Session lookup/creation uses bounded atomic storage; any storage error leaves cookies untouched; never interpret failure as absent owner or fail over | Cookie possession remains authorization; original owner history is tested after recovery |
| Duplicate mutation after ambiguous commit | No transparent mutation retries; running-write deadline, lost worker or commit error reports uncertain outcome, no mutation Retry-After | Users must check history and reconcile after recovery; idempotency is not provided |

## Intended mode
A bounded workbench with optional individual accounts, not a private repository
collaboration product. Clerk provides individual identity, not team permissions
or roles. Never interpret random analysis UUIDs alone as authorization.

## Tests
Adversarial archive/parser fixtures, session isolation/deletion, provider failure,
strict input validation and simulator bounds are executable repository tests.
Actual scan and CI results are in the GitHub Actions runs, not anticipated here.
Isolated SQLite outage tests inject stalled acquisition/connect/query/commit,
verify event-loop heartbeats, excess-capacity responses, cancellation/reaping,
probe cooldown/recovery, cookie continuity and concurrent ownership/quota checks.
