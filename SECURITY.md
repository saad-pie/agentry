# Security model and deployment status

## Current release status

**Agentry is not currently certified for untrusted multi-tenant deployment.** The following are release blockers, not optional hardening:

1. Generated JavaScript handlers still run in-process in trusted loopback developer mode and are not confined by the child-process environment allowlist. Authenticated MCP invocations of tenant-generated/shared handlers now fail closed with a sandbox-required denial, but the OS/container worker is not implemented.
2. Authentication handoff remains a release blocker. The Agentry library bridge's unsafe provisioning route is now disabled and returns a generic 503 until a DSH one-time handoff contract exists. The separate Space deployment bridge still has an unsafe GET-token / JavaScript-cookie flow and lives outside this repository; it has not been remediated here.
3. The auth bridge is not yet connected to a production identity-to-MCP-principal resolver and kernel tenant-token issuer.
4. Node path checks and symlink defenses reduce risk but do not provide race-free OS-level filesystem isolation.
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
- User identity and roles are enforced by the MCP RBAC policy and user-scoped runtime selection. The new isolation tests still require a fresh CI run and adversarial deployment verification.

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
- production identity verification, revocation and tenant-token issuance;
- adversarial two-tenant tests for reads, writes, invocation, artifacts, events, watchers and background work;
- filesystem race and crash-recovery tests on supported deployment platforms;
- full Node 22 CI, test, lint, package and dependency-audit evidence;
- documentation that matches the actual supported adapter and language matrix.


## Authentication handoff release blocker

The Space deployment bridge currently accepts Firebase ID tokens in a GET query parameter, provisions/logs in with fixed or UID-derived passwords, and sets the DSH session cookie through JavaScript. Separately, Agentry's library bridge returns a DSH API key in a URL query parameter; the inspected Space Nginx configuration does not route to that Agentry endpoint. The public Space entrypoint also contains a known DSH admin-token fallback and persists a startup token into an autosaved token.txt file. See AUTH-HANDOFF-DESIGN.md. Rotate potentially exposed credentials, inspect the storage repository and history, and do not treat authentication as production-ready until both flows and deployment secrets are corrected and tested.


## Kernel output redaction

Shell and persistent-process output is bounded and now redacts values from environment variables whose names indicate tokens, API keys, secrets, passwords, credentials, authorization, or private keys. Common bearer-token and key/password assignment formats are also redacted. This is best-effort output hygiene: encoded, transformed, or otherwise undisclosed secrets may not be detected, and it does not replace an OS/container sandbox.
