# Agentry — Product Vision

**Status:** Living vision | **Version:** 1.0 | **Baseline:** 2026-12-22

## Vision
Agentry is an architecture and framework for creating, connecting, operating, and continuously improving intelligent systems. A user describes an outcome; Agentry assembles the models, agents, tools, memory, environments, and workflows needed to achieve it.

> I trained an agent instead of a model.

The goal is not one model that does everything. It is a coordinated system that combines many kinds of intelligence with deterministic capabilities.

## User promise
- Ordinary users describe outcomes in natural language and receive useful, finished work.
- Developers can inspect, extend, test, debug, and publish the underlying components.
- Agentry hides internal complexity while making permissions, approvals, and activity understandable.

## Principles
1. Outcome-first: organise around user outcomes and Features, not disconnected tools.
2. Compose before rebuilding: search internal systems, agents, capabilities, skills, tools, plugins, and workflows first.
3. Discover beyond the ecosystem when something is missing; evaluate before adopting.
4. Build reusable systems, not disposable prompt fragments.
5. Use deterministic code for predictable operations, models for reasoning, and hybrid workflows when both help.
6. Optimise for the least costly and fastest combination that meets required quality and reliability—not free-at-any-cost.
7. Keep user agency, permissions, approvals, and data access explicit.
8. Report evidence honestly: proposed, generated, tested, adopted, deployed, and runtime-verified are distinct states.
9. Make evolution bounded, versioned, auditable, and reversible.
10. Keep durable data and core contracts provider-independent.

## Architectural hierarchy
1. **AGI Architecture:** overarching principles, hierarchy, and contracts.
2. **Agentry:** framework that coordinates and creates intelligent systems.
3. **Systems:** runtime, PPECC, intelligence, memory, control, evolution, media, and experience.
4. **Operating environments:** managed cloud workspaces and authorised external environments.
5. **Execution resources:** operating systems, applications, models, tools, data, and compute.

This is a logical hierarchy, not a requirement for separate repositories or processes. The operating system is infrastructure Agentry uses and orchestrates. A custom Agentry OS is a long-term direction, not a first milestone.

## Intended systems
- Runtime and Environment Manager.
- PPECC agent/system compiler and factory.
- Universal Intelligence: model registry, evaluations, routing, election, consultation, delegation, and fallbacks.
- Hybrid Memory and Knowledge.
- Universal Control: BUA, CUA, and MUA.
- Bounded Evolution / RSI.
- Media and Interaction.
- User and Developer Experience.

## Product experience
**User:** chat/voice, projects, tasks, Features, reusable teams, generated artifacts, approvals, and activity history.

**Developer:** APIs, SDKs, system/agent specifications, integrations, workflow composition, logs, traces, tests, debugging, versioning, and rollback.

Both experiences share the same engine and contracts.

## First proof
A user asks Agentry to create a small research team. Agentry discovers existing capabilities, creates a structured system specification, constructs the team through PPECC, provisions an isolated workspace, evaluates the result, and registers a reusable version.

Success means a functioning, tested, reusable team—not merely a generated description.

## Non-goals for the first milestone
- Writing a new operating-system kernel.
- Building a foundation model.
- Unbounded autonomous self-modification.
- Requiring Google or NotebookLM connection.
- Replacing working Agentry or DSH foundations.
- Exposing the entire internal ecosystem to ordinary users.

## Long-term mission and creator economy
See [AGENTRY-MISSION-AND-ECONOMY.md](AGENTRY-MISSION-AND-ECONOMY.md) for the founder's free-first ambition: multimodal creation for everyone, inspectable end-to-end workflows, micro-jobs and creator earning opportunities, and optional paid usage only beyond the sustainable free baseline. This is a long-term direction, not a claim that these capabilities are already implemented.

## Living-document policy
Capture new ideas in [AGENTRY-VISION-REGISTRY.md](AGENTRY-VISION-REGISTRY.md), update contracts in [AGENTRY-ARCHITECTURE.md](AGENTRY-ARCHITECTURE.md), and change delivery order in [AGENTRY-ROADMAP.md](AGENTRY-ROADMAP.md). A design document is never proof of implementation.
