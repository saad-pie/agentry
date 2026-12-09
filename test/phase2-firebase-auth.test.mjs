import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createFirebaseAuthenticator } from "../src/mcp/firebase_auth.mjs";

const projectId = "agentry-p0-test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyId = "test-key-1";
let currentTime = 1_800_000_000_000;

function tokenFor(overrides = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: keyId })).toString("base64url");
  const claims = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: "firebase-user-123",
    iat: Math.floor(currentTime / 1000) - 30,
    exp: Math.floor(currentTime / 1000) + 3300,
    auth_time: Math.floor(currentTime / 1000) - 60,
    roles: ["member"],
    ...overrides,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = header + "." + payload;
  return signingInput + "." + sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
}

function request(token) {
  return { headers: { authorization: "Bearer " + token } };
}

function makeAuthenticator({ user = {}, checkRevoked = true } = {}) {
  let lookupCalls = 0;
  const authenticate = createFirebaseAuthenticator({
    projectId,
    apiKey: checkRevoked ? "test-api-key" : undefined,
    checkRevoked,
    now: () => currentTime,
    keyResolver: async kid => kid === keyId ? publicKey : null,
    fetchImpl: async () => {
      lookupCalls++;
      return {
        ok: true,
        json: async () => ({ users: [{
          localId: "firebase-user-123",
          disabled: false,
          validSince: "0",
          ...user,
        }] }),
      };
    },
  });
  return { authenticate, getLookupCalls: () => lookupCalls };
}

test("valid Firebase token produces a principal derived only from signed claims", async () => {
  const { authenticate, getLookupCalls } = makeAuthenticator();
  const principal = await authenticate(request(tokenFor({
    tenant_id: "tenant-signed",
    roles: ["admin", "made-up-role"],
  })));
  assert.equal(principal.tenant_id, "tenant-signed");
  assert.equal(principal.user_id, "firebase-user-123");
  assert.deepEqual(principal.roles, ["admin"]);
  assert.equal(getLookupCalls(), 1);
});

test("missing or malformed bearer credentials are rejected", async () => {
  const { authenticate } = makeAuthenticator();
  await assert.rejects(authenticate({ headers: {} }), /invalid Firebase bearer credential/);
  await assert.rejects(authenticate(request("not.a.valid.token")), /invalid Firebase bearer credential/);
  await assert.rejects(authenticate(request("x".repeat(16 * 1024 + 1))), /invalid Firebase bearer credential/);
});

test("expired, wrong-project, future-issued, not-yet-valid and malformed-subject tokens are rejected", async () => {
  const { authenticate } = makeAuthenticator();
  await assert.rejects(authenticate(request(tokenFor({ exp: Math.floor(currentTime / 1000) - 1 }))));
  await assert.rejects(authenticate(request(tokenFor({ aud: "another-project" }))));
  await assert.rejects(authenticate(request(tokenFor({ iss: "https://securetoken.google.com/another-project" }))));
  await assert.rejects(authenticate(request(tokenFor({ iat: Math.floor(currentTime / 1000) + 600 }))));
  await assert.rejects(authenticate(request(tokenFor({ nbf: Math.floor(currentTime / 1000) + 600 }))));
  await assert.rejects(authenticate(request(tokenFor({ sub: "" }))));
});

test("signature, algorithm, and unknown key IDs are rejected", async () => {
  const { authenticate } = makeAuthenticator();
  const valid = tokenFor();
  const parts = valid.split(".");
  const tampered = parts[0] + "." + Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${projectId}`, aud: projectId,
    sub: "attacker", iat: Math.floor(currentTime / 1000), exp: Math.floor(currentTime / 1000) + 300,
    auth_time: Math.floor(currentTime / 1000),
  })).toString("base64url") + "." + parts[2];
  await assert.rejects(authenticate(request(tampered)));
  const unknownKid = Buffer.from(JSON.stringify({ alg: "RS256", kid: "unknown" })).toString("base64url")
    + "." + parts[1] + "." + parts[2];
  await assert.rejects(authenticate(request(unknownKid)));
  const wrongAlg = Buffer.from(JSON.stringify({ alg: "HS256", kid: keyId })).toString("base64url")
    + "." + parts[1] + "." + parts[2];
  await assert.rejects(authenticate(request(wrongAlg)));
});

test("disabled and revoked Firebase users are rejected", async () => {
  const disabled = makeAuthenticator({ user: { disabled: true } });
  await assert.rejects(disabled.authenticate(request(tokenFor())));
  const revoked = makeAuthenticator({
    user: { validSince: String(Math.floor(currentTime / 1000) - 20) },
  });
  await assert.rejects(revoked.authenticate(request(tokenFor())));
});

test("Firebase Authentication tenant claim is used when no app tenant claim exists", async () => {
  const { authenticate } = makeAuthenticator({ checkRevoked: false });
  const principal = await authenticate(request(tokenFor({
    tenant_id: undefined,
    firebase: { tenant: "firebase-tenant-42" },
  })));
  assert.equal(principal.tenant_id, "firebase-tenant-42");
});

test("a token for a user with no custom roles defaults to member", async () => {
  const { authenticate } = makeAuthenticator({ checkRevoked: false });
  const principal = await authenticate(request(tokenFor({ roles: undefined, tenant_id: undefined })));
  assert.equal(principal.tenant_id, `firebase:${projectId}`);
  assert.equal(principal.roles.includes("member"), true);
});
