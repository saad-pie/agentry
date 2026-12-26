# Agentry — Vision Registry

**Status:** Living idea and decision register | **Version:** 1.0

## Purpose
Capture ideas without forcing every idea into the current sprint. This registry protects the breadth of the vision while keeping engineering focused. It is an intake and traceability surface, not a promise every idea will be built.

## Entry template
Copy this template for each idea:

    id: AGV-YYYY-NNN
    title:
    idea:
    original_wording:
    architectural_area:
    user_value:
    dependencies: []
    risks: []
    priority: someday # now | next | later | someday
    status: idea # idea | researching | designed | planned | building | implemented | verified | deferred | rejected
    decision_owner: user
    related_documents: []
    notes:

Preserve the user's original wording when practical. Keep interpretation separate so the original idea is not lost.

## Initial decisions

### DEC-001 — Hybrid runtime
- **Decision:** Hybrid.
- **Meaning:** Agentry-managed persistent cloud environments first; permissioned external environments through adapters; dedicated Agentry OS as future research.
- **Status:** Accepted.
- **Date:** 2026-12-22.

### DEC-002 — Hybrid memory
- **Decision:** Hybrid.
- **Meaning:** Agentry owns canonical memory using database, object storage, search/vector retrieval, graph, event history, and learning records. Obsidian, Google, and NotebookLM are optional connected interfaces/sources.
- **Status:** Accepted.
- **Date:** 2026-12-22.

### DEC-003 — Bounded RSI
- **Decision:** Bounded autonomy.
- **Meaning:** Automatic observation and isolated experiments; only allowlisted low-risk reversible changes may be auto-promoted. Sensitive/high-impact changes require explicit approval. Every change is auditable and reversible.
- **Status:** Accepted.
- **Date:** 2026-12-22.

### DEC-004 — Optional Google / NotebookLM connection
- **Decision:** Users may connect a Google account later through explicit authorization.
- **Meaning:** Google and NotebookLM are optional integrations. OAuth grants only scopes and operations actually supported. Agentry memory remains provider-independent.
- **Status:** Accepted as product direction; API feasibility must be verified before promising specific NotebookLM automation.
- **Date:** 2026-12-22.

### DEC-005 — Dual user and developer experience
- **Decision:** User-friendly and developer-friendly experiences over the same engine and contracts.
- **Meaning:** Ordinary users focus on outcomes; developers inspect, extend, test, and debug components.
- **Status:** Accepted.
- **Date:** 2026-12-22.

### DEC-006 — PPECC as agent/system factory
- **Decision:** PPECC creates complete, reusable agent ecosystems and systems from specifications.
- **Meaning:** Generate agent definitions, skills, commands, hooks, workflows, integrations, memory/permission policies, tests, and docs. Foundation-model training is not its initial purpose.
- **Status:** Accepted.
- **Date:** 2026-12-22.

## Initial idea backlog

| Theme | Summary | Priority |
|---|---|---|
| Feature composition | Combine tools, skills, plugins, capabilities, and agents into outcome-oriented Features. | Now |
| Universal Intelligence | Grade and route models and model/tool combinations by quality, cost, latency, reliability. | Next |
| Agent collaboration | Specialists delegate, debate, review, and combine work under explicit workflow rules. | Later |
| BUA / CUA / MUA | Browser, desktop, and mobile control through permissioned adapters. | Later |
| Media systems | Voice, transcription, translation, podcast, video, presentations, other outputs. | Later |
| Knowledge interfaces | Obsidian, Google sources, NotebookLM as optional interfaces over Agentry memory. | Later |
| Capability discovery | Search internal ecosystem first, then external registries; evaluate before adopting. | Now |
| Evolution | Controlled gap detection, experimentation, evaluation, promotion, rollback. | Next |
| Agentry OS | Dedicated operating environment after managed-runtime evidence. | Someday |
| Developer platform | APIs, SDKs, plugin authoring, debugging, publishing, evaluation. | Next |
| User experience | Simple interface hiding internal complexity while exposing approvals and activity. | Next |

## Registry maintenance
- Capture new ideas without automatically reprioritising active engineering.
- Link ideas to architecture sections and roadmap milestones.
- Record decisions with date, rationale, and consequences.
- Mark deferred/rejected ideas rather than silently deleting them.
- Promote ideas to planned only when scope, dependencies, and acceptance criteria are clear.
- Update architecture and roadmap when a decision materially changes the design.


### DEC-007 — Free-first multimodal creation and creator economy
- **Decision:** Preserve the long-term ambition of a genuinely free-by-default, multimodal AI creation platform that helps people create useful products and earn from them.
- **Meaning:** Agentry should coordinate models and specialist agents with vision, hearing/audio understanding, voice, real-time interaction, and authorised tool/device action. It should support end-to-end creation (including games, animation, music, video, film, and software), inspect and iteratively improve its outputs, and create legitimate earning pathways through creator products and paid micro-jobs for useful contributions.
- **Economic principle:** Core useful access should be free wherever sustainably possible. Optional charges apply only when users need resources or capabilities beyond the sustainable free baseline. No guaranteed earnings or misleading free claims.
- **Status:** Accepted as long-term product ambition; not a claim of current implementation.
- **Date:** 2026-12-26.
- **Canonical detail:** [AGENTRY-MISSION-AND-ECONOMY.md](AGENTRY-MISSION-AND-ECONOMY.md).
