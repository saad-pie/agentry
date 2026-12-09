# Phase 2 Roadmap

**Branch:** `fix/promotion-trial-isolation`  
**Baseline commit:** `8a871c21ed68113a3b5c2c75cd653404550ea1e1`  
**Status:** Active implementation. Local Termux verification on Node 26.14.0: 84/84 tests pass; lint passes; npm audit reports 0 vulnerabilities; npm pack --dry-run passes. Cross-process lock exclusion and concurrent session tests each passed three additional consecutive runs. These results do not close remaining production security gates.

## Operating rules

1. Keep all Phase 2 work on `fix/promotion-trial-isolation`; do not modify `main`.
2. Every bug fix gets a focused regression test.
3. Separate confirmed defects from risks that still need reproduction.
4. Do not weaken isolation, authentication, or validation to make a test pass.
5. Run the full test, lint, package, and security checks after each coherent batch.
6. GitLab is the canonical write remote; GitLab push-mirrors to GitHub. Never force-push.
7. Record environment-specific failures separately from product failures.

## Phase 2.0 — Baseline and repository integrity

- [ ] Run npm ci and the complete validation on Node 22 (the CI image).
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

Implementation status: central RBAC enforcement, a read-only shared capability graph overlay, tenant-scoped runtime wiring, and post-promotion shared publication are implemented. Verification remains blocked because GitLab requires account identity verification before starting CI. Shared publication currently accepts only tenant-generated durable handlers that passed trial and syntax checks; obvious embedded-secret patterns and relative imports cause publication to be skipped. The embedding application must still wire a trusted `authenticateRequest(req)` resolver and registry-backed dependencies. `TenantRuntimeRegistry`, normalized per-request principals, MCP context propagation, nested invocation metadata, tenant-specific runtime directories, and tenant-scoped kernel sessions/process ownership now exist. The embedding application must still wire a trusted `authenticateRequest(req)` resolver and pass the registry-backed dependencies to `registerAgentryTools()`. The Firebase-to-DSH auth bridge does not yet issue Agentry principals or kernel tenant tokens; this is not end-to-end identity integration.

- [x] Define an authenticated principal contract: immutable tenant/user ID, roles, and request ID (`src/mcp/principal.mjs`).
- [x] Define an explicit RBAC matrix for owner/admin/member/service roles (`src/mcp/authorization.mjs`).
- [x] Enforce role checks at MCP tool and capability invocation boundaries; nested invocations preserve the authenticated principal.
  - `owner`/`admin`: all MCP tools and privileged build/adopt/promote/retire/trial capabilities.
  - `member`: reason/check/search/invoke/status/trace; no direct build or lifecycle mutation.
  - `service`: invoke tool only; internal Agentry lifecycle capabilities are denied except the explicit gap-reporting and read-only allowlist.
  - Unknown internal Agentry capabilities fail closed for authenticated non-admin principals; trusted in-process calls without a principal retain local orchestration behavior.
- [x] Enforce remote MCP authentication through a static bearer token or trusted `authenticateRequest(req)` resolver. Credential signature/issuer/audience/expiry/revocation validation remains the embedding resolver's responsibility.
- [ ] Derive tenant identity from verified credentials only; never trust a caller-supplied tenant field.
- [x] Propagate principal metadata through MCP tools and nested invokes; watcher notification invocation now retains the owning runtime tenant. Discovery/background-task propagation still needs an end-to-end audit.
- [x] Partition runtime graph, events, runs and tenant synthesis artifacts by tenant runtime directory; kernel sessions/process ownership are tenant-keyed. User-level separation within one tenant and adversarial coverage remain open.
- [x] Scope graph-backed capability lookup/status to the authenticated tenant when tools are registered with the tenant runtime registry.
- [ ] Enforce authorization again at invocation and filesystem boundaries (not only at the UI/API).
- [x] Define the shared capability catalogue and promotion/versioning contract (`src/runtime/shared_catalogue.mjs`). A successfully promoted, trial-passed, tenant-generated handler is copied to a content-addressed shared handler path and published as a shared graph node; all tenant graphs read the shared catalogue as a read-only overlay. Tenant-local nodes shadow shared IDs without mutating the global catalogue. Obvious embedded secrets and relative imports cause publication to be skipped. Tenant-private runs, events, inputs, credentials, and artifacts remain in tenant storage.
- [ ] Complete cross-tenant promotion, adoption, retirement, watcher delivery, and provenance-edge isolation review; shared publication is now global by design, but the full lifecycle audit remains open.
- [x] Add two-tenant shared-catalogue overlay tests, including local shadowing and protection against tenant retirement of shared-only nodes. [ ] Add concurrent lifecycle and identical-ID adversarial tests.
- [ ] Test token expiry, revocation, account switching, and malformed identity claims.

**Exit criteria:** adversarial cross-tenant tests prove no reads, writes, invocation, artifacts, events, or background side effects cross tenant boundaries.

## Phase 2.2 — MCP and auth-bridge perimeter (P0)

**Implementation added; local and adversarial verification still pending:** bounded request-body readers, 30-second request/header timeouts, active-request caps, and process-local per-client rate limits for MCP, auth provisioning, and the kernel.

- [x] Deployment contract: loopback remains the default; remote MCP binding requires an explicit bearer token.
- [x] If remotely exposed, require bearer authentication on every MCP HTTP route, including health/stream/session routes; remote bind without token fails closed (local verification pending).
- [x] Replace wildcard CORS with exact origin allowlists in MCP and auth bridge (local verification pending).
- [x] Remove the hard-coded DSH admin-token fallback; require injected secret configuration and fail closed (local verification pending).
- [ ] Review Firebase API-key handling and document that API keys are identifiers, not user authentication.
- [ ] Validate Firebase token issuer, audience, expiry, subject, and any required email/verification policy.
- [ ] Fix the Space deployment bridge: accept Firebase ID tokens only in bounded POST bodies, remove fixed/UID-derived passwords, and set a verified server-side HttpOnly session cookie or use a DSH-supported one-time exchange.
- [ ] Fix the separate Agentry library bridge: remove DSH API keys from URL responses and integrate only a verified DSH exchange contract.
- [ ] Remove the public DSH admin-token fallback and startup-token persistence to autosaved token.txt; rotate potentially exposed credentials and inspect storage repository history.
- [ ] Verify session expiry, revocation, Secure/HttpOnly/SameSite flags, CSRF behavior, log redaction, and replay/expiry behavior. See AUTH-HANDOFF-DESIGN.md.
- [x] Add per-client/process-local rate limits, request timeouts and bounded concurrency for MCP, auth bridge and kernel (tests/local verification pending).
- [x] Enforce bounded request bodies and return controlled 400/413 responses across auth bridge, MCP, and kernel; drain rejected request streams (tests pending).
- [ ] Add authentication, CORS, origin, replay, expiry, and abuse tests.

**Next active implementation section:** Phase 2.2 authentication-path reconciliation. The imported Space repo exposes a different active bridge than Agentry's library bridge: the Space bridge receives Firebase ID tokens in a GET query and writes a DSH session cookie with JavaScript; Agentry's separate bridge returns a DSH API key in a URL. The public entrypoint also contains a known admin-token fallback and autosaves a startup token. Fix and test each actual path; do not invent a DSH endpoint or assume the library bridge is currently routed.

## Phase 2.3 — Kernel execution containment (P0)

- [ ] Define a threat model for untrusted generated handlers and package install scripts.
- [ ] Move generated JavaScript handler execution out of the Agentry process into an OS/container-isolated worker with explicit filesystem and network policy; the current in-process invoker is not a security boundary.
- [x] Require bearer authentication on every kernel API route when configured; remote kernel binding fails closed without `AGENTRY_KERNEL_AUTH_TOKEN` (tests pending).
- [x] Remove implicit host-secret inheritance from child processes with an explicit environment allowlist and session-scoped caches (local verification pending).
- [ ] Define command and executable allowlists or a deliberate policy for arbitrary execution.
- [ ] Enforce CPU, memory, process-count, disk, output, and wall-clock quotas.
- [x] Shell and persistent-process timeout/stop/reap now signal the complete POSIX process group; Windows uses direct-child fallback (integration verification pending).
- [ ] Bound process logs and protect them from secret disclosure.
- [x] Bound persistent-process restart loops (default 5, maximum 50) with capped exponential backoff; stopping cancels a pending restart (tests pending).
- [ ] Harden path resolution against traversal, symlink races, and time-of-check/time-of-use gaps.
- [ ] Ensure session roots cannot be replaced or redirected by symlinks.
- [ ] Separate network policy from filesystem policy; define allowed egress.
- [ ] Test malicious path inputs, symlink escapes, environment leakage, process descendants, resource exhaustion, and concurrent sessions.
- [ ] Document platform limitations: a Node process sandbox is not equivalent to an OS/container security boundary.

## Phase 2.4 — Persistence, crash recovery, and concurrency (P0)

**Implementation added; crash-injection verification still pending:** graph read-modify-write and compaction are serialized with a cross-process lock; graph/event/run-log reads fail closed on malformed JSONL; event append/rotation and run-log append/truncation are locked; event rotation and graph compaction use atomic replacement.

- [ ] Make session-index writes atomic (temporary file, fsync as appropriate, rename) and preserve corrupt data for recovery.
- [ ] Do not silently convert a corrupt session index into an empty store and later overwrite it.
- [x] Serialize graph/event/run writes and maintenance with cross-process locks where implemented (crash-injection coverage remains open).
- [x] Graph compaction archives source data and uses atomic replacement; archive recovery and crash-injection verification remain open.
- [x] Detect and report malformed graph/event JSONL records instead of silently skipping evidence; graph reports file/line and compaction preserves corrupt source. Recovery tooling remains open (tests pending).
- [ ] Test partial final lines, malformed middle lines, disk-full errors, permission errors, and abrupt termination.
- [x] Event rotation is serialized and atomically replaces the live log; retention is bounded and documented.
- [ ] Ensure run recording failures are observable and do not hide invocation outcomes.
- [ ] Test stale lock ownership, PID reuse, process crashes, and concurrent writers.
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
