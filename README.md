# Agentry

Agentry is an append-only capability graph, synthesis factory, and execution kernel for AI-agent systems. It lets an external agent check for existing capabilities, discover candidates, build and trial new handlers, invoke capabilities, inspect status, and trace execution.

**Current project status:** Phase 1 substrate work is on `fix/promotion-trial-isolation`. Phase 2 is an active hardening and verification effort; multi-tenant isolation and execution security are not yet certified.

## Requirements

- Node.js 20 or newer
- npm compatible with the installed Node.js version

## Install

```bash
npm ci
```

## Verify

```bash
npm test
npm run lint
```

## Entry points

- Package entry: `src/index.mjs`
- CLI: `bin/agentry.mjs`
- MCP server and tool registration: `src/mcp/`
- Seed capabilities: `seed/`

## Architecture

- `src/graph.mjs` and `src/events.mjs`: append-oriented capability and event persistence.
- `src/invoke.mjs`: central capability invocation boundary.
- `src/handlers/`: capability handlers, synthesis, discovery, adoption, promotion, and watcher operations.
- `src/kernel/`: sessions, filesystem, shell/process operations, and language runners.
- `src/adapters/`: external package and capability discovery adapters.
- `src/runtime/`: runtime integration, installers, quality checks, and authentication bridge.
- `src/mcp/`: MCP server and tool contracts.

## MCP primitives

The current MCP tool registry should be treated as the source of truth for available tools. The human-facing `AGENTS.md` describes the intended agent workflow; its tool count and adapter/language matrix are being reconciled with implementation.

## Security configuration

The MCP and kernel APIs default to loopback. Remote binding is rejected unless a bearer token is configured:

- `AGENTRY_MCP_HOST` / `AGENTRY_MCP_PORT`: MCP bind address and port (default `127.0.0.1:7863`).
- `AGENTRY_MCP_AUTH_TOKEN`: required for a non-loopback MCP bind; protects every MCP HTTP route.
- `AGENTRY_MCP_ALLOWED_ORIGINS`: optional comma-separated exact browser origins; no wildcard is used.
- `AGENTRY_KERNEL_HOST` / `AGENTRY_KERNEL_PORT`: kernel bind address and port (default `127.0.0.1:7864`).
- Authenticated or remote kernel execution is currently disabled until an OS/container sandbox provider is integrated. The kernel remains available in trusted loopback developer mode without a bearer token. This mode permits arbitrary command execution and must never be exposed through a public reverse proxy or tunnel.
- `AGENTRY_KERNEL_AUTH_TOKEN`, `AGENTRY_KERNEL_TENANT_ID`, and `AGENTRY_KERNEL_TENANT_TOKENS` are reserved for the future sandboxed remote mode; configuring a bearer token currently fails closed.
- `AGENTRY_KERNEL_ROOT`: kernel session/workspace storage root.
- `AUTH_BRIDGE_ALLOWED_ORIGINS`: optional comma-separated exact browser origins; no wildcard is used.
- The Agentry auth-bridge provisioning endpoint is intentionally disabled until the DSH server supports one-time opaque-code redemption and server-set session cookies. No DSH API key is returned in a browser URL.

For MCP multi-tenant use, embed the server with a trusted `authenticateRequest(req)` callback that verifies the caller's credential and returns `{ tenant_id, user_id, roles }`. Register tools with a `TenantRuntimeRegistry`; authenticated tool calls without a tenant registry are rejected rather than sent to a shared graph. The registry partitions private MCP runtime data beneath `<AGENTRY_DIR>/tenants/<tenant-hash>/users/<user-hash>/`. Approved promoted capabilities are published separately to the shared catalogue at `<AGENTRY_DIR>/shared-capabilities/`. The callback must validate signature, issuer, audience, expiry and revocation using the actual identity provider; do not derive tenant identity from a caller-controlled header or tool argument.

Generate long random bearer credentials and inject them through the deployment's secret manager/environment. Never commit them. The kernel tenant-token map is an administrator-managed credential map; rotation/revocation requires updating that map and restarting the service.

**Important security limitations:**
- Tenant-scoped runtime, MCP principal, synthesis artifact, kernel session and process boundaries are implemented but still require local and adversarial integration verification.
- The auth bridge is not yet wired to a production MCP principal resolver or kernel token issuer.
- Generated JavaScript handlers still execute through the in-process JS invoker in trusted local mode; that is **not** an OS security boundary. Authenticated MCP calls to tenant-generated/shared handlers now fail closed until a sandbox is integrated, but local trusted execution remains unsandboxed.
- Child-process environment filtering, process-tree timeouts and path checks are defense-in-depth, not a substitute for OS/container isolation.
- The auth bridge currently returns a DSH handoff URL containing the DSH API key in its query string. This remains a P0 credential-exposure risk until replaced with a short-lived, secure exchange.

Do not treat this build as multi-tenant certified or expose it to untrusted users until the P0 release gates—including isolated handler execution and secure credential handoff—pass.

## Development

Work on feature branches. Do not push directly to `main`. GitLab is the canonical write remote for the current workflow; its configured push mirror publishes changes to GitHub.

See:
- `AGENTS.md` for the agent-facing workflow.
- `PHASE1-BENCHMARK.md` for Phase 1 measurements and limitations.
- `PHASE2-ROADMAP.md` for the Phase 2 execution plan.
- `BUG-OPTIMIZATION-LEDGER.md` for evidence-backed findings and outstanding work.

## License

MIT


## HTTP service limits

The MCP server, auth bridge and kernel apply bounded request-body readers, 30-second request/header timeouts, active-request caps, and in-memory per-client rate limits:
- MCP: 600 requests/minute per remote IP; maximum 64 active requests.
- Auth provisioning: 30 requests/minute per remote IP; maximum 16 active requests.
- Kernel: 1,200 requests/minute per tenant/IP; maximum 64 active requests.

These are deployment guardrails, not a replacement for upstream gateway protections or distributed rate limiting. Rate-limit state is process-local and resets on restart.


See [SECURITY.md](SECURITY.md) for the current threat model, known blockers and deployment restrictions.
