# Agentry — Architecture Blueprint

**Status:** Approved direction; implementation is incremental | **Version:** 1.0 | **Baseline:** 2026-12-22

## 1. Foundational decisions

| Area | Decision | Consequence |
|---|---|---|
| Runtime | Hybrid | Persistent Agentry-managed cloud environments plus permissioned external environments; dedicated OS research later. |
| Memory | Hybrid | Agentry-owned durable memory plus optional connected knowledge interfaces and providers. |
| RSI | Bounded | Observe and experiment within limits; promotion depends on risk, evidence, and authorization. |
| Google / NotebookLM | Optional | Explicit user authorization; never the canonical memory store. |
| Experience | Dual | User-friendly and developer-friendly interfaces over shared contracts. |

These are architectural decisions, not claims that every subsystem exists today.

## 2. System map
- **Runtime & Environment Manager:** workspaces, processes, files, browsers, terminals, scheduling, persistence, limits, and recovery.
- **PPECC:** specification-driven agent and system ecosystem compiler/factory.
- **Universal Intelligence:** model registry, capability profiles, evaluation, election/consultation, task routing, fallbacks, and cost/latency/quality trade-offs.
- **Memory & Knowledge:** durable records, object storage, search, vector retrieval, graph relationships, event history, and learning records.
- **Universal Control:** Browser Use (BUA), Computer Use (CUA), and Mobile Use (MUA), through authorised adapters.
- **Evolution / RSI:** gap detection, proposals, isolated trials, comparisons, promotion policy, audit, and rollback.
- **Media & Interaction:** voice, transcription, translation, audio, video, presentations, and other output modalities.
- **Experience Layer:** user/developer interfaces, APIs, SDKs, approvals, observability, and administration.

These are logical responsibilities. Avoid premature microservice boundaries.

## 3. Hybrid runtime
### Managed environments
Start with persistent, isolated Linux cloud workspaces—not a custom kernel. Support workspace lifecycle, durable project files, controlled command/browser/terminal execution, tenant isolation, network and resource policy, timeouts, audit events, and recovery.

Separate the control plane (provisioning, policy, credentials) from the execution plane (workloads). Scope credentials to tenant and task.

### External environments
Connect user browsers, desktops, mobile devices, and third-party apps through BUA/CUA/MUA adapters. Require clear authorisation, scoped permissions, visible activity, and revocation. Agentry does not implicitly own the user's device.

### Future Agentry OS
A dedicated environment may eventually unify scheduling, memory, agents, tools, and execution. It is research—not a dependency for the first product proof.

## 4. Hybrid memory
Agentry owns the canonical memory layer; providers are optional projections, interfaces, or connected sources.

| Layer | Responsibility |
|---|---|
| Database | Users, tenants, projects, sessions, metadata, permissions, configuration. |
| Object storage | Files, artifacts, recordings, large outputs, immutable snapshots. |
| Search index | Full-text and filtered retrieval. |
| Vector index | Semantic retrieval over permitted content. |
| Knowledge graph | Entities, relationships, provenance, cross-session connections. |
| Event ledger | History of actions, decisions, approvals, evaluations, and changes. |
| Learning store | Benchmarks, outcomes, model/tool performance, improvement evidence. |

Memory must be tenant-scoped, permission-aware, exportable, and governed by documented retention/deletion rules. Preserve provenance.

### Optional knowledge integrations
Obsidian may be a user-controlled knowledge workspace. Google Drive and other providers may be connected as sources. NotebookLM may be an optional research/presentation interface when supported APIs or approved integrations allow the operation.

**OAuth does not automatically grant every NotebookLM capability.** Build the connector and permission framework first; expose only verified operations. Agentry memory must remain useful when no external account is connected or when a provider is disconnected.

## 5. Universal Intelligence
Treat models as resources with task-specific profiles: reasoning/coding quality, tool-use reliability, modality, latency, throughput, cost, context, availability, and failure modes. Maintain Agentry's own evaluation evidence. Route to the least costly/fastest combination that meets quality and reliability requirements. Use deterministic tools for predictable steps and models for reasoning.

## 6. PPECC integration
PPECC consumes a system specification and produces a versioned ecosystem: agent definitions, skills, commands, hooks, workflows, integrations, memory and permission policies, tests, and documentation. It validates, resolves dependencies, generates, trials in isolation, evaluates, packages, and adopts under policy. See [PPECC-ARCHITECTURE.md](PPECC-ARCHITECTURE.md).

## 6.1 Capability quality and outcome recovery

A successful handler invocation is not equivalent to a successful user outcome. Capability quality is evaluated against explicit, task-relevant output contracts in addition to syntax, execution, and artifact-format checks.

- A capability seed may carry `accept_spec.output_contract` with required/forbidden fields, field types, equality checks, and content checks.
- Trial executes the handler's acceptance probe and validates the resulting output against that contract.
- A requesting session may report an observed result and unmet requirements through the MCP `recover` tool.
- Prefer local deterministic repair for one-off deficiencies. Request a reusable capability upgrade when the missing behaviour should persist.
- Contract-aware promotion may evolve the declared `produces` schema only when the requesting session supplies an explicit output contract.
- Re-execute the original task only when the caller explicitly marks it safe to retry. External or non-idempotent side effects must not be replayed automatically.
- A failed upgrade trial preserves the prior working capability and its contract.

The current URL validator checks URL syntax and HTTP(S) protocol only. It does not prove remote reachability; acceptance criteria requiring a live downloadable artifact need an integration probe.

## 7. Bounded RSI
**Observe → Propose → Build → Trial → Evaluate → Approve/Promote → Monitor → Roll back.**

- Observation and gap reporting may be automatic.
- Low-risk experiments may run in isolated, quota-limited sandboxes.
- Automatic promotion is limited to explicitly allowlisted, low-risk, reversible changes that pass tests and policy checks.
- Identity, authentication, tenant isolation, authorisation, secrets, production data, external spending, and execution-boundary changes require explicit approval.
- Record every proposal, trial, decision, and promotion. No unbounded self-modification or privilege escalation.

## 8. Security and tenancy invariants
1. Every user-owned object and operation carries an authorization context.
2. Enforce authorization server-side; UI visibility is not a security boundary.
3. Isolate workspaces and credentials by tenant and task.
4. Never expose secrets in logs, prompts, traces, or errors; redact safely.
5. Use least-privilege, revocable integration scopes.
6. Require appropriate approval for destructive or externally consequential actions.
7. Preserve distinct error categories and safe diagnostic context.
8. Audit actor, action, target, time, outcome, and relevant version.
9. Test denied access and cross-tenant attempts, not only success paths.

## 9. Shared contracts
Converge on versioned contracts for User/Tenant/Project; Task/Session/Run; SystemSpec/AgentSpec; Capability/Tool/Skill/Plugin; Environment/Workspace/Execution; MemoryRecord/Artifact/KnowledgeEntity; Evaluation/ImprovementProposal/Promotion; and Approval/AuditEvent.

Contracts define identity, ownership, permissions, lifecycle, versioning, idempotency, error semantics, and provenance.

## 10. First vertical slice
1. Accept a natural-language outcome.
2. Search the internal capability ecosystem.
3. Produce and validate a SystemSpec.
4. PPECC constructs a small agent team and workflow.
5. Provision a managed Linux workspace.
6. Execute a bounded research task using selected models/tools.
7. Evaluate quality, completion, cost, and reliability.
8. Register the versioned system and evidence.
9. Store task history and artifacts in Agentry memory.
10. Present the result simply to users and inspectably to developers.

## 11. Current-state discipline
This is the target architecture. Existing Agentry and DSH components are foundations to reuse, not proof the target is complete. Track implementation and verification in the roadmap. A design document does not make a feature complete.
