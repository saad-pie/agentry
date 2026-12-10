# Security model and deployment status

## Current release status

**Agentry is not currently certified for untrusted multi-tenant deployment.** The following are release blockers, not optional hardening:

1. Generated JavaScript handlers are now denied at the central invoke boundary for every caller until an OS/container worker exists. Built-in trusted handlers still run in-process; arbitrary kernel execution remains available only in trusted loopback developer mode.
2. Authentication handoff remains a release blocker. The Agentry library bridge's unsafe provisioning route is now disabled and returns a generic 503 until a DSH one-time handoff contract exists. The separate Space deployment bridge still has an unsafe GET-token / JavaScript-cookie flow and lives outside this repository; it has not been remediated here.
3. MCP now has a Firebase ID-token verifier and `startMcpServer` wires it when Firebase project/API-key configuration is supplied. The kernel request path also maps verified Firebase principals into user-scoped sessions/processes, but authenticated kernel startup remains blocked until sandbox integration. Production Firebase configuration, full-suite verification and deployment rollout are still pending.
4. Kernel filesystem operations now reject symlinked path components during reads, lists and writes, but Node path-based checks do not provide race-free OS-level filesystem isolation.
5. CPU, memory, disk, process and network-egress quotas are not yet enforced by an OS/container boundary.

Do not expose the multi-tenant MCP or kernel endpoints to untrusted users until these blockers are resolved and adversarial tests pass.

## Current defense-in-depth

- MCP and kernel default to loopback binding.
- Remote MCP requires a static bearer token or a trusted per-request principal resolver.
- Kernel execution remains available only in trusted loopback developer mode without a bearer token. That mode permits arbitrary command execution and must not be exposed through a public reverse proxy or tunnel. Authenticated or remote kernel startup fails closed until an OS/container sandbox provider is integrated.
- MCP, auth bridge and kernel use bounded request readers, request timeouts, active-request caps and process-local rate limits (MCP now enforces its configured per-IP window).
- MCP CORS uses configured origins. CORS is not authentication.
- Tenant and user runtime directories are keyed by one-way digests and created with restrictive permissions.
- MCP graphs, events, runs and synthesis artifacts are scoped by authenticated tenant and user; the approved shared capability catalogue is a separate read-only overlay.
- Authenticated principal metadata is propagated through nested invocations and recorded in run metadata.
- RBAC is enforced at MCP tool entry and nested capability invocation; watcher background work runs with a service principal and is restricted to discovery and notification capabilities.
- Session, graph, event and run persistence use atomic writes or cross-process locks where implemented.
- Child processes receive an allowlisted host environment with session-scoped home and temporary directories. This is environment hygiene, not a filesystem or network sandbox.
- POSIX process groups are terminated on stop/timeout. Windows currently guarantees only direct-child termination.
- DSH plugin installation is disabled in tenant-scoped runtimes because its installer executes with host-level privileges.
- Synthesis handler and seed filenames are hashed from capability IDs; persisted paths are checked against configured artifact roots.

## Secrets and identity

- The Agentry library auth bridge no longer provisions users; its provisioning route fails closed until the DSH-side one-time exchange is implemented.
- The separate public Space deployment entrypoint has a known admin-token fallback and token-persistence behavior documented in `AUTH-HANDOFF-DESIGN.md`; the actual deployment override and any previously exposed credentials still require verification and rotation.
- Never place DSH API keys, bearer tokens, provider keys or session secrets in logs, URLs, referrers or analytics.
- A trusted principal must be derived from verified credentials, never from a caller-supplied tenant field.
- Firebase ID tokens are verified using Google's RS256 signing certificates, exact project issuer/audience, subject and time claims, plus Identity Toolkit user lookup for disabled/revoked-user checks. Signed tenant/role claims become the immutable MCP principal; absent roles default to member.
- Kernel sessions/workspaces and shell/persistent processes have tenant+user ownership scopes. Every process operation checks both dimensions, and idle-session protection uses the full principal/session key. The kernel server uses the Firebase principal to select that scope, but its startup gate prevents authenticated execution until a sandbox provider is integrated.
- User identity and roles are enforced by the MCP RBAC policy and user-scoped runtime selection. The new tests still require a fresh full-suite CI run and adversarial deployment verification.

## Firebase identity configuration

For MCP, set `AGENTRY_FIREBASE_PROJECT_ID` and `AGENTRY_FIREBASE_API_KEY` in the server environment. When a project ID is present, `startMcpServer` uses the Firebase verifier instead of static bearer authentication. Do not configure a static `AGENTRY_MCP_AUTH_TOKEN` at the same time as a per-request resolver. The API key is used server-side for Identity Toolkit user lookup; it is not a substitute for signature verification.

The verifier derives `user_id` from the signed Firebase `sub`, uses a signed app `tenant_id` claim or Firebase Authentication tenant claim when present, and otherwise isolates users under a project-scoped tenant. Only the signed `owner`, `admin`, `member`, and `service` role values are accepted; no recognized role defaults to `member`. Non-admin principals must also carry an exact signed `allowed_services` claim listing the Agentry capability IDs they may invoke; absent grants deny access. The Site feature branch now includes an admin-only audited service-grant endpoint protected by the same existing `AGENTRY_ADMIN_UID` mapped to the DSH owner principal. Its use requires a Vercel Firebase service-account secret with narrowly scoped Identity Toolkit user-read/update permissions. DSH RemoteAccess method bindings for ordinary users remain deny-all pending end-to-end integration. Kernel Firebase routing uses the same environment variables but startup deliberately fails closed until an OS/container sandbox provider is integrated.

## Data integrity and recovery

- Corrupt session indexes fail closed and are preserved for recovery.
- Graph, event and run JSONL readers report malformed records rather than silently skipping them.
- Graph/event/run append and compaction/rotation paths use cross-process locking where implemented.
- Session workspaces removed by the reaper are retained for seven days before cleanup.
- Historical source backups remain tracked until their contents have been compared and any unique implementation preserved.

## Release requirements

A secure release requires:
- OS/container-isolated generated handler execution with explicit filesystem mounts, network egress policy and resource limits;
- a short-lived, one-time DSH credential exchange instead of query-string tokens;
- production Firebase project/API-key configuration, verified revocation behavior, and authenticated kernel enablement only after sandbox readiness;
- adversarial two-tenant tests for reads, writes, invocation, artifacts, events, watchers and background work;
- filesystem race and crash-recovery tests on supported deployment platforms;
- full Node 22 CI, test, lint, package and dependency-audit evidence;
- documentation that matches the actual supported adapter and language matrix.


## Authentication handoff release blocker

The Space deployment bridge currently accepts Firebase ID tokens in a GET query parameter, provisions/logs in with fixed or UID-derived passwords, and sets the DSH session cookie through JavaScript. Separately, Agentry's library bridge returns a DSH API key in a URL query parameter; the inspected Space Nginx configuration does not route to that Agentry endpoint. The public Space entrypoint also contains a known DSH admin-token fallback and persists a startup token into an autosaved token.txt file. See AUTH-HANDOFF-DESIGN.md. Rotate potentially exposed credentials, inspect the storage repository and history, and do not treat authentication as production-ready until both flows and deployment secrets are corrected and tested.


## Threat model

See [SECURITY-THREAT-MODEL.md](./SECURITY-THREAT-MODEL.md) for the current assets, trust boundaries, adversaries, controls, residual P0 risks, and release gates.

## Kernel output redaction

Shell and persistent-process output is bounded and now redacts values from environment variables whose names indicate tokens, API keys, secrets, passwords, credentials, authorization, or private keys. Common bearer-token and key/password assignment formats are also redacted. This is best-effort output hygiene: encoded, transformed, or otherwise undisclosed secrets may not be detected, and it does not replace an OS/container sandbox.
