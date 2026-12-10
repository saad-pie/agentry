# Agentry P0 Security Threat Model

**Status:** Current implementation assessment, 2026-12-09. This document records controls and residual risks; it is not a certification that the system is production-safe.

## 1. Scope and security objectives

Agentry is a capability-graph runtime that can discover, synthesize, trial, promote, and invoke agent capabilities. Its P0 security objectives are:

- Authenticate remote callers and derive identity from verified credentials.
- Prevent one tenant or user from reading or controlling another principal's data and processes.
- Prevent untrusted generated or shared code from executing inside the Agentry server process.
- Keep filesystem operations inside a session workspace, including under symlink manipulation.
- Bound resource use and fail closed when a required security boundary is unavailable.

## 2. Assets and trust boundaries

| Asset | Security objective |
|---|---|
| Firebase identity, tenant IDs, roles | Accept only signed and verified identity claims |
| Tenant graph, events, runs, synthesis artifacts | Isolate by tenant and user |
| Session workspaces and environment | Isolate by tenant, user, and session |
| Shell and persistent processes | Restrict observation and control to the owning principal |
| Built-in handlers and runtime process | Treat as trusted computing base |
| Generated/shared handlers and install scripts | Treat as untrusted executable input |
| API keys, tokens, credentials, process output | Minimize exposure and redact common secret forms |
| Shared capability catalogue | Publish approved immutable artifacts without exposing tenant-private state |

Trust boundaries are: the public MCP HTTP boundary; the Firebase Identity Toolkit and Google signing-certificate services; the kernel HTTP boundary; tenant/user-scoped runtime and workspace storage; and the boundary between built-in code and dynamically loaded handlers.

## 3. Adversaries and abuse cases

1. **Unauthenticated network caller:** attempts to invoke MCP/kernel routes or exploit permissive host binding.
2. **Authenticated malicious tenant user:** supplies forged tenant/user fields, guesses another user's session or process identifiers, or attempts cross-tenant access.
3. **Malicious or compromised generated handler:** attempts to access server secrets, host files, other tenants' workspaces, network services, or the Agentry process.
4. **Malicious dependency/install script:** executes during package preparation and attempts to escape its session or access host resources.
5. **Concurrent filesystem attacker:** swaps path components or symlinks between validation and filesystem operations.
6. **Compromised identity/configuration administrator:** assigns elevated Firebase custom claims or changes trusted server configuration. This threat is outside the protection offered by token verification alone.

## 4. Current controls

- Firebase ID tokens are checked using RS256 signing certificates, exact issuer/audience, subject and time claims, and Identity Toolkit user lookup for disabled/revoked-user status. Malformed revocation metadata fails closed. Signed tenant/role claims form the principal; absent recognized roles default to member.
- MCP authorization is enforced at tool entry and central capability invocation. Caller-supplied tenant/user fields do not override the authenticated principal; nested invocations preserve principal context.
- Private runtime graph, event, run, and synthesis data are partitioned by tenant and user.
- Kernel sessions/workspaces and shell/persistent process records carry tenant and user ownership. Process read/write/status/log/stop/kill operations check both dimensions.
- Process-liveness protection for idle-session reaping is keyed by tenant, user, and session, avoiding same-named session collisions across users.
- Generated, synthesized, DSH-verified, shared, and external dynamic handler files are denied at the central invoke boundary until an OS/container worker exists. Package-owned built-in handler paths are resolved through realpath and must resolve to regular files inside the package handler directory; symlink redirects, missing paths, and non-regular targets fail closed.
- Authenticated or remote kernel startup fails closed until an OS/container sandbox is integrated. Unauthenticated kernel use is restricted to trusted loopback developer mode; that mode permits arbitrary command execution and must not be exposed through a public proxy or tunnel.
- Kernel filesystem operations reject symlinked path components and use no-follow/exclusive temporary-file techniques where supported. Configured store/work/trash roots and per-session roots are checked with lstat/realpath before use; session temp/archive roots are also validated. These path-based checks reduce static symlink redirection but are not race-free against concurrent parent-component swaps.
- Request readers, timeouts, process limits, and process-local rate limits bound several denial-of-service paths. Process output redaction is best-effort, not a secret boundary.

## 5. Required security invariants

- Never trust identity fields from request bodies, query parameters, or tool arguments.
- Never run tenant-generated/shared code in the Agentry server process.
- Never enable remote/authenticated kernel execution without OS-level isolation.
- Never treat environment allowlisting as a filesystem or network sandbox.
- Never claim race-free filesystem containment from path-based Node checks.
- Never promote a tenant artifact into the shared catalogue without the approval/trial and publication checks.
- On missing credentials, malformed identity responses, unknown roles, unavailable sandbox providers, or failed path validation, deny access rather than downgrade.

## 6. Residual P0 risks and release gates

| Risk | Current status | Required release gate |
|---|---|---|
| OS/container isolation for generated handlers and install scripts | Not integrated; generated handler invocation fails closed | Worker with explicit filesystem mounts, network egress policy, resource limits, and adversarial escape tests |
| Authenticated/remote kernel execution | Deliberately disabled | Enable only after the worker boundary and kernel routing are verified |
| Filesystem parent-component TOCTOU | Static symlink/root replacement checks are stronger; concurrent path swaps remain unsolved | Directory-handle/openat-style operations or equivalent OS isolation; concurrent symlink-swap tests |
| Full regression suite | Not run for current P0 branch | Successful full test and lint runs on supported Node versions |
| GitHub Actions regression verification | GitLab-to-GitHub mirroring is the write path; the current branch head has not yet appeared in GitHub, so there is no current-head CI evidence. GitLab CI is intentionally not used. | Verify the mirrored commit and require green GitHub Actions on the exact branch head; inspect test, lint, package, and audit results. |
| Production Firebase configuration and revocation behavior | Code path implemented; production configuration not verified | Validate project ID/API key, key rotation, revocation, and role provisioning in deployment |
| Deployment/auth handoff and site migration | Reserved for owner discussion | Resolve the separate DSH handoff and site migration work before production rollout |

## 7. Operational guidance

- Keep MCP and kernel bound to loopback unless their respective authentication and isolation gates are satisfied.
- Do not put the loopback developer kernel behind a public reverse proxy or tunnel.
- Keep Firebase API keys server-side; they are used for user lookup and are not identity proof.
- Treat owner, admin, and service Firebase custom claims as privileged authorization inputs; restrict who can assign them.
- Rotate any credentials that may have been exposed through logs, URLs, or deployment history.
- Re-run the full suite and adversarial tests after changes to authentication, handler loading, session ownership, filesystem operations, or process lifecycle code.

