# OpenBot Identity Integration — Final Decision

**Status:** Product decision final; technical federation adapter not yet implemented  
**Date:** 2026-12-26  
**Applies to:** Every Agentry user

## Product decision

Agentry is the sole user-facing identity authority. A person signs in to Agentry once. Enabling optional advanced-agent features requires a step-up verification through the user's existing Agentry authentication provider. It must not require a separate OpenBot account or a second email-code sign-in.

OpenBot is an optional capability provider managed by Agentry, not a second identity system users should manage.

## User experience

1. The user signs in to Agentry through the existing Firebase Authentication provider (Google or email/password).
2. The user selects **Enable advanced agent features**.
3. Agentry requests recent-authentication verification using that same Firebase provider.
4. Agentry verifies the fresh Firebase identity on the server.
5. Agentry and the OpenBot integration provision the user's isolated DSH/OpenBot environment.
6. The user returns to Agentry. No separate OpenBot sign-in is shown.

Suggested UI copy:

> **Enable advanced agent features**
>
> Agentry already knows who you are. To activate persistent agents, proactive tasks, computer use, browser automation, and agent collaboration, please verify your identity once more using your existing Agentry sign-in method.
>
> After verification, these features will be available in your Agentry workspace. You will not need a separate OpenBot account.

## Verified OpenBot authentication behaviour

The pinned OpenBot project is openbot-hub/openbot, version 0.96.5, running its Linux self-hosted server mode.

Its self-hosted server documentation says:
- The openbot login command signs the server into an OpenBot account using an email one-time code.
- A server can instead be enrolled using a one-time server claim.
- The normal user claim endpoint is POST /v2/server-claims and requires an existing OpenBot user session.
- The administrative claim endpoint is POST /v2/admin/server-claims; it requires the OpenBot account-service operator's SERVER_CLAIMS_ADMIN_TOKEN and may create an account for the supplied email.
- A claim is single-use and short-lived; redemption gives the server a session belonging to that OpenBot account.

The OpenBot platform OIDC documentation describes a platform operator configuring an identity provider for a self-managed OpenBot platform. It is not evidence that the current standalone self-hosted server's account service accepts an Agentry Firebase token. Do not treat these two authentication paths as interchangeable.

## Required technical approach

A narrow federation adapter is required at the OpenBot account/server-enrollment boundary. A standalone Agentry OIDC issuer alone is insufficient for the currently deployed self-hosted-server login flow.

Target flow:

1. Firebase authenticates the user normally.
2. The user completes a recent-authentication step-up through the same Firebase provider.
3. Agentry backend validates the Firebase ID token, account status, email verification and recent authentication timestamp.
4. Agentry issues a short-lived, single-use, audience-restricted signed assertion with the immutable Firebase UID as subject. It must not trust a UID or email supplied separately by the browser.
5. An Agentry-controlled OpenBot federation adapter validates the assertion and maps the Firebase UID to one OpenBot account identity. Email is profile data, not the identity key.
6. The adapter provisions/retrieves that user's OpenBot account and creates a one-time server enrollment claim for that identity.
7. The HF-hosted OpenBot server redeems the claim and becomes owned by that user's mapped identity.
8. Agentry provisions the user's single managed agent named **DSH** and scopes the ACP/MCP integration to that user's resources.

The adapter must use durable storage for identity mappings, claim state, replay prevention and revocation. It must not rely on process memory or a shared global OpenBot owner account.

## Tenancy and authorization

- Every Agentry user maps to a distinct OpenBot account identity using Firebase UID as the stable external subject.
- Every user's agents, conversations, tasks, workspaces, credentials and MCP grants are isolated.
- The managed agent is named **DSH**. It uses DSH through ACP; DSH may call back into that user's explicitly granted OpenBot tools through MCP.
- ACP direction: OpenBot → DSH. MCP direction: DSH → OpenBot.
- Agentry owns provisioning, identity mapping, policy, grants, revocation and audit.
- No shared administrator identity, global user agent, wildcard grant or cross-user workspace.
- Disabling advanced features or disabling an Agentry account revokes its OpenBot sessions and grants.

## Implementation constraints and blockers

1. Do not call OpenBot's administrative server-claim endpoint without the account-service operator credential. Agentry does not currently possess that credential.
2. Do not ask users to complete OpenBot's separate email-code login; that violates the single-Agentry-sign-in product decision.
3. Implement the federation adapter in an Agentry-controlled account-service integration. This likely requires maintaining a compatible OpenBot account-service fork/extension or an upstream-supported external identity hook. Confirm the minimum server/account API contract before implementation.
4. Keep the OpenBot runtime disabled until its Electron sandbox/isolation issue on the current HF Space is resolved through a supported deployment mode. Do not deploy with the unsafe no-sandbox workaround.
5. Keep DSH as Agentry's default primary agent. OpenBot remains optional and user-selectable.

## Acceptance criteria

- Google and email/password Agentry accounts activate with their existing provider through recent-authentication step-up.
- No separate OpenBot account registration or email-code sign-in is shown.
- Federation assertions are signed, short-lived, single-use, audience-restricted and replay-protected with durable state.
- Two independent Agentry users map to different OpenBot identities and cannot access each other's agents, conversations, tasks, files, credentials or MCP resources.
- DSH ACP and reverse OpenBot MCP calls are verified under the correct user identity.
- Feature disablement and Agentry account revocation remove access.
- The complete flow is tested against the exact pinned OpenBot build and deployed account service before it is described as available.

## Current implementation status

This document records the final product decision and the verified authentication boundary. The Firebase step-up UI, federation adapter, OpenBot account provisioning, user-specific server claims, bidirectional ACP/MCP runtime verification and production enablement are not yet implemented. The existing Firebase-to-DSH assertion bridge authenticates DSH access only; it does not authenticate an OpenBot account.
