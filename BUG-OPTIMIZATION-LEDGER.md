# Bug and Optimization Ledger

**Branch:** `fix/p0-firebase-kernel-auth`  
**Baseline:** `8a871c21ed68113a3b5c2c75cd653404550ea1e1`  
**Rule:** findings below are evidence-led. "Confirmed" means visible in the inspected code; "needs reproduction" means the risk is plausible but not yet proven by a failing test.

## Confirmed findings

| ID | Type | Severity | Area | Finding / evidence | Next action | Status |
|---|---|---:|---|---|---|---|
| BUG-001 | BUG | P1 | Packaging | `package.json` includes `README.md` in `files`, but root README was absent. | Added root README; `npm pack --dry-run` lists it. | Verified locally |
| BUG-002 | BUG | P0 | MCP identity/isolation | Original MCP tools used a fixed tenant and shared graph/event state. Added per-request principal resolution, `TenantRuntimeRegistry`, per-tenant and per-user graph/event/run directories, nested invoke tenant/user propagation, tenant-specific synthesis artifacts, and kernel tenant-token/session/process scoping. A Firebase RS256 ID-token verifier now checks signature, issuer, audience, subject, time claims and revocation, then maps signed tenant/role claims into MCP principals. Kernel routing is wired to the same verifier and principal-scoped session/process stores. | Run verifier and adversarial principal tests; complete kernel sandbox before enabling authenticated kernel startup; finish deployment-level identity checks. | Implementation committed; runtime/CI verification pending; kernel remains fail-closed pending sandbox |
| BUG-003 | BUG | P1 | Model registry | Registry now normalizes context window, output budget, tool support, structured-output support, modalities and metadata freshness; unknown values remain null. Malformed/empty refreshes preserve the last valid snapshot. | Integrate model-chain validation into boot/routing and verify provider-specific metadata mappings. | Partially implemented; local verification pending |
| BUG-004 | BUG | P1 | Session persistence | `SessionStore._load()` silently returned an empty map after read/parse failure; direct index writes could truncate state on interruption. | Fail-closed corrupt-index handling and fsync + atomic rename in `7525616c`; 3 tests pass (`test/phase2-sessions.test.mjs`). | Verified locally |
| BUG-005 | BUG | P1 | Session lifecycle | Expired sessions previously left work directories behind. Reaper now protects active process sessions, moves expired workspaces to a seven-day recovery area, then prunes old archives. | Verify retention, crash behavior and cleanup failures locally. | Implemented; local verification pending |
| BUG-006 | BUG | P1 | Process environment | Host environment inheritance affected process, shell, language, Git and installer child processes. | Added host allowlist, blocked injection variables, tenant/session HOME and temp paths, per-session dependency caches, and a Node-runner integration test. Verify all runners locally. | Implemented; local verification pending |
| BUG-007 | BUG | P1 | Event retention | Event rotation retains two archives by default, with older archives pruned; previous comments implied full history retention. | README/ledger now describe bounded retention; archive naming is unique, rotation is serialized and atomic. Add recovery tests for interrupted rotation. | Implemented; local verification pending |
| BUG-008 | BUG | P0 | MCP perimeter | MCP server previously accepted unauthenticated requests, allowed wildcard CORS, and permitted configurable remote binds. | Remote binds now require a static bearer or trusted per-request `authenticateRequest` callback; authenticated calls normalize a principal; wildcard CORS replaced with exact origin allowlist; bounded request bodies, active-request caps and per-IP rate limits added. Commits `3039f341`, `ff591427` and later tenant-auth work. | Partially implemented; deployment wiring and local verification pending |
| BUG-009 | BUG | P0 | Auth bridge secrets | The original Agentry bridge required an admin token and had a hard-coded fallback in older tracked backups. | Removed the active provisioning path entirely until the DSH-side one-time handoff is implemented; historical backup files still require cleanup and any potentially used credential must be rotated. | Active route disabled; backup cleanup and external secret rotation pending |
| BUG-010 | BUG | P1 | Auth bridge CORS | Auth bridge returned wildcard CORS headers. | Added exact `AUTH_BRIDGE_ALLOWED_ORIGINS` allowlist; unlisted browser origins are rejected and no wildcard is emitted. Commit `00cd8ac8`. | Implemented; local verification pending |
| BUG-011 | BUG | P2 | Documentation | The header comment in `src/mcp/tools.mjs` says “Seven primitives” while the registry includes eight tools (reason, check, search, build, build_from_plan, invoke, status, trace). | Correct the stale source comment and add a registry-count test. | Open |
| BUG-012 | BUG | P0 | Auth bridge credential exposure | The former flow exposed reusable DSH credentials and Firebase identity material through browser navigation. | Site validates Firebase and issues a 60-second HMAC assertion; DSH consumes it once and issues an HttpOnly session. Exact `allowed_services` claims pass through the signed assertion, DSH session cookie, and authenticated principal (Site `ee832d3b`, DSH `7e26bfc5`). | Latest Site CI passed on `ee832d3b` (run 48535108016); DSH runtime tests, private secret configuration, historical credential rotation/audit, preview verification, and release approval remain |
| BUG-018 | BUG | P0 | Space auth bridge | The old default-branch Space bridge accepted Firebase identity material through a GET-style handoff and did not use the Site-signed assertion contract. | Subsumed by BUG-012 on the DSH feature branch: POST-only assertion verification, persisted replay IDs, HttpOnly session cookie, and UID-scoped revocation. Keep the Space on its current known-good build until the DSH MR is reviewed and explicitly deployed. | Replaced in DSH feature branch; production Space not changed |
| BUG-019 | BUG | P0 | Space deployment secrets | Historical revisions contained a DSH admin-token fallback and startup token persistence risk. | Current DSH feature-branch entrypoint requires `DSH_ADMIN_TOKEN` from Space secrets, removes `token.txt`, and untracks it from autosave. Rotate the potentially exposed credential and audit repository history/storage visibility before release. | Current branch hardened; historical secret rotation and exposure audit still pending |
| BUG-013 | BUG | P0 | Kernel API perimeter | Kernel HTTP API had no request authentication and accepted configurable host binding; every session/filesystem/process/language route was exposed to any reachable client if bound remotely. | Remote binding now requires either a single-tenant `AGENTRY_KERNEL_AUTH_TOKEN` or `AGENTRY_KERNEL_TENANT_TOKENS` mapping; every route resolves a tenant and uses scoped sessions/process ownership, active-request caps and per-tenant/IP rate limits. Commit `ee22066e` plus tenant-scope commits; local verification pending. | Partially implemented; local verification pending |
| BUG-014 | BUG | P1 | HTTP request handling | Auth bridge accumulated the full request before enforcing its size cap; MCP/kernel destroyed sockets on oversized bodies instead of consistently draining and returning bounded errors. | Added shared bounded streaming reader, stable `BODY_TOO_LARGE` errors, request/header timeouts, active-request caps and per-client rate limits across auth bridge, MCP and kernel. Tests pending. | Implemented; local verification pending |
| BUG-015 | BUG | P0 | Generated handler execution | `in_process_js` still dynamically imports generated JavaScript into the Agentry process. The central invoke boundary now rejects generated, synthesized, shared and generated-path handlers for all callers, including trusted local calls, until a sandbox provider exists. | Move generated handlers out of the Agentry process into an OS/container-isolated worker with explicit mounts, egress policy and resource limits before multi-tenant release. | Unsandboxed execution blocked for all callers; actual isolated execution remains P0 blocker |
| BUG-016 | BUG | P1 | Synthesis paths | Capability IDs were used directly as handler/seed/reference filenames in some synthesis paths; trial, adoption and promotion trusted persisted paths. | Hash capability IDs for filenames; validate handler/seed roots and trial/adoption/promotion paths; add traversal and symlink tests. | Implemented; local verification pending |
| BUG-017 | BUG | P0 | Authorization/RBAC | Role-only checks allowed ordinary members and service principals to invoke arbitrary non-Agentry capability IDs; DSH's shared loopback MCP startup had no per-request principal, which could bypass per-user capability checks. | Agentry enforces exact signed `allowed_services` grants and admin-only lifecycle operations; Site adds recent-auth admin grant/revoke; DSH carries grants in the signed session principal and enables fail-closed MCP mode for calls and notifications without an authenticated principal. | Latest Agentry CI still needs to run on `ea8cb688`; Site CI passed on `ee832d3b`; DSH MCP calls remain unavailable until authenticated DSH session identity is propagated to each MCP request and exact service grants are enforced at the invocation boundary |
| RISK-012 | RISK | P1 | Documentation/compatibility | `AGENTS.md` adapter/build matrix and language claims need to be reconciled with current renderer, installer, and tests. | Generate a verified capability matrix. | Open |

## Risks requiring reproduction or deeper audit

| ID | Type | Severity | Area | Risk / evidence | Test required | Status |
|---|---|---:|---|---|---|---|
| RISK-001 | RISK | P0 | Multi-tenant | Original MCP calls used a fixed tenant and shared graph/event storage. TenantRuntimeRegistry, per-request principals, tenant-specific runtime directories, nested invocation propagation and kernel tenant-scoped sessions/processes are now implemented. | Wire real identity-provider verification and token issuance; finish adversarial two-tenant tests; resolve in-process execution and remaining filesystem risks. | Partially mitigated; P0 release gate open |
| RISK-002 | RISK | P0 | Kernel | Child processes previously inherited host environment by default. | Allowlist now covers process, shell, Node/Python/Go/Rust/Java/.NET, Git, DSH installer and syntax-check paths; session HOME/TMP and package caches are scoped. Node-runner integration test added. | Implemented; local verification pending |
| RISK-003 | RISK | P0 | Kernel | Process stop/timeout previously targeted only direct child processes. | Shell/persistent processes and language, Git and plugin-install commands now use process groups on POSIX with TERM/KILL escalation and bounded output. Descendant integration test added. Windows still only guarantees direct-child termination. | Implemented on POSIX; local verification pending |
| RISK-004 | RISK | P0 | Filesystem | Session-root ownership checks, final-component no-follow reads, atomic writes, symlink checks and handler/seed path containment were added. New component-by-component checks reject symlinks in parent paths before reads/lists, before and after directory creation, and immediately before replacement. Full parent-component TOCTOU resistance is not guaranteed by Node path APIs alone. | Add concurrent symlink-swap tests and OS-level directory-handle/openat protection or isolate filesystem access in a sandbox. | Static symlink traversal hardened; TOCTOU race remains P0 residual risk |
| RISK-005 | RISK | P1 | MCP | Wildcard CORS is not an auth bypass by itself, but browser exposure and remote bind configuration need an explicit deployment policy. | Remote bind policy, bearer enforcement, and exact origin allowlist implemented; local integration tests added. | Mitigated pending local verification |
| RISK-006 | RISK | P1 | Auth bridge | Firebase verification must be checked for issuer/audience/expiry and replay semantics; current helper delegates lookup to Identity Toolkit. | Invalid, expired, wrong-project, revoked token cases. | Open |
| RISK-007 | RISK | P1 | Graph | Graph replay skipped malformed JSONL lines; compaction also silently omitted malformed records. | Replay now fails closed with `GRAPH_CORRUPT` and file/line metadata; compaction refuses to rewrite corrupt input after preserving an archive. Two regression tests added. Commit `b331b902`; local verification pending. | Implemented; recovery tooling still open |
| RISK-008 | RISK | P1 | Graph | Graph reads, capability read-modify-write, append, retirement and compaction now use a cross-process lock; cache refresh checks file size/mtime. | Run multi-process append/update/compact/read stress tests and crash injection. | Implemented; local verification pending |
| RISK-009 | RISK | P1 | Events | Event rotation rewrites live log and prunes archives; concurrent writers may race. | Concurrent append/rotation and crash injection remain open. Separately, `EventLog.all()` and `recent()` now report malformed complete records instead of silently skipping them; two tests added in `aa097968`. | Partially mitigated; rotation race open |
| RISK-010 | RISK | P1 | Session store | Session index writes use temp-write/fsync/rename and fail closed on corruption; session workspaces receive a seven-day recovery window. Cross-process index mutation now uses the shared file lock. | Add crash injection, stale-lock/PID-reuse tests and concurrent create/update/reap coverage. | Cross-process create and lock exclusion verified repeatedly on Termux; crash recovery still open |
| RISK-011 | RISK | P1 | Process supervisor | Restart policy, process limits, log bounds, and stop timeout need edge-case tests. | Added bounded restart count (default 5, max 50), capped exponential delay, pending-restart cancellation on stop, and a restart-limit test. Process-tree handling also added. Commit `31674629`; full local verification pending. | Partially mitigated; limits/log flood still need tests |
| RISK-017 | RISK | P1 | MCP protocol | Batch requests are handled serially; SSE session lifecycle and notifications need conformance tests. | MCP conformance and concurrent client tests. | Open |
| RISK-013 | RISK | P1 | Model registry | Refresh now preserves the last valid map on HTTP, parse, malformed and empty responses; snapshot exposes age/staleness and missing metadata counts. | Test provider outage, stale-age thresholds, and model-chain fallback under real provider payloads. | Partially mitigated; local verification pending |
| RISK-014 | RISK | P1 | Synthesis | Build support differs across adapters and languages; renderer presence is not evidence of working compilation/install. | Per-adapter, per-language end-to-end matrix. | Open |
| RISK-015 | RISK | P1 | Trial gate | Magic-byte validation covers known extensions only; schema/semantic correctness is not generally established. | False-positive/negative trial corpus. | Open |
| RISK-016 | RISK | P2 | Backups | Path/blob inventory: newer backup has 105 files, all with active counterparts (48 identical blobs, 57 different); older backup has 104 files and one obsolete nested package manifest with Nodemailer. No files have been deleted. | Semantic-diff the 57 changed files for backup-only functions/behavior; preserve anything unique in active source or Git history before removing tracked snapshots. | Partially inventoried; semantic review pending |



## Optimization backlog

| ID | Type | Priority | Area | Opportunity | Measurement before change | Status |
|---|---|---:|---|---|---|---|
| OPT-001 | OPTIMIZATION | P2 | Graph | Index or incremental replay for large capability graphs. | Replay and lookup at 1k/10k/100k nodes. | Open |
| OPT-002 | OPTIMIZATION | P2 | Cache | Reduce unnecessary invalidation while preserving cross-process correctness. | Cache hit rate and stale-read tests. | Open |
| OPT-003 | OPTIMIZATION | P2 | Sessions | Session reuse and cleanup policy. | Added active-session protection and seven-day workspace archive/cleanup; measure create/prepare/invoke latency and disk usage. | Partially implemented; measure pending |
| OPT-004 | OPTIMIZATION | P2 | Synthesis | Dependency cache and deterministic lockfiles. | Node, Python, Go, Rust and .NET caches are scoped per session; benchmark cold/warm install and verify cache integrity. | Partially implemented; measure pending |
| OPT-005 | OPTIMIZATION | P2 | Providers | Circuit breakers and fallback latency improvements. | Error-rate and p95 latency by provider. | Open |
| OPT-006 | OPTIMIZATION | P2 | Watchers | Jitter, bounded concurrency, and backpressure. | Tick duration, queue depth, retry storms. | Open |
| OPT-007 | OPTIMIZATION | P2 | Logs | Structured, correlated, redacted logs. | Trace reconstruction and redaction tests. | Open |
| OPT-008 | OPTIMIZATION | P2 | Package | Package `files` allowlist includes only active `src/`, `bin/`, `seed/`, README and SECURITY docs; tracked backup directories and tests are excluded. `.gitignore` now covers local runtime data and generated output. | Re-run `npm pack --dry-run` after subsequent Phase 2 changes. | Verified locally 2026-12-07; 159 files |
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


| Commit | Change | Verification |
|---|---|---|
| `c8f6ec7d` + follow-ups `9763290e`, `90359279`, `8b7ba9a8` | Fix auth-bridge workspace-root initialization/imports, principal request-ID crypto import and control-character validation, and watcher notification tenant propagation. | `test/phase2-principal.test.mjs` added; local full suite pending. |


| Commit | Change | Verification |
|---|---|---|
| Pending | Repair graph compaction result counts, event rotation file read, and run-log truncation imports; add direct rotation/compaction regression coverage. | `test/phase2-graph-compaction.test.mjs`, `test/phase2-event-rotation.test.mjs`, `test/phase2-run-rotation.test.mjs`; local run pending. |


| Commit | Change | Verification |
|---|---|---|
| `d23b03d3` | Enforce the already-configured MCP per-IP limiter and clear each runtime's reliability rollup timer on stop/reboot. | `test/phase2-mcp-security.test.mjs` extended; runtime lifecycle test still needed. |


| Commit | Change | Verification |
|---|---|---|
| `dbfda7e4` | Preserve the tenant ID through `loadConfig` so tenant runtime background watchers, model registry state and synthesis artifact paths do not silently fall back to `local` or shared global paths. | `test/phase2-tenant-registry.test.mjs` extended; `test/phase2-tenant-synthesis.test.mjs` added; local run pending. |


| Pending | Fixed missing `existsSync` / `symlinkSync` imports exposed by Termux execution; tenant registry now consistently emits `INVALID_TENANT`; run-log retention now enforces both 5,000-record and 8 MiB bounds; synthesis-path test now checks hashed reference filenames. | Termux run exposed the original defects; rerun pending. |


## Verified on Termux — 2026-12-07

After pulling commit 80538c65 (atomic directory locks):

- Lock exclusion test: passed 3 consecutive isolated runs.
- Concurrent session creation test: passed 3 consecutive isolated runs.
- Full session test file: 9/9 passed.
- npm test: 84/84 passed, 0 failed.
- npm run lint: passed.
- npm audit: 0 vulnerabilities.
- npm pack --dry-run: passed; 159 files.

Environment: Termux/Android, Node.js 26.14.0, npm 12.2.3. These are local results supplied by the developer; they are not CI evidence. Node 22 verification and production security gates remain open.

## Current P0 release gate — 2026-12-10

This section supersedes the older “Next active workstream: DSH credential handoff” note above. The handoff implementation has since moved to the coordinated Site assertion → DSH session design.

- **BUG-012 — Authentication handoff:** Site validates Firebase identity and issues a 60-second, one-use HMAC assertion. DSH verifies the assertion, persists replay IDs, and issues a signed HttpOnly session. Exact service grants are included in the signed assertion and carried into the DSH session principal. Latest Site CI passed on `ee832d3b` (run `48535108016`). Still required: DSH test execution in a safe runtime, private secret configuration, rotation/audit of the historical DSH host token, and end-to-end preview verification.
- **BUG-015 — JavaScript isolation:** Generated JavaScript remains blocked before invocation unless it is loaded from the trusted built-in handler tree. This is a fail-closed mitigation, **not a sandbox**. A genuine OS/container isolation provider and adversarial verification remain outstanding. Do not re-enable generated execution.
- **BUG-017 — Service authorization:** Agentry enforces exact signed `allowed_services` grants and admin-only lifecycle operations. Site provides a recent-auth, admin-UID-bound grant/revoke endpoint. DSH carries grants in its signed session principal. The shared Agentry MCP startup previously supplied no per-request principal; the DSH branch now enables fail-closed MCP mode for calls and notifications without one. Latest Agentry CI is pending on `ea8cb688`; Site CI passed on `ee832d3b`. DSH RemoteAccess also remains deny-all. Next: securely propagate the authenticated DSH session principal into each MCP request and enforce exact service grants at the invocation boundary. Do not loosen either gate prematurely.

No P0 is closed solely because code was committed. Keep all three merge requests in draft until their stated verification gates pass. Do not merge or deploy the production Space without explicit approval.
