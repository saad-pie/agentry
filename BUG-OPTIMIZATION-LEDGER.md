# Bug, Risk, and Optimization Ledger

**Branch:** `fix/promotion-trial-isolation`  
**Baseline:** `8a871c21ed68113a3b5c2c75cd653404550ea1e1`  
**Rule:** findings below are evidence-led. "Confirmed" means visible in the inspected code; "needs reproduction" means the risk is plausible but not yet proven by a failing test.

## Confirmed findings

| ID | Type | Severity | Area | Finding / evidence | Next action | Status |
|---|---|---:|---|---|---|---|
| BUG-001 | BUG | P1 | Packaging | `package.json` includes `README.md` in `files`, but root README is absent from the branch tree. | Add README; verify `npm pack --dry-run`. | Open |
| BUG-002 | BUG | P1 | MCP identity | `src/mcp/tools.mjs` hardcodes `tenant: "mcp"` in tool invocations and ignores `_ctx`; request identity is not propagated by this adapter. | Define principal context and tenant-aware storage before enabling multi-user use. | Open |
| BUG-003 | BUG | P1 | Model registry | `src/model_registry.mjs` stores provider/quota/RPM/TPM/RPD but not context-window or tool-calling metadata called for by the Phase 1 benchmark. | Extend metadata contract and boot validation. | Open |
| BUG-004 | BUG | P1 | Session persistence | `SessionStore._load()` silently returned an empty map after read/parse failure; direct index writes could truncate state on interruption. | Implemented fail-closed corrupt-index handling and fsync + atomic rename persistence in `7525616c`; tests added, execution verification pending. | Implemented; verify |
| BUG-005 | BUG | P1 | Session lifecycle | `SessionStore.reap()` removes records from the index but intentionally leaves session work directories; repeated expiry can accumulate disk usage. | Add artifact retention/cleanup policy and tests. | Open |
| BUG-006 | BUG | P1 | Process environment | `ProcStore.start()` and `ShellStore.spawn()` merged all of `process.env` into child env and blocked only a short denylist. | Implemented host allowlist and explicit session/task env layering in `c1af5a12`; regression tests added, execution verification pending. | Implemented; verify |
| BUG-007 | BUG | P1 | Event retention | Event rotation defaults to keeping only two archives, despite comments describing full history preservation. | Clarify retention guarantees; make policy configurable and observable. | Open |
| BUG-008 | BUG | P1 | MCP perimeter | `src/mcp/server.mjs` enables wildcard CORS and can bind to a configurable host; no request authentication is visible in the inspected server. Default host is loopback, so exposure depends on deployment configuration. | Enforce loopback-only or authenticated remote mode; CORS allowlist. | Open |
| BUG-009 | BUG | P1 | Auth bridge secrets | `src/runtime/auth_bridge.mjs` has a hard-coded default for `DSH_ADMIN_TOKEN`. | Remove fallback; require injected secret and fail closed. | Open |
| BUG-010 | BUG | P1 | Auth bridge CORS | Auth bridge returns wildcard CORS headers. | Restrict allowed origins; do not treat CORS as authentication. | Open |
| BUG-011 | BUG | P2 | Documentation | The header comment in `src/mcp/tools.mjs` says “Seven primitives” while the registry includes eight tools (reason, check, search, build, build_from_plan, invoke, status, trace). | Correct the stale source comment and add a registry-count test. | Open |
| RISK-012 | RISK | P1 | Documentation/compatibility | `AGENTS.md` adapter/build matrix and language claims need to be reconciled with current renderer, installer, and tests. | Generate a verified capability matrix. | Open |

## Risks requiring reproduction or deeper audit

| ID | Type | Severity | Area | Risk / evidence | Test required | Status |
|---|---|---:|---|---|---|---|
| RISK-001 | RISK | P0 | Multi-tenant | Auth bridge provisions DSH users/workspaces, but inspected Agentry MCP adapter uses a fixed tenant and graph/session storage is not demonstrably partitioned. | Two users with same IDs; attempt cross-tenant read/write/invoke. | Open |
| RISK-002 | RISK | P0 | Kernel | Child processes inherit host environment by default; potential provider/admin secret exposure to generated code. | Spawn child and inspect only controlled test secrets. | Open |
| RISK-003 | RISK | P0 | Kernel | Process stop/timeout may kill only direct child; descendant behavior needs verification. | Spawn process tree, stop parent, verify descendants gone. | Open |
| RISK-004 | RISK | P0 | Filesystem | Session path guard includes realpath checks, but symlink race/TOCTOU and write-time path replacement need testing. | Concurrent symlink swap during writes and directory creation. | Open |
| RISK-005 | RISK | P1 | MCP | Wildcard CORS is not an auth bypass by itself, but browser exposure and remote bind configuration need an explicit deployment policy. | Test remote bind and unauthenticated requests. | Open |
| RISK-006 | RISK | P1 | Auth bridge | Firebase verification must be checked for issuer/audience/expiry and replay semantics; current helper delegates lookup to Identity Toolkit. | Invalid, expired, wrong-project, revoked token cases. | Open |
| RISK-007 | RISK | P1 | Graph | Graph replay skips malformed JSONL lines; corruption can silently hide state. | Inject malformed middle and trailing records; verify alert/recovery. | Open |
| RISK-008 | RISK | P1 | Graph | Append, compaction, and cache invalidation across processes need concurrency testing. | Multi-process append/compact/read stress test. | Open |
| RISK-009 | RISK | P1 | Events | Event rotation rewrites live log and prunes archives; concurrent writers may race. | Concurrent append during rotation and crash injection. | Open |
| RISK-010 | RISK | P1 | Session store | Session index writes are direct, not atomic; process interruption can truncate JSON. | Kill during write and verify recovery. | Open |
| RISK-011 | RISK | P1 | Process supervisor | Restart policy, process limits, log bounds, and stop timeout need edge-case tests. | Crash-loop, SIGTERM-ignoring child, spawn error, log flood. | Open |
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

### Phase 2 fixes awaiting local execution verification

| ID | Finding | Resolution |
|---|---|---|
| P2-FIX-001 | Child processes inherited arbitrary host environment variables. | Added host environment allowlist and explicit session/task environment layering; `test/phase2-child-env.test.mjs`. Commit `c1af5a12`. |
| P2-FIX-002 | Corrupt session index could be silently treated as empty and overwritten; writes were non-atomic. | Fail closed on corrupt index; write temp file, fsync, atomic rename; `test/phase2-sessions.test.mjs`. Commit `7525616c`. |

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
| FIX-011 | Unused vulnerable Nodemailer dependency. | Removed from package manifest and lockfile; npm verification still required. |

## Ledger maintenance

When an item changes, update its status and add the commit SHA, test name, and verification evidence. Do not close an item solely because code was edited.
