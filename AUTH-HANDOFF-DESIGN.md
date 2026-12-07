# DSH Authentication Handoff — Secure Exchange Design

**Status:** Design started; implementation blocked on DSH-side endpoint/client support.
**Priority:** P0 security blocker.
**Scope:** Replace the long-lived DSH user API key in the auth-bridge redirect URL.

## 1. Current behavior and confirmed defect

src/runtime/auth_bridge.mjs verifies a Firebase ID token, provisions or locates a DSH user, then responds with a URL shaped like:

    https://<SPACE_HOST>/?token=<DSH user API key>

This exposes a reusable credential to browser URL handling. Query values can be retained in browser history and may be copied into access logs, analytics, screenshots, diagnostics, or referrer data. HTTPS protects transport in transit; it does not make credentials in URLs safe.

## 2. Required target flow

1. Browser submits its Firebase ID token to the auth bridge over HTTPS.
2. Auth bridge verifies the Firebase token with the configured Firebase project and obtains the trusted Firebase UID. Caller-supplied UID, tenant, and email values are not identity authority.
3. Auth bridge provisions or locates the DSH user using its server-side admin credential.
4. Auth bridge asks DSH to issue a random, opaque, short-lived handoff code for that DSH user and a fixed configured audience.
5. DSH stores only a cryptographic hash of the code, with expiry, intended audience, user binding, and consumed state. The raw code is returned only to the auth bridge for immediate redirect construction.
6. Browser navigates to the DSH handoff endpoint with the opaque code. The code is not the DSH API key and must not authorize ordinary API calls.
7. DSH atomically consumes the code exactly once, checks expiry and audience, and establishes a normal secure browser session.
8. DSH redirects to a clean URL with no credential in the query or fragment. The session cookie should be Secure, HttpOnly, and use an appropriate SameSite policy; CSRF protections are required for state-changing requests.

## 3. Security invariants

- Generate codes with a cryptographically secure random source and at least 256 bits of entropy.
- Persist only a cryptographic hash of each code.
- Codes are single-use and redeemed atomically; concurrent redemption attempts yield at most one success.
- Codes expire quickly (target 30–60 seconds) and are bound to the intended DSH user and exact audience/host.
- Codes cannot be used as DSH API keys or bearer tokens on other endpoints.
- The redirect host is fixed by server configuration; never accept an arbitrary redirect URL from the browser.
- The long-lived DSH API key never appears in a browser URL, browser response, client-side storage, or logs.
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
- Code expires at the configured boundary.
- A code cannot be redeemed twice, including two concurrent requests.
- Wrong audience/host is rejected.
- Unknown, malformed, expired, and replayed codes fail closed.
- Code values and all other credentials are absent from logs.
- Session cookie flags and CSRF behavior are verified.
- Existing DSH login behavior remains compatible during migration.
- Failure between issuance and redemption leaves no reusable credential exposed.

## 6. Integration sequence

1. Inspect the actual DSH server and browser-client implementation; confirm session/cookie architecture.
2. Implement issuance, storage, atomic redemption, and cookie session handling in DSH.
3. Add DSH-side tests for expiry, replay, concurrency, audience binding, cookie flags, and redaction.
4. Integrate the confirmed DSH contract into Agentry's auth bridge.
5. Add auth-bridge integration tests using a local DSH test server.
6. Remove the legacy query-token response path; fail closed if secure handoff is unavailable.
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
