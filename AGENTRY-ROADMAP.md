# Agentry — Architecture Delivery Roadmap

**Status:** Living execution plan | **Version:** 1.0 | **Baseline:** 2026-12-22

This roadmap is a plan, not a claim that listed work is implemented.

## Delivery rules
- Reuse working Agentry and DSH foundations; do not rewrite without evidence.
- Prefer end-to-end vertical slices over isolated abstractions.
- Define contracts before splitting services.
- Add focused regression tests during implementation; run comprehensive verification after the implementation scope is complete.
- Treat security and tenant isolation as non-negotiable gates.
- Report implemented, tested, committed, merged, deployed, and runtime-verified separately.
- Persistent repository changes go through GitLab. GitHub is read-only. Do not use GitLab CI.
- DSH main is production-connected to its Hugging Face Space; deploy only when authorised and appropriate.

## Milestone 0 — Architecture baseline
Deliver the vision, architecture, PPECC, roadmap, and vision registry documents. Keep decisions explicit and distinguish target design from current implementation.

## Milestone 1 — First self-created system (highest priority)
**Goal:** A user request becomes a functioning, tested, reusable specialist ecosystem.

1. Intent intake and structured SystemSpec.
2. Schema validation and acceptance criteria.
3. Internal capability/agent/tool/model discovery.
4. Dependency resolution and external candidate review.
5. PPECC generates a small agent team and workflow.
6. Managed Linux workspace provisions the trial.
7. Team executes a bounded research task.
8. Evaluation measures completion, quality, reliability, latency, and cost.
9. Versioned package is registered as a candidate system.
10. Memory stores specification, artifacts, trace, and evaluation.
11. User UI presents the result; developer UI exposes inspectable artifacts.

**Exit criteria:** end-to-end benign research-team example works; failed trials are not adopted; permissions and tenant boundaries are tested; reproducible package and evidence exist; team can be invoked again.

## Milestone 2 — Runtime foundation
Persistent isolated Linux workspaces; lifecycle and recovery; scoped filesystem/network/process/resource controls; browser and terminal interfaces; audit traces; cancellation, timeout, cleanup, and crash recovery.

## Milestone 3 — PPECC hardening
Versioned schemas; dependency lock and provenance; more agent/workflow patterns; parallelism, retries, approval nodes; regression/adversarial tests; package versioning, side-by-side trials, rollback.

## Milestone 4 — Universal Intelligence
Unified model/provider registry; capability profiles and task evaluations; quality/cost/latency routing; election, consultation, delegation, and fallback; model-plus-tool evaluations; observability and benchmark history.

## Milestone 5 — Hybrid memory
Canonical database and object storage; full-text/vector retrieval; knowledge graph and provenance; event ledger and learning records; export/retention/deletion; optional Obsidian and Google integrations; NotebookLM only for verified supported operations.

## Milestone 6 — User and developer experiences
**User:** projects, tasks, chat/voice, artifacts, simple Feature catalogue, reusable teams, permissions, approvals, activity history.

**Developer:** APIs, SDKs, schemas, plugin/tool authoring, workflow/agent inspection, logs, traces, tests, debugging, versioning, publishing, rollback.

Both surfaces share identity, authorization, and system contracts.

## Milestone 7 — Universal Control
BUA browser operations; CUA desktop/application operations; MUA mobile operations; permission scopes, user-visible control, confirmation gates, session trails, device/provider adapters.

## Milestone 8 — Bounded RSI
Gap detection and proposals; isolated experiments; evaluation comparisons; risk classification; allowlisted low-risk reversible auto-promotion; approval for sensitive changes; audit, monitoring, rollback.

## Milestone 9 — Media and extended systems
Voice and real-time interaction; transcription, translation, audio; video, podcast, presentation, and visual workflows; additional specialist ecosystems and reusable Features.

## Long-term research — Agentry OS
Investigate a dedicated Agentry operating environment only after managed Linux workspaces demonstrate required workloads, scheduling, security, persistence, and economics. Kernel development is not a dependency for Milestone 1.

## Existing foundations and outstanding work
Agentry's capability graph, discovery, synthesis, trials, and DSH integration are foundations to assess and reuse. Existing P0/security work remains subject to its own verification gates. This roadmap does not declare it closed, merged, or production-ready.

Before implementation, inspect current main and open work, map milestones to existing code, and identify the smallest missing end-to-end path. Keep deferred blockers visible rather than relabelling them complete.
