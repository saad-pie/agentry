# DSH Authentication Handoff — Secure Assertion Design

**Status:** Coordinated implementation is committed to the Site and DSH feature branches. It is not merged or deployed. The current default branches still contain the older Firebase-token-in-URL bridge. P0-012 remains open until the feature branches pass integration checks, required secrets are configured, and the production flow is verified.
**Priority:** P0 security blocker.
**Scope:** Remove Firebase ID tokens and reusable DSH API credentials from browser-to-DSH navigation; establish a server-set persistent DSH session.

## 1. Required ownership boundary

- Agentry Site is the only Firebase application.
- The browser sends its Firebase ID token only to the same-origin Site server endpoint.
- The Site validates the Firebase identity and account state, then signs a short-lived Agentry assertion.
- DSH receives only that assertion. DSH has no Firebase API key, project ID, SDK, or Firebase lookup call.
- DSH verifies the assertion and establishes its own session cookie. It does not create a second administrator or expose the existing DSH admin credential.

## 2. Implemented feature-branch flow

1. The browser obtains the signed-in user's Firebase ID token from the Site's Firebase client.
2. The browser POSTs the token in a JSON body to `/api/auth/dsh-assertion` on the Site origin.
3. The Site validates the token's project, issuer, subject, and time claims, then calls Firebase Identity Toolkit account lookup to verify the account is active, email-verified, and not revoked.
4. The Site signs a 60-second HS256 assertion containing the Site issuer, fixed `agentry-dsh` audience, Firebase UID, issue/expiry times, and a cryptographically random one-use `jti`.
5. The browser submits the assertion in a top-level POST body to DSH `/api/auth/bridge`. No identity token or reusable DSH API key is put in a URL.
6. DSH checks the exact request Origin, HMAC signature, issuer, audience, UID, expiry, and replay ID. Consumed IDs are persisted under the private `/data/.dsh/agentry/` directory so a process restart does not reopen the replay window.
7. DSH issues the existing HMAC-signed `agentry_session` cookie with `HttpOnly; Secure; SameSite=Lax; Path=/`, then redirects to a clean URL.
8. Logout obtains a fresh Site assertion, POSTs it to DSH, and revokes the user's sessions before Firebase sign-out completes.
9. Account deprovisioning also uses a Site assertion. DSH revokes active sessions but deliberately returns `501 user_data_deletion_not_implemented`; the Site therefore refuses to delete the Firebase account until persisted DSH user data can actually be removed. Do not claim account deletion is complete.

## 3. Required secrets and configuration

Configure only through the platform secret managers. Never commit or paste secret values.

### Site — Vercel

- `AGENTRY_DSH_ASSERTION_SECRET`: Base64-encoded 32-byte secret used to sign assertions.
- `AGENTRY_ADMIN_UID`: the existing designated administrator UID; it must match the value already configured in the Space.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: required by the Site's admin-only service-grant endpoint, not by DSH. Grant only the Identity Toolkit user-read and user-update permissions required for custom claims.

The Site Firebase Web API key and project ID are read from its existing Firebase app configuration, with optional server-side overrides.

### DSH — Hugging Face Space

- `AGENTRY_DSH_ASSERTION_SECRET`: the exact same Base64-encoded 32-byte value as the Site.
- `AGENTRY_ADMIN_UID`: the existing administrator UID. The plugin maps this UID to the existing DSH owner principal.
- Existing DSH session-cookie and internal bridge keys remain private, persisted under `/data/.dsh/agentry/`.

Do not configure Firebase project/API-key variables in DSH. The bridge remains disabled if the assertion secret, persistent storage, session secret, bridge key, or replay path is unavailable.

## 4. Replay, session, and origin invariants

- Assertion lifetime is at most 60 seconds.
- Assertion IDs are one-use and persisted on DSH; malformed, expired, wrong-issuer, wrong-audience, invalid-signature, and replayed assertions fail closed.
- The assertion secret is never shipped to browser code.
- The browser sends Firebase ID tokens only to the Site origin.
- DSH accepts assertions only from the configured exact Site origin.
- The DSH session cookie is set by the server and is HttpOnly, Secure, and SameSite=Lax.
- The DSH admin token is never returned to the browser.
- Rate limits and bounded request bodies apply to the DSH bridge.

## 5. P0-017 authorization boundary

The Site feature branch also adds an admin-only `POST /api/admin/service-grants` endpoint. It verifies the current Firebase ID token against the existing `AGENTRY_ADMIN_UID`, updates only the target user's exact `allowed_services` custom claim, preserves other custom claims, and writes an audit event. The Agentry MCP authorization boundary enforces exact service IDs and denies ungranted services.

This does not yet grant ordinary users DSH RemoteAccess methods. The DSH plugin's ordinary-user RemoteAccess policy remains deny-all until per-service DSH policy bindings are implemented and tested. Do not describe P0-017 as fully complete before the DSH-to-Agentry identity and service-grant path is tested end to end.

## 6. Release gates

- Verify Site CI, including syntax checks and tests for both Vercel serverless functions.
- Run DSH's auth bridge and assertion replay tests locally; DSH deliberately has no CI workflow.
- Verify Agentry's full test suite and the new direct-generated-handler boundary test.
- Configure the matching Site and Space secrets without sharing their values in chat.
- Verify the Site-to-DSH login, refresh persistence, logout revocation, wrong-origin rejection, expired/replayed assertion rejection, and admin UID mapping on a preview/test deployment.
- Verify the Agentry MCP path receives the authenticated user's trusted principal and exact grants.
- Keep all feature branches unmerged and do not deploy the DSH Space until the checks pass and the user approves the release.
