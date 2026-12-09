# DSH Authentication Handoff — Secure Exchange Design

**Status:** Agentry's unsafe library provisioning route is disabled fail-closed. Full handoff remains blocked on DSH-side endpoint/client support and remediation of the separate Space deployment bridge.
**Priority:** P0 security blocker.
**Scope:** Replace the long-lived DSH user API key in the auth-bridge redirect URL.

## 1. Current behavior and confirmed defects

There are **two different auth-bridge implementations** in the inspected repositories. They must not be conflated.

### 1.1 Space deployment bridge (the route currently wired by the Space)

Evidence in the public `saad-pie/deepseek-harness` project:

- `entrypoint.sh` starts `/app/auth_bridge.mjs` on port 7866.
- Its Nginx configuration maps the public `/api/auth/bridge` route to that service.
- The root `auth_bridge.mjs` handles **GET** `/api/auth/bridge?id_token=...`.
- It verifies the Firebase ID token, provisions or logs in to a DSH account, extracts the DSH session cookie, and writes that cookie into the page using JavaScript `document.cookie`.
- The browser is then redirected to `/`.

Confirmed problems in that active deployment path:

- The Firebase ID token is carried in the URL query string. It is a bearer credential and may leak through browser history, proxy/access logs, screenshots, diagnostics, and referrer handling.
- The DSH session cookie is set by JavaScript, so it is not HttpOnly and is exposed to page scripts.
- The bridge uses a fixed admin username/password setup path and a predictable per-user password derived from the Firebase UID. These are not acceptable authentication secrets.
- The bridge logs raw user-creation output and error details that may contain sensitive account information.
- The session cookie's lifetime, server-side flags, revocation behavior, and CSRF protections have not been verified from DSH server source.

### 1.2 Agentry library bridge (separate implementation; deployment wiring not established)

The Agentry source at `src/runtime/auth_bridge.mjs` handles **POST** `/api/auth/provision`. It verifies Firebase identity, provisions a DSH API user, and returns JSON containing a DSH URL with that user's reusable API key in a `token` query parameter.

That was a confirmed defect in the Agentry library bridge. The route in `src/runtime/auth_bridge.mjs` has now been disabled and returns a generic 503 until a secure DSH-side exchange exists. The inspected Space Nginx configuration routes `/api/auth/bridge` to the root Space bridge, not `/api/auth/provision`; the Space entrypoint starts `/app/auth_bridge.mjs`, not Agentry's `src/runtime/auth_bridge.mjs`. Do not claim the Agentry route is the active Space login flow.

### 1.3 Deployment credential exposure

The public Space repository's `entrypoint.sh` contains a known fallback value for `DSH_ADMIN_TOKEN`. If the deployment does not override it with a secret, the admin credential is predictable. The same script also copies a token captured from DSH startup output into `token.txt` and stages repository changes for autosave. The visibility and history of the destination storage repository must be checked; treat any token that may have been pushed there as exposed until proven otherwise.

The Space repository is public. Rotate any credential that may have been used with a published fallback, remove credential persistence from autosave, and review repository history and the storage repository before considering this deployment safe.

## 2. Required target flow

1. Browser submits its Firebase ID token in a POST body over HTTPS; it must never appear in a URL.
2. Auth bridge verifies the Firebase token with the configured Firebase project and obtains the trusted Firebase UID. Caller-supplied UID, tenant, and email values are not identity authority.
3. Auth bridge provisions or locates the DSH user using its server-side admin credential.
4. Preferred path: the DSH server issues a random, opaque, short-lived handoff code for that DSH user and a fixed configured audience. A direct server-set DSH session cookie may be considered only if the actual DSH session contract, expiry, revocation, cookie flags, and CSRF behavior are verified.
5. DSH stores only a cryptographic hash of the code, with expiry, intended audience, user binding, and consumed state. The raw code is returned only to the auth bridge for immediate redirect construction.
6. Browser navigates to the DSH handoff endpoint with the opaque code. The code is not the DSH API key and must not authorize ordinary API calls.
7. Preferred path: DSH atomically consumes the code exactly once, checks expiry and audience, and establishes a normal secure browser session. Do not substitute a JavaScript-written cookie or return a reusable API key.
8. DSH redirects to a clean URL with no credential in the query or fragment. The session cookie should be Secure, HttpOnly, and use an appropriate SameSite policy; CSRF protections are required for state-changing requests.

## 3. Security invariants

- Generate codes with a cryptographically secure random source and at least 256 bits of entropy.
- Persist only a cryptographic hash of each code.
- Codes are single-use and redeemed atomically; concurrent redemption attempts yield at most one success.
- Codes expire quickly (target 30–60 seconds) and are bound to the intended DSH user and exact audience/host.
- Codes cannot be used as DSH API keys or bearer tokens on other endpoints.
- The redirect host is fixed by server configuration; never accept an arbitrary redirect URL from the browser.
- The long-lived DSH API key never appears in a browser URL, browser response, client-side storage, or logs.
- Firebase ID tokens never appear in URL query strings or fragments.
- DSH passwords are not fixed, UID-derived, or logged; admin credentials are injected secrets with no public fallback.
- Session cookies are set by an HTTP Set-Cookie response with HttpOnly, Secure, and an appropriate SameSite policy, subject to verified DSH session semantics.
- Admin credentials, Firebase ID tokens, handoff codes, and DSH API keys are redacted from logs and error responses.
- Exchange responses use Cache-Control: no-store; the handoff page applies a restrictive referrer policy and avoids third-party analytics/resources before code redemption.
- Rate limits and bounded request sizes apply to issuance and redemption.
- Expiry, replay, wrong-audience, unknown-code, and malformed-code failures are generic to avoid account enumeration.

## 4. Required DSH-side API contract (proposed; not verified as existing)

The following is a contract proposal, not a claim that these endpoints currently exist:

- Admin-only issuance operation: accepts DSH user identity and fixed audience; returns one opaque code and expiry.
- Public redemption operation: accepts the code; atomically validates and consumes it; establishes the browser session; redirects to a clean URL.
- Storage: hashed code, user ID, audience, expiry, consumed timestamp, and creation timestamp.
- Operational controls: issuance/redemption rate limits, audit events without credential values, and cleanup of expired codes.

Endpoint names and payloads must be agreed with the actual DSH codebase before implementation. Do not wire guessed paths into Agentry.

## 5. Required tests

- Successful issuance and redemption for the intended user.
- The raw DSH API key is absent from the auth-bridge response and redirect URL.
- Firebase ID tokens are accepted only in bounded POST bodies, never URL parameters.
- No fixed or UID-derived DSH passwords are used; admin credentials have no published fallback.
- The session cookie is set by the server and its HttpOnly/Secure/SameSite/expiry/revocation/CSRF behavior is tested.
- Code expires at the configured boundary.
- A code cannot be redeemed twice, including two concurrent requests.
- Wrong audience/host is rejected.
- Unknown, malformed, expired, and replayed codes fail closed.
- Code values and all other credentials are absent from logs.
- Session cookie flags and CSRF behavior are verified.
- Existing DSH login behavior remains compatible during migration.
- Failure between issuance and redemption leaves no reusable credential exposed.

## 6. Integration sequence

1. Inspect the actual DSH server and browser-client implementation; confirm session/cookie architecture. The imported Space repository currently contains deployment wrappers, not the DSH application source.
2. Implement issuance, storage, atomic redemption, and cookie session handling in DSH.
3. Add DSH-side tests for expiry, replay, concurrency, audience binding, cookie flags, and redaction.
4. Integrate the confirmed DSH contract into Agentry's auth bridge.
5. Add auth-bridge integration tests using a local DSH test server.
6. Remove both legacy credential-bearing paths: Firebase ID token in the Space bridge query string and DSH API key in the Agentry bridge URL. Remove JavaScript cookie assignment and fail closed if secure session establishment is unavailable.
7. Update deployment documentation and rotate any credentials that may have been exposed by the old flow.

## 7. Explicit non-solutions

- Moving the same long-lived API key to a URL fragment.
- Base64-encoding or encrypting the API key in a URL.
- Returning the API key in JSON and relying on frontend JavaScript to hide it.
- Using a long-lived bearer token as the handoff code.
- Inventing an endpoint or assuming the DSH server already supports one-time exchange.
- Treating CORS or HTTPS alone as a fix for URL credential exposure.

## 8. Exit criteria

This workstream is not complete until DSH-side code and Agentry integration both pass the tests above, the browser no longer receives the long-lived DSH API key, and the old query-token path is removed.
