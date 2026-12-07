# Bug, Risk, and Optimization Ledger

**Branch:** `fix/promotion-trial-isolation`  
**Baseline:** `8a871c21ed68113a3b5c2c75cd653404550ea1e1`  
**Rule:** findings below are evidence-led. "Confirmed" means visible in the inspected code; "needs reproduction" means the risk is plausible but not yet proven by a failing test.

## Confirmed findings

| ID | Type | Severity | Area | Finding / evidence | Next action | Status |
|---|---|---:|---|---|---|---|
| BUG-001 | BUG | P1 | Packaging | `package.json` includes `README.md` in `files`, but root README was absent. | Added root README; `npm pack --dry-run` lists it. | Verified locally |
| BUG-002 | BUG | P0 | MCP identity/isolation | `src/mcp/tools.mjs` hardcodes `tenant: "mcp"` and ignores `_ctx`. `CapabilityGraph` and `EventLog` are shared, and `invoke()` does not enforce tenant ownership; tenant is metadata, not an access boundary. | Design authenticated principal propagation plus tenant-partitioned graph, events, runs, sessions, and filesystem; add adversarial two-tenant tests before enabling multi-user MCP. | Confirmed; remediation requires isolation design |
| BUG-003 | BUG | P1 | Model registry | `src/model_registry.mjs` stores provider/quota/RPM/TPM/RPD but not context-window or tool-calling metadata called for by the Phase 1 benchmark. | Extend metadata contract and boot validation. | Open |
| BUG-004 | BUG | P1 | Session persistence | `SessionStore._load()` silently returned an empty map after read/parse failure; direct index writes could truncate state on interruption. | Fail-closed corrupt-index handling and fsync + atomic rename in `7525616c`; 3 tests pass (`test/phase2-sessions.test.mjs`). | Verified locally |
| BUG-005 | BUG | P1 | Session lifecycle | `SessionStore.reap()` removes records from the index but intentionally leaves session work directories; repeated expiry can accumulate disk usage. | Add artifact retention/cleanup policy and tests. | Open |
| BUG-006 | BUG | P1 | Process environment | `ProcStore.start()` and `ShellStore.spawn()` merged all of `process.env` into child env and blocked only a short denylist. | Host allowlist and explicit session/task env layering in `c1af5a12`; 3 tests pass (`test/phase2-child-env.test.mjs`). | Verified locally |
| BUG-007 | BUG | P1 | Event retention | Event rotation defaults to keeping only two archives, despite comments describing full history preservation. | Clarify retention guarantees; make policy configurable and observable. | Open |
| BUG-008 | BUG | P0 | MCP perimeter | MCP server previously accepted unauthenticated requests, allowed wildcard CORS, and permitted configurable remote binds. | Remote binds now require `AGENTRY_MCP_AUTH_TOKEN`; configured bearer auth protects every HTTP route; wildcard CORS removed in favor of exact origin allowlist. Commits `3039f341`, `ff591427`. | Implemented; local verification pending |
| BUG-009 | BUG | P0 | Auth bridge secrets | `src/runtime/auth_bridge.mjs` had a hard-coded default for `DSH_ADMIN_TOKEN`. | Removed fallback; startup now fails closed without injected `DSH_ADMIN_TOKEN`; covered by config tests. Commit `00cd8ac8`. | Implemented; local verification pending |
| BUG-010 | BUG | P1 | Auth bridge CORS | Auth bridge returned wildcard CORS headers. | Added exact `AUTH_BRIDGE_ALLOWED_ORIGINS` allowlist; unlisted browser origins are rejected and no wildcard is emitted. Commit `00cd8ac8`. | Implemented; local verification pending |
| BUG-011 | BUG | P2 | Documentation | The header comment in `src/mcp/tools.mjs` says “Seven primitives” while the registry includes eight tools (reason, check, search, build, build_from_plan, invoke, status, trace). | Correct the stale source comment and add a registry-count test. | Open |
| BUG-012 | BUG | P1 | Auth bridge credential exposure | Provisioning response embeds the DSH user API key in a URL query parameter (`/?token=...`), which can leak through browser history, logs, analytics, and referrers. | Trace the external DSH client contract and replace query-token transport with a safer handoff without breaking login. | Confirmed; compatibility investigation required |
| BUG-013 | BUG | P0 | Kernel API perimeter | Kernel HTTP API had no request authentication and accepted configurable host binding; every session/filesystem/process/language route was exposed to any reachable client if bound remotely. | Remote binding now requires `AGENTRY_KERNEL_AUTH_TOKEN`; bearer auth is checked on every route. Commit `ee22066e`; local verification pending. | Implemented; local verification pending |
| BUG-014 | BUG | P1 | HTTP request handling | Auth bridge accumulated the full request before enforcing its size cap; MCP/kernel destroyed sockets on oversized bodies instead of consistently draining and returning bounded errors. | Added shared bounded streaming reader with stable `BODY_TOO_LARGE` errors and 400/413 handling across auth bridge, MCP, and kernel. Commit `c8dc99fb`; tests pending. | Implemented; local verification pending |
| RISK-012 | RISK | P1 | Documentation/compatibility | `AGENTS.md` adapter/build matrix and language claims need to be reconciled with current renderer, installer, and tests. | Generate a verified capability matrix. | Open |

## Risks requiring reproduction or deeper audit

| ID | Type | Severity | Area | Risk / evidence | Test required | Status |
|---|---|---:|---|---|---|---|
| RISK-001 | RISK | P0 | Multi-tenant | Confirmed: MCP calls use a fixed tenant; graph and event storage are shared; invoke does not check tenant ownership. | Implement storage partitioning and authorization; two-principal cross-tenant read/write/invoke tests. | Confirmed; P0 design required |
| RISK-002 | RISK | P0 | Kernel | Child processes previously inherited host environment by default. | Host allowlist implemented; 3 regression tests pass in `test/phase2-child-env.test.mjs` (commit `c1af5a12`). Add process-level integration coverage. | Mitigated; integration test pending |
| RISK-003 | RISK | P0 | Kernel | Process stop/timeout previously targeted only direct child processes. | Shell and persistent-process launches now create process groups on POSIX; stop/timeout/reap signal the group. Descendant integration test added. Commit `43597302`; local verification pending. | Implemented; local verification pending |
| RISK-004 | RISK | P0 | Filesystem | Session path guard includes realpath checks, but symlink race/TOCTOU and write-time path replacement need testing. | Concurrent symlink swap during writes and directory creation. | Open |
| RISK-005 | RISK | P1 | MCP | Wildcard CORS is not an auth bypass by itself, but browser exposure and remote bind configuration need an explicit deployment policy. | Remote bind policy, bearer enforcement, and exact origin allowlist implemented; local integration tests added. | Mitigated pending local verification |
| RISK-006 | RISK | P1 | Auth bridge | Firebase verification must be checked for issuer/audience/expiry and replay semantics; current helper delegates lookup to Identity Toolkit. | Invalid, expired, wrong-project, revoked token cases. | Open |
| RISK-007 | RISK | P1 | Graph | Graph replay skipped malformed JSONL lines; compaction also silently omitted malformed records. | Replay now fails closed with `GRAPH_CORRUPT` and file/line metadata; compaction refuses to rewrite corrupt input after preserving an archive. Two regression tests added. Commit `b331b902`; local verification pending. | Implemented; recovery tooling still open |
| RISK-008 | RISK | P1 | Graph | Append, compaction, and cache invalidation across processes need concurrency testing. | Multi-process append/compact/read stress test. | Open |
| RISK-009 | RISK | P1 | Events | Event rotation rewrites live log and prunes archives; concurrent writers may race. | Concurrent append/rotation and crash injection remain open. Separately, `EventLog.all()` and `recent()` now report malformed complete records instead of silently skipping them; two tests added in `aa097968`. | Partially mitigated; rotation race open |
| RISK-010 | RISK | P1 | Session store | Session index writes were direct, not atomic. | Atomic temp-write/fsync/rename implemented; corrupt index fails closed; 3 tests pass in `test/phase2-sessions.test.mjs` (commit `7525616c`). Add crash-injection test. | Mitigated; crash test pending |
| RISK-011 | RISK | P1 | Process supervisor | Restart policy, process limits, log bounds, and stop timeout need edge-case tests. | Added bounded restart count (default 5, max 50), capped exponential delay, pending-restart cancellation on stop, and a restart-limit test. Process-tree handling also added. Commit `31674629`; full local verification pending. | Partially mitigated; limits/log flood still need tests |
| RISK-017 | RISK | P1 | MCP protocol | Batch requests are handled serially; SSE session lifecycle and notifications need conformance tests. | MCP conformance and concurrent client tests. | Open |
| RISK-013 | RISK | P1 | Model registry | Failed refresh currently leaves prior model map intact in some paths, but stale-snapshot policy and age limits need explicit behavior. | Provider outage and stale registry tests. | Open |
| RISK-014 | RISK | P1 | Synthesis | Build support differs across adapters and languages; renderer presence is not evidence of working compilation/install. | Per-adapter, per-language end-to-end matrix. | Open |
| RISK-015 | RISK | P1 | Trial gate | Magic-byte validation covers known extensions only; schema/semantic correctness is not generally established. | False-positive/negative trial corpus. | Open |
| RISK-016 | RISK | P2 | Backups | Two full historical source trees are tracked; their unique changes and provenance have not yet been compared against active `src/`. | Tree diff and unique-file inventory before deletion. | Open |

## Optimization backlog

| ID | Type | Priority | Area | Opportunity | Measurement before change | Status |
|---|---|---:|---|---|---|---|
| OPT-001 | OPTIMIZATION | P2 | Graph | Index or incremental replay for large capability graphs. | Replay and lookup at 1k/10k/100k nodes. | Open |
| OPT-002 | OPTIMIZATION | P2 | Cache | Reduce unnecessary invalidation while preserving cross-process correctness. | Cache hit rate and stale-read tests. | Open |
| OPT-003 | OPTIMIZATION | P2 | Sessions | Session reuse and cleanup policy. | Create/prepare/invoke latency and disk usage. | Open |
| OPT-004 | OPTIMIZATION | P2 | Synthesis | Dependency cache and deterministic lockfiles. | Cold vs warm build, cache integrity. | Open |
| OPT-005 | OPTIMIZATION | P2 | Providers | Circuit breakers and fallback latency improvements. | Error-rate and p95 latency by provider. | Open |
| OPT-006 | OPTIMIZATION | P2 | Watchers | Jitter, bounded concurrency, and backpressure. | Tick duration, queue depth, retry storms. | Open |
| OPT-007 | OPTIMIZATION | P2 | Logs | Structured, correlated, redacted logs. | Trace reconstruction and redaction tests. | Open |
| OPT-008 | OPTIMIZATION | P2 | Package | Exclude backups, local data, and development-only files from published package. | `npm pack --dry-run` contents. | Open |
| OPT-009 | OPTIMIZATION | P2 | CI | Add package smoke test and dependency audit to CI. | Node 22 pipeline evidence. | Open |

## Resolved / inherited from Phase 1

### Phase 2 fixes verified locally

| ID | Finding | Resolution |
|---|---|---|
| P2-FIX-001 | Child processes inherited arbitrary host environment variables. | Added host environment allowlist and explicit session/task environment layering; `test/phase2-child-env.test.mjs` (3/3 pass). Commit `c1af5a12`. |
| P2-FIX-002 | Corrupt session index could be silently treated as empty and overwritten; writes were non-atomic. | Fail closed on corrupt index; write temp file, fsync, atomic rename; `test/phase2-sessions.test.mjs` (3/3 pass). Commit `7525616c`. |

## Resolved / inherited from Phase 1

| ID | Finding | Resolution |
|---|---|---|
| FIX-001 | Trial used production capability identity. | Temporary trial identity and quarantine. |
| FIX-002 | Concurrent promotion could race. | Per-capability operation lock. |
| FIX-003 | Promotion failure could leave lock metadata. | Lock cleanup on handled and unexpected failures. |
| FIX-004 | Handler file could be swapped before graph persistence failed. | Restore original handler on persistence failure. |
| FIX-005 | Trial could be invoked before adoption. | Invocation rejects quarantined trial nodes. |
| FIX-006 | Adoption could race for same target. | Serialize by proposal and target. |
| FIX-007 | Partial adoption could be stranded after crash. | Provenance-based recovery. |
| FIX-008 | Watch retries could consume permanent-failure budget. | Retryable/rate-limited deferral. |
| FIX-009 | Runtime promotion tick was missing. | `_maybePromoteTick()` restored. |
| FIX-010 | Root package entry point was corrupted. | `src/index.mjs` restored. |
| FIX-011 | Unused vulnerable Nodemailer dependency. | Removed from package manifest and lockfile; `npm ci` succeeded and `npm audit` reports 0 vulnerabilities. |

## Ledger maintenance

When an item changes, update its status and add the commit SHA, test name, and verification evidence. Do not close an item solely because code was edited.


## Additional Phase 2 implementation evidence

| Commit | Change | Verification |
|---|---|---|
| `00cd8ac8` | Require injected DSH admin credential; auth-bridge origin allowlist; remove wildcard CORS. | `test/phase2-auth-bridge-config.test.mjs` added; local run pending. |
| `3039f341` | Require bearer authentication for MCP requests when configured; remote binds fail closed without token; exact CORS origins. | `test/phase2-mcp-security.test.mjs` added; local run pending. |
| `ff591427` | Allow valid CORS preflight before bearer authentication; correct SSE heartbeat line endings. | Included in MCP security test batch. |
| `e582d81c` | Cover allowed and rejected MCP preflight requests. | Local run pending. |



| Commit | Change | Verification |
|---|---|---|
| `ee22066e` | Kernel API remote binds require `AGENTRY_KERNEL_AUTH_TOKEN`; bearer authentication protects every route. | `test/phase2-kernel-security.test.mjs` added; local run pending. |
| `43597302` | Shell and persistent child-process stop/timeout/reap target process groups on POSIX; stop cancels pending restart. | `test/phase2-process-tree.test.mjs` added; local run pending. |


| Commit | Change | Verification |
|---|---|---|
| `31674629` | Bounded persistent-process restart attempts with capped exponential backoff; stop cancels pending restart; process-tree test now waits for descendant readiness. | `test/phase2-process-tree.test.mjs` includes restart-limit coverage; local run pending. |


| Commit | Change | Verification |
|---|---|---|
| `b331b902` | Graph replay fails closed on malformed JSONL with file/line diagnostics; compaction preserves source/archive and refuses malformed input. | `test/phase2-graph-corruption.test.mjs` (2 tests) added; local run pending. |
| `aa097968` | EventLog full/tail reads surface malformed persisted records instead of silently dropping evidence. | `test/phase2-event-corruption.test.mjs` (2 tests) added; local run pending. |


| Commit | Change | Verification |
|---|---|---|
| `c8dc99fb` | Shared bounded HTTP body reader used by auth bridge, MCP and kernel; oversized bodies are drained and rejected with stable 413 handling. | `test/phase2-http-body.test.mjs` (3 tests) added; local run pending. |
