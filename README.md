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
- `AGENTRY_KERNEL_AUTH_TOKEN`: required for a non-loopback kernel bind; protects every kernel HTTP route.
- `AGENTRY_KERNEL_ROOT`: kernel session/workspace storage root.
- `DSH_ADMIN_TOKEN`: required to start the auth bridge; there is no built-in fallback.
- `AUTH_BRIDGE_ALLOWED_ORIGINS`: optional comma-separated exact browser origins; no wildcard is used.

Generate long random bearer credentials and inject them through the deployment's secret manager/environment. Never commit them.

**Important:** These bearer tokens currently provide a service-level perimeter, not per-user tenant identity. Tenant partitioning of Agentry graphs, events, runs, sessions, artifacts, and kernel workspaces is still unfinished. Do not treat this build as multi-tenant safe or expose it to untrusted users. A Node subprocess boundary is also not a replacement for an OS/container sandbox.

## Development

Work on feature branches. Do not push directly to `main`. GitLab is the canonical write remote for the current workflow; its configured push mirror publishes changes to GitHub.

See:
- `AGENTS.md` for the agent-facing workflow.
- `PHASE1-BENCHMARK.md` for Phase 1 measurements and limitations.
- `PHASE2-ROADMAP.md` for the Phase 2 execution plan.
- `BUG-OPTIMIZATION-LEDGER.md` for evidence-backed findings and outstanding work.

## License

MIT
