# Persistent DSH Agent and Optional OpenBot Integration

**Status:** DSH-native persistent-agent activation implemented in GitLab; deployment and runtime verification pending  
**Date:** 2026-12-26  
**Applies to:** Every Agentry user

## Final identity decision

Agentry is the sole user-facing identity authority. Users sign in through the existing Firebase provider. Enabling the persistent DSH agent requires one recent-authentication step-up through that same provider. No separate OpenBot account, OpenBot email-code login, or second identity authority is part of the Agentry user experience.

DSH remains the default and primary agent. OpenBot is optional and must not be required for ordinary Agentry use.

## Implemented DSH-native activation path

1. The user signs in to Agentry with the existing Firebase Google or email/password provider.
2. The user opens the account menu and chooses Verify and activate under Persistent DSH Agent.
3. Agentry reauthenticates through the same provider.
4. The Cloudflare Worker validates the Firebase ID token against Firebase Identity Toolkit, verifies account/email eligibility and requires auth_time within five minutes.
5. The Worker issues a 30-second, single-use HS256 assertion with audience agentry-openbot-enrollment, purpose openbot:enroll, immutable Firebase UID subject, verified email and unique JTI.
6. The DSH auth plugin validates the assertion signature, issuer, audience, expiry, purpose, email claim and replay state. It also requires the assertion UID to match the currently authenticated Agentry DSH browser session and checks the request Origin.
7. DSH ensures the user's private workspace and stable welcome session exist, renames that session DSH — Personal Agent, and stores a durable per-UID enrollment record linking the agent ID to that workspace and session.
8. The account menu can query the authenticated user's activation status.

The enrollment record is private, durable JSON under /data/.dsh/agentry/agent-enrollments.json; the assertion replay cache uses the existing private replay store. The agent ID is a stable UID-derived opaque identifier. It does not grant cross-user access.

## Current implementation commits

### Agentry Site

- 8e37c1d3612dd27962a2e100e60df18863e3b075 — Firebase step-up assertion endpoint.
- 15cd606bb162ccf878bbeb4b18d43a848887c959 — same-provider step-up UI and client activation flow.
- 27aaeebfeeece7aea72167dfca315383ec402b9a — wait for the DSH browser session before loading activation status.

### DSH

- ac7b2fdf8413961a642bb348dca0d8f6b2116115 — assertion-verified per-user enrollment endpoint and durable registry.
- 8703f6fc840b8e7b38c095622ae780719edfe63f — bind each enrollment to the user's owned workspace.
- c6c0599964bbcd9dc4e8c47978929869b8c68368 — bind each DSH agent to its persistent session.
- 4375be1210ab7cf2dcdea52c94ea9e97b30d877a — enforce exact allowed Origins.
- 2dea031484857f29832e385de8dbf7122257717a — isolate workspace fixtures in route tests.

## Tenancy and access

- Firebase UID is the immutable per-user identity key.
- Each user's DSH workspace, sessions and agent enrollment remain separately owned by the existing DSH authorization layer.
- Enrollment never accepts a UID or email supplied by the browser as identity; it derives identity from the signed assertion and compares it with the signed DSH session cookie.
- Assertions are short-lived, one-use, audience-restricted and replay-protected.
- The DSH agent record is linked to one stable user workspace and one persistent DSH session.
- No shared global owner, wildcard grant or cross-user resource access is introduced.

## OpenBot remains an optional adapter

The existing ACP and reverse-MCP integration code remains in the DSH repository. DSH's native ACP server was previously tested with a successful DSH response. The reverse MCP grant and full bidirectional runtime have not been verified.

OpenBot's pinned standalone self-hosted server uses a separate account/claim flow. Its admin claim API requires an operator credential not available to Agentry. Do not ask users to sign in separately or silently create a shared OpenBot owner account.

The current Hugging Face Space blocks the unprivileged user namespaces required by Chromium's supported Electron sandbox. The installer no longer passes --no-sandbox; the startup path fails closed. Do not bypass this gate. OpenBot cannot be enabled on the current Space until a sandbox-capable host is available.

## Not yet delivered / limitations

- The DSH agent enrollment and UI commits are in GitLab main, but the latest DSH commits have not been runtime-tested because the Agentry shell tool became unavailable during this implementation.
- The Cloudflare Worker build succeeded for the earlier UI commit; the later status-effect commit has no recorded build status yet.
- Firebase Hosting deployment of the latest site UI is not confirmed.
- Hugging Face Space deployment of the latest DSH auth plugin is not confirmed.
- No live user step-up, activation, restart-persistence or two-user isolation test has been completed.
- The current UI supports Google popup reauthentication and email/password reauthentication. Mobile Google popup/redirect behaviour still needs a real-device test.
- This activation creates a persistent DSH-backed workspace agent identity and stable session. It does not yet enable OpenBot-only proactive scheduling, remote desktop, team collaboration or full computer-use capabilities.
- Deactivation and complete user-data deletion are not implemented by this change. Do not report account deletion as successful until DSH data removal is implemented and verified.

## Acceptance criteria for full completion

1. Build the Site and DSH from the exact latest GitLab main commits.
2. Deploy the Site to Firebase Hosting and DSH to the Hugging Face Space using their configured integrations.
3. Verify Google and email/password step-up using the same Agentry provider.
4. Verify missing, stale, expired, malformed, replayed and wrong-user assertions are rejected.
5. Verify activation creates exactly one persistent DSH agent per Firebase UID and survives Space restart.
6. Verify two different Firebase UIDs receive different workspaces, sessions and agent IDs and cannot access each other's resources.
7. Verify status is only visible to the authenticated owner.
8. Keep OpenBot disabled until a supported sandbox and optional per-user integration are available.

## Verification update (2026-12-26)

### Additional fixes

- DSH main `5e036a3ac9d16b675c6c659025605361e18cc036`: corrected an over-escaped Firebase UID validator that rejected valid UIDs containing digits. Added regression coverage for numeric UIDs and control-character rejection.
- DSH Dockerfile now syntax-checks `agent-enrollment.mjs` and runs the two enrollment test files during the image build.
- Site main `a24a1d6290a588501dc00b826cf84a2f17047ced`: the Cloudflare proxy now preserves the canonical Agentry Site Origin for the persistent-agent enrollment and status routes. Added tests for both routes and hostile-origin rejection.

### Verification evidence and remaining blockers

- The latest Site commit has a successful Cloudflare Workers Builds status. The configured Worker build command is `npm test`, followed by `npx wrangler deploy`; therefore the Worker test command and deployment build completed successfully for that commit.
- A targeted validator probe confirms that a numeric Firebase UID is accepted and a control-character UID is rejected. This is not a substitute for executing the DSH Node test suite.
- The DSH entrypoint shell and Agentry runtime status tools currently fail internally. The DSH enrollment tests have therefore not been executed in the live DSH environment.
- The public Hugging Face Space still reports Build error. Its displayed failing Docker command does not include the newer enrollment module check or enrollment test command present in GitLab DSH main. The Space is therefore not verified as running the latest DSH main revision.
- GitLab project metadata records the Hugging Face Space as the DSH repository's import source; this alone does not establish an active GitLab-to-Hugging-Face push deployment. No available connector action exposes the Space's current source SHA or controls its deployment.
- Firebase Hosting deployment and the latest frontend mirror/deployment remain unverified.
- No real-user step-up, activation, restart-persistence, or two-user isolation test has been completed.

**Completion status:** implementation fixes are committed; Site Worker build/test/deploy status is successful; DSH runtime deployment and end-to-end acceptance remain blocked and must not be reported as complete.
