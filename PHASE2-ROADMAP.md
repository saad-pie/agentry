# Phase 2 Roadmap

**Active branch:** `fix/p0-firebase-kernel-auth`  
**Baseline commit:** `8a871c21ed68113a3b5c2c75cd653404550ea1e1`  
**Status:** P0 remains open. GitLab is the canonical write source and mirrors to GitHub; GitHub Actions is the only CI verification path. GitLab CI is intentionally unused. GitHub Actions run #17 (`48449768361`) verified commit `42b87790d9bc1c22be42f46e47462307b0dd9204` on Node 20 and Node 22: 149/149 tests, syntax checks, dependency audit (0 vulnerabilities), and package dry-run passed. The later roadmap-only commit `3dd7594687513dcd070c23f60f696ac8078722dd` still requires mirror and CI verification. No production sandbox or live Firebase deployment verification is claimed.

## Operating rules

1. Keep all Phase 2 work on `fix/p0-firebase-kernel-auth`; do not modify `main`.
2. Every bug fix gets a focused regression test.
3. Separate confirmed defects from risks that still need reproduction.
4. Do not weaken isolation, authentication, or validation to make a test pass.
5. Run the full test, lint, package, and security checks after each coherent batch.
6. GitLab is the canonical write remote; GitLab push-mirrors to GitHub. Never force-push.
7. Record environment-specific failures separately from product failures.

## Phase 2.0 — Baseline and repository integrity

- [x] Run npm ci and the complete validation on Node 22 (GitHub Actions run #4, commit `12463712`; later commits still need a fresh run).
- [x] Run npm test on Termux/Node 26.14.0: 84/84 passed (2026-12-07).
- [x] Run npm run lint: all discovered .mjs files passed node --check.
- [x] Run npm audit: 0 vulnerabilities.
- [x] Run npm pack --dry-run: passed; package contains 159 files.
- [ ] Verify the minimal lockfile is accepted by npm on Node 22 and matches package metadata.
- [x] Add root README and SECURITY.md; both appear in package contents.
- [ ] Semantically review tracked src.bak* trees before deciding whether to remove or preserve them.
- [x] Expand .gitignore for local runtime data, logs, temporary workspaces, credentials, and generated artifacts.
- [x] Inventory repository source, tests, adapters, handlers, kernel, runtime, MCP, utilities, and historical backups.
- [x] Establish a reproducible local verification baseline; retain user-supplied Termux output in the project progress record.

## Phase 2.1 — Tenant identity and data isolation (P0)

Implementation status: MCP RBAC is enforced at tool entry and nested capability invocation. Private MCP runtime state is partitioned by tenant and user; promoted capabilities are published to a read-only shared catalogue with publisher conflict checks. Watcher background work uses a restricted service principal and tenant ownership checks. Firebase RS256 verification is wired when the project ID and API key are configured; production project, key-rotation, revocation, and authorized-identity checks remain pending. Kernel sessions/processes are principal-scoped, but authenticated/remote kernel startup remains deliberately disabled until OS/container isolation exists. GitHub Actions run #17 passed 149/149 tests on Node 20 and 22 for commit `42b87790d9bc1c22be42f46e47462307b0dd9204`; later commits must be verified independently.

- [x] Define an authenticated principal contract: immutable tenant/user ID, roles, and request ID (`src/mcp/principal.mjs`).
- [x] Define an explicit RBAC matrix for owner/admin/member/service roles (`src/mcp/authorization.mjs`).
- [x] Enforce role checks at MCP tool and capability invocation boundaries; nested invocations preserve the authenticated principal.
  - `owner`/`admin`: all MCP tools and privileged build/adopt/promote/retire/trial capabilities.
  - `member`: reason/check/search/invoke/status/trace; no direct build or lifecycle mutation.
  - `service`: invoke tool only; internal Agentry lifecycle capabilities are denied except the explicit gap-reporting and read-only allowlist.
  - Unknown internal Agentry capabilities fail closed for authenticated non-admin principals; trusted in-process calls without a principal retain local orchestration behavior.
- [x] Enforce remote MCP authentication through a static bearer token or trusted `authenticateRequest(req)` resolver; optional Firebase configuration now provides signature/issuer/audience/expiry/subject and revocation verification.
- [x] Derive tenant identity from the trusted per-request resolver or a trusted fixed static principal; caller-supplied tenant/user tool arguments are ignored. Signature, issuer, audience, expiry and revocation checks remain the resolver's responsibility.
- [x] Propagate tenant/user principal metadata through MCP tools and nested invokes. Watchers run with a restricted service principal and record owner metadata; end-to-end background-task audit remains open.
- [x] Partition private MCP graph, events, runs and synthesis artifacts by tenant and user. Kernel session/workspace records and shell/persistent processes now carry tenant+user scope; all process read/write/status/log/stop/kill operations enforce that ownership. Process-liveness protection used by session reaping is also keyed by tenant+user+session, preventing same-named sessions belonging to other users from being kept alive or reaped together. The kernel server routes verified Firebase principals into that scope. Authenticated kernel startup remains blocked pending sandbox.
- [x] Scope graph-backed capability lookup/status to the authenticated tenant when tools are registered with the tenant runtime registry.
- [x] Enforce RBAC at the central capability invocation boundary, including nested calls. Kernel filesystem routes inherit the principal-specific session wrapper; remote kernel access remains disabled pending sandbox.
- [x] Define the shared capability catalogue and promotion/versioning contract (`src/runtime/shared_catalogue.mjs`). A successfully promoted, trial-passed, tenant-generated handler is copied to a content-addressed shared handler path and published as a shared graph node; all tenant graphs read the shared catalogue as a read-only overlay. Tenant-local nodes shadow shared IDs without mutating the global catalogue. Obvious embedded secrets and relative imports cause publication to be skipped. Tenant-private runs, events, inputs, credentials, and artifacts remain in tenant storage.
- [ ] Complete cross-tenant promotion, adoption, retirement, watcher delivery, and provenance-edge isolation review. Shared publication now rejects cross-publisher ID replacement and watchers are service-scoped, but the full lifecycle audit remains open.
- [x] Add two-tenant overlay, local-shadowing, shared-retirement, cross-publisher ID conflict, concurrent publisher, watcher-target, and caller-identity spoofing regression tests. [ ] Add full concurrent adoption/retirement/provenance lifecycle tests.
- [ ] Run the new Firebase verifier and MCP-principal integration tests in the full repository suite. Focused local harness checks cover valid signatures, tampering, wrong issuer/audience, expired/not-yet-valid tokens, disabled/revoked users, and signed tenant/role mapping; production-project key rotation and revocation behavior still require deployment verification.

**Exit criteria:** adversarial cross-tenant tests prove no reads, writes, invocation, artifacts, events, or background side effects cross tenant boundaries.

## Phase 2.2 — MCP and auth-bridge perimeter (P0)

**Implementation status:** MCP perimeter has a trusted per-request resolver and static bearer identities now require an explicitly configured fixed principal. The Agentry library auth-provision route is disabled fail-closed until a DSH one-time exchange exists. The separate Space bridge is outside this repository and remains unmodified. Bounded readers/timeouts/limits exist; later changes still need CI.

- [x] Deployment contract: loopback remains the default; remote MCP binding requires an explicit bearer token.
- [x] If remotely exposed, require bearer authentication on every MCP HTTP route, including health/stream/session routes; remote bind without token fails closed (local verification pending).
- [x] Replace wildcard CORS with exact origin allowlists in MCP and auth bridge (local verification pending).
- [x] Remove the active Agentry library bridge's DSH admin-token fallback by disabling unsafe provisioning. [ ] Remove the separate public Space entrypoint's fallback and token persistence; rotate any potentially exposed credential.
- [ ] Review Firebase API-key/project configuration and implement issuer, audience, expiry and subject verification in the actual Space bridge.
- [ ] Validate Firebase token issuer, audience, expiry, subject and email policy in the actual Space deployment bridge (external repository).
- [ ] Fix the Space deployment bridge in its actual source repository: bounded POST token body, no fixed/UID-derived passwords, and a verified server-side one-time exchange with HttpOnly session cookie.
- [x] Remove DSH API keys from the Agentry library bridge's URL response by disabling the unsafe `/api/auth/provision` route. [ ] Integrate the verified DSH exchange contract once implemented by the DSH server.
- [ ] Remove the public DSH admin-token fallback and startup-token persistence to autosaved token.txt; rotate potentially exposed credentials and inspect storage repository history.
- [ ] Verify session expiry, revocation, Secure/HttpOnly/SameSite flags, CSRF behavior, log redaction, and replay/expiry behavior. See AUTH-HANDOFF-DESIGN.md.
- [x] Add per-client/process-local rate limits, request timeouts and bounded concurrency for MCP, auth bridge and kernel (tests/local verification pending).
- [x] Enforce bounded request bodies and return controlled 400/413 responses across auth bridge, MCP, and kernel; drain rejected request streams (tests pending).
- [ ] Add authentication, CORS, origin, replay, expiry, and abuse tests.

**Next active implementation section:** Phase 2.2 authentication-path reconciliation. The imported Space repo exposes a different active bridge than Agentry's library bridge: the Space bridge receives Firebase ID tokens in a GET query and writes a DSH session cookie with JavaScript; Agentry's separate bridge returns a DSH API key in a URL. The public entrypoint also contains a known admin-token fallback and autosaves a startup token. Fix and test each actual path; do not invent a DSH endpoint or assume the library bridge is currently routed.

## Phase 2.3 — Kernel execution containment (P0)

- [x] Define a threat model for untrusted generated handlers, package install scripts, tenant boundaries, and kernel/filesystem risks (SECURITY-THREAT-MODEL.md).
- [ ] Move generated JavaScript handler execution out of the Agentry process into an OS/container-isolated worker with explicit filesystem and network policy; the current in-process invoker is not a security boundary.
- [x] Fail closed for generated, synthesized, DSH-verified synthesized, shared, and external dynamic handler-file execution at the central invoke boundary until that sandbox exists. Only package-owned built-in handler modules remain eligible for trusted in-process execution.
- [x] Disable automatic promotion ticks in user-scoped runtimes until sandboxed trials are available.
- [x] Keep kernel arbitrary execution in trusted loopback developer mode only. Any authenticated or remote kernel startup now fails closed until an OS/container sandbox provider is integrated.
- [x] Remove implicit host-secret inheritance from child processes with an explicit environment allowlist and session-scoped caches (local verification pending).
- [x] Define the current arbitrary-execution policy: trusted loopback developer mode only, with no public reverse proxy/tunnel. [ ] Replace this with a sandboxed execution policy for remote multi-user use.
- [ ] Enforce OS-level CPU, memory and disk quotas. Process counts, bounded output/logs and wall-clock limits exist in application code but do not replace OS quotas.
- [x] Shell and persistent-process timeout/stop/reap now signal the complete POSIX process group; Windows uses direct-child fallback (integration verification pending).
- [x] Bound process logs and shell output (per-process byte/line caps); redact configured secret environment values and common bearer/key/password formats before logs are returned. [ ] Expand adversarial encoding and output-splitting coverage.
- [x] Bound persistent-process restart loops (default 5, maximum 50) with capped exponential backoff; stopping cancels a pending restart (tests pending).
- [x] Reject symlinked parent components for kernel reads, lists and writes, with checks before/after directory creation and before replacement. [ ] Harden remaining parent-component TOCTOU races with OS-level directory-handle/openat protection or sandbox isolation.
- [x] Validate configured store/work/trash roots and per-session workspace roots with lstat/realpath checks before use; reject replaced roots, symlinked temporary directories, and invalid archive roots. Concurrent parent-component TOCTOU remains open and is tracked separately.
- [ ] Separate network policy from filesystem policy; define allowed egress.
- [ ] Run the new internal-symlink, Firebase revocation-metadata, generated-handler provenance, cross-user process-control and principal-scoped session-reaping tests in the full repository suite; add deterministic concurrent symlink-swap, resource-exhaustion and crash-injection coverage.
- [x] Document platform limitations: Node path checks and process-level controls are not equivalent to an OS/container security boundary (SECURITY-THREAT-MODEL.md).

## Phase 2.4 — Persistence, crash recovery, and concurrency (P0)

**Partial implementation; not a complete crash-recovery proof:** graph read-modify-write and compaction are serialized with a cross-process lock; graph/event/run-log reads fail closed on malformed JSONL; event appends and rotation and run-log append/truncation are locked; atomic replacement is used for selected persistence paths. Run #17 verified event-rotation retry and atomic-write failure boundaries, but graph compaction, promotion/adoption, handler replacement, disk-full, and abrupt-process-death fault injection remain open.

- [x] Make session-index writes atomic (temporary file, fsync and rename) and preserve corrupt data for recovery; an orphaned temp-file restart regression test was added.
- [x] Do not silently convert a corrupt session index into an empty store; corrupt data fails closed.
- [x] Serialize graph/event/run writes and maintenance with cross-process locks where implemented (crash-injection coverage remains open).
- [x] Graph compaction archives source data and uses atomic replacement; archive recovery and crash-injection verification remain open.
- [x] Detect and report malformed graph/event JSONL records instead of silently skipping evidence; graph reports file/line and compaction preserves corrupt source. Recovery tooling remains open (tests pending).
- [ ] Test partial final lines, malformed middle lines, disk-full errors, permission errors, and abrupt termination.
- [x] Event rotation is serialized and atomically replaces the live log; retention is bounded and documented.
- [x] Make run-recording failures observable through events without replacing the underlying invocation result.
- [x] Add stale ownerless-lock recovery and PID-reuse detection/tests; promotion lifecycle now uses the shared cross-process lock primitive. [ ] Complete broader crash/concurrent-writer testing across all stores.
- [ ] Add deterministic crash-injection tests for promotion, adoption, graph persistence, and handler replacement.

## Phase 2.5 — Model registry and routing (P1)

**Implementation added; provider integration and routing tests pending:** registry metadata now includes context window, output budget, tool support, structured-output support, modalities and freshness. Invalid/empty refresh payloads preserve the last valid snapshot; unknown metadata remains unknown rather than being treated as unsupported.

- [ ] Define the provider model metadata contract: context window, tool calling, structured output, modalities, rate limits, quota class, and freshness.
- [ ] Validate every configured model chain at boot and report why each model is eligible/ineligible.
- [ ] Avoid hard-coded universal context thresholds; calculate required context from system prompt, tools, task, and output budget.
- [ ] Distinguish unknown metadata from a confirmed unsupported feature.
- [ ] Add model/provider health checks, circuit breakers, backoff, and bounded fallback.
- [ ] Handle 401/403, 404, 408, 429, 5xx, malformed response, and truncated output distinctly.
- [ ] Test deterministic fallback order and ensure retries do not multiply cost without a budget.
- [ ] Track latency, token usage, cost, error rate, and quality by provider/model/tier.
- [ ] Test provider outages and registry refresh failures without erasing a previously valid snapshot.

## Phase 2.6 — Synthesis and adapter maturity (P1)

- [ ] Maintain a capability matrix for every adapter: search, reader, build, build-from-plan, install primitive, trial, and known limitations.
- [ ] Make unsupported adapter/build combinations fail early with actionable errors.
- [ ] Verify package identity, version pinning, integrity, lockfiles, and install-script policy.
- [ ] Test npm, PyPI, crates, Go modules, Maven, NuGet, MCP, GitHub, skills, and DSH plugin paths independently.
- [ ] Fix Rust and Go render/compile paths or mark them unsupported; never claim support based on rendering alone.
- [ ] Add Java and .NET installation primitives before claiming end-to-end support.
- [ ] Test Python dependency install and runtime parity.
- [ ] Verify external registry metadata and repository contents before synthesis.
- [ ] Add network timeouts, response-size limits, retry policy, and provenance for registry reads.
- [ ] Test stale, malicious, unavailable, empty, and malformed package metadata.

## Phase 2.7 — Trial quality and promotion safety (P1)

- [ ] Validate output schemas and required fields, not only process exit status.
- [ ] Expand magic-byte checks and test extension/content mismatches.
- [ ] Test empty, truncated, corrupt, oversized, and multiple output artifacts.
- [ ] Add semantic fixtures and property-based tests where possible.
- [ ] Verify trial input fixtures cannot overwrite unrelated files.
- [ ] Ensure trial execution receives the same security restrictions as production execution.
- [ ] Verify promotion uses immutable artifact hashes and records the exact tested version.
- [ ] Test rollback after every promotion stage and after process restart.
- [ ] Prevent stale trials from promoting over newer production versions.
- [ ] Measure false-positive and false-negative trial rates.

## Phase 2.8 — Graph, cache, watcher, and runtime scale (P1/P2)

- [ ] Benchmark graph replay and lookup at 1k, 10k, and 100k capabilities.
- [ ] Add indexes only where measurements show a bottleneck.
- [ ] Benchmark cache invalidation and multi-process consistency.
- [ ] Test event and run-log rotation while writers are active.
- [ ] Test watcher scheduling under large populations, retries, and provider rate limits.
- [ ] Add jitter and bounded concurrency to polling.
- [ ] Prevent one unhealthy watcher from starving unrelated work.
- [ ] Ensure shutdown drains or safely cancels in-flight work.
- [ ] Add backpressure and queue limits for notifications and background jobs.
- [ ] Measure cold start, warm invoke, graph replay, watcher tick, and synthesis latency.

## Phase 2.9 — Six-language support verification (P1)

- [ ] Define the exact supported contract for Node, Python, Go, Rust, Java, and .NET.
- [ ] Test syntax, compilation, dependency install, runtime execution, stdout contract, artifacts, timeout, and cleanup for each language.
- [ ] Separate "renderer exists" from "language is production-supported".
- [ ] Add one minimal end-to-end fixture per supported language.
- [ ] Test missing toolchains and report actionable diagnostics.
- [ ] Pin toolchain versions where reproducibility requires it.

## Phase 2.10 — MCP API and compatibility (P1)

- [ ] Reconcile the documented eight primitives with the actual registered tool list and current source comments.
- [ ] Add JSON-RPC conformance tests for initialize, tools/list, tools/call, notifications, batch handling, malformed requests, and unsupported methods.
- [ ] Test concurrent requests and avoid serializing independent calls unnecessarily.
- [ ] Validate every tool schema against its implementation.
- [ ] Ensure error codes and response shapes are stable and documented.
- [ ] Version tool contracts and test backward compatibility.
- [ ] Add request IDs, trace IDs, and cancellation/deadline propagation.
- [ ] Review SSE heartbeat/session lifecycle and resource cleanup.

## Phase 2.11 — Observability, benchmarks, and release (P1/P2)

- [ ] Standardize structured logs and redact credentials, tokens, input payloads, and sensitive paths.
- [ ] Correlate requests, invocations, runs, trials, promotions, and events.
- [ ] Add metrics for success rate, latency percentiles, resource use, provider failures, and quality.
- [ ] Make traces reconstructable after event rotation.
- [ ] Reproduce Phase 1 benchmark on a documented environment.
- [ ] Add weak-model vs weak-model-plus-Agentry benchmark with identical tasks and scoring.
- [ ] Compare strong model alone vs strong model plus Agentry without overstating intelligence claims.
- [ ] Measure cost, latency, correctness, retries, and repeat-task amortization.
- [ ] Add Node 22 CI, test, lint, package smoke test, and dependency audit.
- [ ] Document install, configuration, threat model, tenant model, model providers, adapter matrix, recovery, and limitations.

## Phase 2.12 — Repository hygiene (P2)

**Initial backup inventory completed:** the newer backup tree has 105 files, all with active-source path counterparts; 48 blobs are identical and 57 differ. The older tree has one obsolete nested package manifest not present in active source. No backup directories were deleted; semantic review of the differing files is still required. `.gitignore` now prevents new local snapshot directories from being added, and npm package inclusion is limited to active source paths.

- [ ] Compare tracked `src.bak.1794488550/` and `src.bak2.1794488935/` with active `src/` before removal.
- [ ] Remove obsolete backups only after preserving any unique implementation or useful history.
- [ ] Add a root README and verify `npm pack --dry-run`.
- [ ] Expand .gitignore for runtime outputs, local credentials, temporary files, and generated artifacts.
- [ ] Add formatting/style checks only after agreeing on conventions.
- [ ] Verify package contents exclude backups, test-only fixtures, local data, and secrets.
- [ ] Add release/versioning and changelog discipline.

## Release gates

A Phase 2 release is not complete until:
- tenant-isolation tests pass;
- generated handler execution is isolated at the OS/container boundary;
- MCP/auth perimeter tests pass;
- kernel containment tests pass on supported deployment targets;
- persistence/crash-recovery tests pass;
- all advertised language paths have end-to-end evidence or are explicitly marked unsupported;
- model routing and fallbacks are tested;
- full test/lint/package/security checks pass on Node 22;
- benchmark claims are reproducible and scoped;
- documentation matches actual behavior.


## Latest local verification record — 2026-12-07

Environment: Termux on Android, Node.js 26.14.0, npm 12.2.3. Results supplied from the user's local checkout after pulling commit 80538c65.

- Full test suite: **84 passed, 0 failed**.
- Full session test file: **9 passed, 0 failed**.
- Cross-process file-lock exclusion: **3 consecutive isolated runs passed**, plus the full-suite run.
- Concurrent session creation: **3 consecutive isolated runs passed**, plus the full-suite run.
- Lint/syntax check: **passed** (all discovered .mjs files).
- npm audit: **0 vulnerabilities**.
- npm pack --dry-run: **passed**, 159 files, package size 262.9 kB.

These are local results, not GitLab CI results. Node 22 verification remains open. No production multi-tenant security claim is implied.


## P0 gate batch update — 2026-12-10

The following work is on the active branch `fix/p0-firebase-kernel-auth`. Do not mark a gate complete until the exact current branch head has passed GitHub Actions.

- **Persistence crash recovery:** atomic file replacement fsyncs file contents and the containing directory; event appends fsync; event rotation uses content-addressed archive names so a retry after archive creation but before live-log replacement reuses the same archive. GitHub Actions run #17 verified the deterministic event-rotation crash/retry test and atomic-write failure-boundary tests on both supported CI runtimes. Coverage is not exhaustive: disk-full, abrupt process termination at every persistence boundary, graph compaction, promotion, adoption, and handler replacement still need dedicated fault-injection cases.
- **File-lock recovery:** GitHub Actions run #17 verified stale PID/reused PID recovery, crashed-reaper recovery, a live reaper claim that must not be stolen, two concurrent processes reclaiming one abandoned lock without overlapping critical sections, and a stale release callback that must not remove a replacement owner. This remains path-based locking; it is not race-free against a hostile process that can mutate the trusted lock parent directory.
- **Firebase deployment:** startup requires `AGENTRY_FIREBASE_PROJECT_ID` and `AGENTRY_FIREBASE_API_KEY` together when Firebase auth is configured. `npm run firebase:preflight` checks the pair without exposing the API key. GitHub Actions run #17 passed the Firebase configuration tests on both runtimes. `FIREBASE-DEPLOYMENT.md` documents the runtime contract and live verification steps. No Firebase Hosting/Functions config is added because this repository is an MCP service consuming Firebase Auth, not a Firebase-hosted application. Production-project verification remains pending until the actual deployment environment and authorized test identity are available.
- **Full regression:** GitHub Actions run #17 (`48449768361`) ran against exact mirrored GitLab head `42b87790d9bc1c22be42f46e47462307b0dd9204`. Both Node 20 and Node 22 passed all 149 tests, JavaScript syntax checks, dependency audit (0 vulnerabilities), and `npm pack --dry-run`. The earlier local-watcher fixture failure from run #16 was corrected in commit `d33c2af3e5927bf71e988664119fcc0aeef872f6`. GitLab CI remains intentionally unused. A green regression suite does not close the still-open OS sandbox, resource/network isolation, hostile filesystem TOCTOU, or production Firebase deployment gates.

The first four P0 gates (sandbox worker, resource/network policy, race-free filesystem containment, and cross-tenant lifecycle review) remain subject to their own verification. Approval to target a separate Linux Docker/Podman worker with a pinned image is architectural direction, not evidence that the worker is implemented or safe to enable.
