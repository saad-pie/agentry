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

## Security status

Do not expose the MCP or auth-bridge services to an untrusted network until the Phase 2 perimeter, authentication, tenant-isolation, and kernel-containment work is complete. The current code has deployment-sensitive host binding and CORS behavior, and the project has not yet established a production-grade untrusted-code sandbox.

## Development

Work on feature branches. Do not push directly to `main`. GitLab is the canonical write remote for the current workflow; its configured push mirror publishes changes to GitHub.

See:
- `AGENTS.md` for the agent-facing workflow.
- `PHASE1-BENCHMARK.md` for Phase 1 measurements and limitations.
- `PHASE2-ROADMAP.md` for the Phase 2 execution plan.
- `BUG-OPTIMIZATION-LEDGER.md` for evidence-backed findings and outstanding work.

## License

MIT
