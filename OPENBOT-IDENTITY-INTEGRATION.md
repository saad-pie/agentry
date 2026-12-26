# OpenBot Identity Integration — Final Decision

**Status:** Approved architecture decision; implementation pending  
**Date:** 2026-12-26  
**Applies to:** Every Agentry user, not one bootstrap account

## Decision

Agentry is the sole user-facing identity authority. A person signs in to Agentry once. Enabling the optional advanced-agent feature set requires a one-time step-up verification through the user's existing Agentry authentication provider. It must not require a separate OpenBot account, a second email-code flow, or account linking by matching email addresses.

OpenBot is an optional capability provider managed by Agentry. It is not a second identity system users must manage.

## Identity flow

1. The user authenticates through the existing Agentry Firebase Authentication sign-in (Google or email/password).
2. The user chooses **Enable advanced agent features** in Agentry.
3. Agentry requests recent-authentication verification using the same Firebase provider already used by that account. The verification is a step-up check, not a new account-registration flow.
4. Agentry's backend validates the Firebase identity and recent-authentication timestamp.
5. Agentry's identity broker acts as an OpenID Connect (OIDC) issuer for OpenBot. It uses an authorization-code flow with PKCE, exact redirect-URI allowlisting, state and nonce validation, short-lived single-use codes, signed ID tokens, and published JWKS/discovery metadata.
6. OpenBot authenticates the user through that OIDC provider. The stable OIDC subject is the Firebase UID, never the email address.
7. Agentry provisions or retrieves the user's DSH/OpenBot integration and grants only the resources owned by that principal.

OpenBot documents support for a platform OIDC identity provider. This is the intended federation point; Firebase ID tokens must not be sent to OpenBot as though OpenBot already trusted Firebase directly.

## User experience

- Existing Agentry sign-in remains unchanged.
- Basic Agentry features remain available without enabling OpenBot.
- The first activation of advanced agent features asks the user to verify their identity again through their existing sign-in provider.
- Once enabled, the user returns to Agentry without repeated OpenBot sign-in prompts.
- Reverification may be requested again when the session is stale or a security-sensitive change requires it.
- The activation screen explains which capabilities are being enabled and what data/resources they can access.

Suggested UI copy:

> **Enable advanced agent features**
>
> Agentry already knows who you are. To activate persistent agents, proactive tasks, computer use, browser automation, and agent collaboration, please verify your identity once more using your existing Agentry sign-in method.
>
> After verification, these features will be available in your Agentry workspace. You will not need a separate OpenBot account.

## Tenancy and authorization

- Every Agentry user maps to a distinct OpenBot identity using the immutable Firebase UID as the OIDC subject.
- Email is profile information only; it is not an account-linking key or tenant identifier.
- Each user's agents, conversations, tasks, workspaces, credentials, and MCP grants must be isolated by that identity.
- The managed agent is named **DSH**. It uses DSH through ACP; DSH may call back into the user's explicitly granted OpenBot tools through MCP.
- ACP direction: OpenBot → DSH. MCP direction: DSH → OpenBot. Agentry owns provisioning, identity mapping, policy, grants, revocation, and audit.
- No shared administrator identity, global user agent, wildcard grant, or cross-user workspace is permitted.
- Revoking advanced features or disabling an Agentry account must revoke the associated OpenBot sessions and integration grants.

## Implementation constraints

1. Verify the exact OpenBot build deployed in the HF Space supports the documented platform OIDC provider and required server-side user/agent isolation. Do not assume current online documentation is implemented in the pinned AppImage.
2. Implement the OIDC broker in a persistent, trusted Agentry backend. It must use a durable single-use authorization-code store and signing-key rotation; do not implement replay protection with process memory alone.
3. Never trust client-supplied UID, email, roles, tenant IDs, or service grants. Derive identity and permissions from verified Firebase tokens and Agentry-owned records.
4. Require recent Firebase authentication at feature activation. Preserve the original Firebase provider; do not ask users to register a second credential.
5. Keep the OpenBot runtime disabled until its Electron sandbox/isolation issue on the current HF Space is resolved through a supported deployment mode. Do not deploy with the unsafe no-sandbox workaround.
6. Keep DSH as Agentry's default primary agent. OpenBot remains optional and user-selectable.

## Acceptance criteria

- Google and email/password Agentry accounts can each activate the feature using their existing provider.
- A user with an active Agentry session completes step-up verification without creating or signing into a separate OpenBot account.
- OIDC issuer, discovery document, JWKS, authorization-code/PKCE, nonce, audience, expiry, and single-use-code checks pass automated tests.
- Replayed, expired, wrong-client, wrong-redirect, wrong-state, wrong-nonce, and wrong-user flows are rejected.
- Two independent Agentry users receive different OpenBot subjects and cannot read, mutate, or invoke each other's agents, conversations, tasks, files, credentials, or MCP resources.
- DSH ACP and reverse OpenBot MCP calls are verified under the correct user identity.
- Disabling the feature and revoking the Agentry user removes access.
- The complete flow is runtime-tested on the actual HF deployment before being described as available.

## Current status

This document records the final product and identity decision. It does not claim the OIDC broker, step-up UI, OpenBot federation, multi-user provisioning, bidirectional ACP/MCP, or production runtime are implemented. The existing DSH Firebase assertion bridge is for DSH access and is not by itself an OpenBot OIDC provider. The existing OpenBot integration remains disabled by default pending a supported runtime isolation solution.
