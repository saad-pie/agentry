# Security model and deployment status

## Current release status

**Agentry is not currently certified for untrusted multi-tenant deployment.** The following are release blockers, not optional hardening:

1. Generated JavaScript handlers are loaded by the in-process invoker. They are not confined by the child-process environment allowlist and can access the Agentry process's filesystem, network and privileges.
2. The auth bridge currently returns a DSH handoff URL containing the DSH user API key in a query parameter. Browser history, referrers, reverse-proxy logs and analytics can expose it.
3. The auth bridge is not yet connected to a production identity-to-MCP-principal resolver and kernel tenant-token issuer.
4. Node path checks and symlink defenses reduce risk but do not provide race-free OS-level filesystem isolation.
5. CPU, memory, disk, process and network-egress quotas are not yet enforced by an OS/container boundary.

Do not expose the multi-tenant MCP or kernel endpoints to untrusted users until these blockers are resolved and adversarial tests pass.

## Current defense-in-depth

- MCP and kernel default to loopback binding.
- Remote MCP requires a static bearer token or a trusted per-request principal resolver.
- Remote kernel binding requires a bearer token or per-tenant token map.
- MCP, auth bridge and kernel use bounded request readers, request timeouts, active-request caps and process-local rate limits (MCP now enforces its configured per-IP window).
- MCP CORS uses configured origins. CORS is not authentication.
- Tenant runtime data directories are keyed by a one-way tenant digest and created with restrictive permissions.
- Graphs, events, runs, synthesis artifacts, sessions and process ownership are scoped by tenant.
- Authenticated principal metadata is propagated through nested invocations and recorded in run metadata.
- Session, graph, event and run persistence use atomic writes or cross-process locks where implemented.
- Child processes receive an allowlisted host environment with session-scoped home and temporary directories.
- POSIX process groups are terminated on stop/timeout. Windows currently guarantees only direct-child termination.
- DSH plugin installation is disabled in tenant-scoped runtimes because its installer executes with host-level privileges.
- Synthesis handler and seed filenames are hashed from capability IDs; persisted paths are checked against configured artifact roots.

## Secrets and identity

- DSH_ADMIN_TOKEN must be injected by deployment configuration. There is no built-in fallback.
- FIREBASE_API_KEY identifies a Firebase project; it is not a user credential and must not be treated as authentication.
- Never place DSH API keys, bearer tokens, provider keys or session secrets in logs, URLs, referrers or analytics.
- A trusted principal must be derived from verified credentials, never from a caller-supplied tenant field.
- User identity and roles are audit metadata today; complete role-based authorization remains an open workstream. Tenant-level data isolation does not imply user-level isolation within a tenant.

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

The auth bridge currently returns a DSH user API key in a URL query parameter. This is a confirmed credential-exposure risk. The target design is documented in AUTH-HANDOFF-DESIGN.md; it requires DSH-side one-time code issuance and atomic redemption. Until both sides are implemented and tested, do not treat this auth bridge as production-ready for multi-user use.
