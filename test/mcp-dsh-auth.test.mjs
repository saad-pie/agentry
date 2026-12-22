import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createDshMcpAuthenticator, signDshMcpToken } from "../src/mcp/dsh_auth.mjs";
import { createMcpServer, registerTool } from "../src/mcp/server.mjs";

function token(secret, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const claims = {
    v: 1, iss: "agentry-dsh-mcp", aud: "agentry-mcp",
    sub: "admin-user", tenant_id: "agentry", roles: ["owner"],
    allowed_services: [], iat: now, exp: now + 20,
    jti: randomBytes(24).toString("base64url"),
    ...overrides,
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const unsigned = header + "." + body;
  return unsigned + "." + createHmac("sha256", secret).update(unsigned).digest("base64url");
}

test("DSH authenticator verifies the existing short-lived signed identity and rejects replay", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const jwt = token(secret);
  const principal = await auth({ headers: { authorization: "Bearer " + jwt } });
  assert.equal(principal.tenant_id, "agentry");
  assert.equal(principal.user_id, "admin-user");
  assert.deepEqual(principal.roles, ["owner"]);
  await assert.rejects(auth({ headers: { authorization: "Bearer " + jwt } }), /invalid DSH MCP identity assertion/);
});


test("Agentry re-signs only a verified principal for the loopback kernel and the kernel verifier accepts it", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const principal = {
    tenant_id: "agentry",
    user_id: "admin-user",
    roles: ["owner"],
    allowed_services: [],
  };
  const jwt = signDshMcpToken(principal, secret.toString("base64"));
  const verified = await auth({ headers: { authorization: "Bearer " + jwt } });
  assert.equal(verified.tenant_id, principal.tenant_id);
  assert.equal(verified.user_id, principal.user_id);
  assert.deepEqual(verified.roles, ["owner"]);
  await assert.rejects(
    createDshMcpAuthenticator(randomBytes(32).toString("base64"))({
      headers: { authorization: "Bearer " + signDshMcpToken(principal, secret.toString("base64")) },
    }),
    /invalid DSH MCP identity assertion/,
  );
});

test("DSH authenticator rejects invalid signatures, expiry, and wildcard grants", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const valid = token(secret);
  const [header, body, signature] = valid.split(".");
  const tampered = header + "." + body + "." + (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  await assert.rejects(auth({ headers: { authorization: "Bearer " + tampered } }));
  await assert.rejects(auth({ headers: { authorization: "Bearer " + token(secret, { exp: Math.floor(Date.now()/1000)-1 }) } }));
  await assert.rejects(auth({ headers: { authorization: "Bearer " + token(secret, { allowed_services: ["*"] }) } }));
});

test("MCP rejects missing identity, blocks members from execution, and applies exact CORS origins", async () => {
  let invoked = false;
  const toolName = "p0.auth-check";
  registerTool({ name: toolName, inputSchema: { type: "object", properties: {} } }, async () => {
    invoked = true;
    return { ok: true };
  });
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const server = createMcpServer({ authenticateRequest: auth, allowedOrigins: ["https://agentry.example"] });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const missing = await fetch(base + "/health");
    assert.equal(missing.status, 401);
    const badOrigin = await fetch(base + "/health", { headers: { origin: "https://evil.example" } });
    assert.equal(badOrigin.status, 403);
    const preflight = await fetch(base + "/mcp", { method: "OPTIONS", headers: {
      origin: "https://agentry.example", "access-control-request-method": "POST",
    } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://agentry.example");

    const memberToken = token(secret, { roles: ["member"] });
    const member = await fetch(base + "/mcp", { method: "POST", headers: {
      authorization: "Bearer " + memberToken, "content-type": "application/json", origin: "https://agentry.example",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: {} } }) });
    const memberPayload = await member.json();
    assert.equal(member.status, 200);
    assert.equal(memberPayload.error.code, -32003);
    assert.equal(invoked, false);

    const ownerToken = token(secret);
    const owner = await fetch(base + "/mcp", { method: "POST", headers: {
      authorization: "Bearer " + ownerToken, "content-type": "application/json", origin: "https://agentry.example",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName, arguments: {} } }) });
    const ownerPayload = await owner.json();
    assert.equal(ownerPayload.result.content[0].text, JSON.stringify({ ok: true }));
    assert.equal(owner.headers.get("access-control-allow-origin"), "https://agentry.example");
    assert.equal(invoked, true);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
