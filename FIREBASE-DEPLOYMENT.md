# Firebase Authentication deployment contract

Agentry consumes **Firebase Authentication ID tokens** at its MCP HTTP boundary. This repository is not a Firebase Hosting or Cloud Functions deployment, so it intentionally has no `firebase.json` or `.firebaserc`. The runtime is deployed by its host; Firebase supplies identity and token-verification services.

## Required runtime configuration

Set both variables in the MCP service's server-side environment:

- `AGENTRY_FIREBASE_PROJECT_ID`: the exact Firebase/GCP project ID used as the ID token audience and issuer suffix.
- `AGENTRY_FIREBASE_API_KEY`: the Web API key for that same Firebase project, used for Identity Toolkit account lookup and revocation/disabled-user checks.

The variables are an all-or-nothing pair. Startup fails closed if only one is present. Do not put either value in source control, client-visible configuration, URLs, logs, or deployment metadata. Store them in the hosting platform's environment/secret manager. Restrict the Firebase API key to the required Identity Toolkit API and appropriate application restrictions where supported.

When configured, the MCP server verifies the Firebase RS256 signature, issuer, audience, subject, issued/expiry/not-before/authentication-time claims, and checks that the account exists, is not disabled, and has not been revoked. Tenant and role identity is taken only from signed claims; callers cannot supply it in tool arguments. A token without recognized custom roles is treated as `member`.

## Preflight

Run this on the deployment target or in the same environment used to start the MCP service:

```sh
npm run firebase:preflight
```

The preflight checks that the pair is present and structurally valid. It never prints the API key. It does **not** prove that the key belongs to the project, that the host can reach Google APIs, or that a real production token passes verification.

## Production verification gate

Before enabling remote authenticated traffic:

1. Confirm the configured project ID against Firebase Console → Project settings.
2. Confirm the API key belongs to that project and has the required API access.
3. Run the preflight in the actual production runtime environment.
4. From an authorized test client, send a freshly issued ID token to the protected MCP endpoint.
5. Verify a valid token succeeds and a token from another project, an expired token, a revoked token, and a disabled-user token are rejected.
6. Verify tenant/user/role values in the resulting principal match the signed claims and cannot be overridden by request arguments.
7. Confirm TLS is enforced by the deployment ingress and secrets are absent from logs and build artifacts.

Do not disable revocation checks to make production startup pass. If production verification cannot reach Identity Toolkit, keep remote Firebase-authenticated access disabled until connectivity and configuration are corrected.

## Current verification status

Unit tests exercise signature validation, issuer/audience checks, time claims, disabled/revoked-user rejection, signed tenant/role mapping, MCP principal propagation, and incomplete configuration rejection. Production-project verification is pending because no production project ID, runtime environment, or live test identity is configured in this repository context.
