import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createDshMcpAuthenticator } from "../src/mcp/dsh_auth.mjs";
import { createMcpServer, registerTool } from "../src/mcp/server.mjs";
import { assertToolPermission } from "../src/mcp/authorization.mjs";

function signToken(secret, overrides = {}, nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const claims = {
    v: 1,
    iss: "agentry-dsh-mcp",
    aud: "agentry-mcp",
    sub: "user-1",
    tenant_id: "agentry",
    roles: ["member"],
    allowed_services: ["calendar.read"],
    iat: now,
    exp: now + 20,
    jti: randomBytes(24).toString("base64url"),
    ...overrides,
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const unsigned = header + "." + body;
  return unsigned + "." + createHmac("sha256", secret).update(unsigned).digest("base64url");
}

test("DSH MCP authenticator verifies short-lived per-request identity and exact grants", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const token = signToken(secret);
  const principal = await auth({ headers: { authorization: "Bearer " + token } });
  assert.equal(principal.tenant_id, "agentry");
  assert.equal(principal.user_id, "user-1");
  assert.deepEqual(principal.roles, ["member"]);
  assert.deepEqual(principal.allowed_services, ["calendar.read"]);
  assert.equal(principal.request_id.length, 32);
  assert.equal(Object.isFrozen(principal), true);
});

test("DSH MCP authenticator rejects replay, expiry, invalid grants, and bad signatures", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const token = signToken(secret);
  const req = { headers: { authorization: "Bearer " + token } };
  await auth(req);
  await assert.rejects(auth(req), /invalid DSH MCP identity assertion/);

  const expired = signToken(secret, { exp: Math.floor(Date.now() / 1000) - 1 });
  await assert.rejects(auth({ headers: { authorization: "Bearer " + expired } }), /invalid DSH MCP identity assertion/);

  const wildcard = signToken(secret, { allowed_services: ["*"] });
  await assert.rejects(auth({ headers: { authorization: "Bearer " + wildcard } }), /invalid DSH MCP identity assertion/);

  const [header, claims, signature] = token.split(".");
  const badSignature = header + "." + claims + "." + (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  await assert.rejects(auth({ headers: { authorization: "Bearer " + badSignature } }), /invalid DSH MCP identity assertion/);
});

test("DSH discovery identity can list tools but cannot execute them", async () => {
  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const discoveryToken = signToken(secret, {
    sub: "dsh-tool-discovery",
    roles: [],
    allowed_services: [],
  });
  const discovery = await auth({ headers: { authorization: "Bearer " + discoveryToken } });
  assert.throws(() => assertToolPermission(discovery, "reason"), /not permitted/);
});

test("MCP requires a per-request DSH principal and passes it to the handler", async () => {
  registerTool({
    name: "reason",
    description: "identity test",
    inputSchema: { type: "object", properties: {} },
  }, async (_args, ctx) => ({ content: [{ type: "text", text: JSON.stringify({
    tenant_id: ctx.principal.tenant_id,
    user_id: ctx.principal.user_id,
    roles: ctx.principal.roles,
  }) }] }));

  const secret = randomBytes(32);
  const auth = createDshMcpAuthenticator(secret.toString("base64"));
  const server = createMcpServer({ authenticateRequest: auth, requireAuthenticatedPrincipal: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const noIdentity = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "reason", arguments: {} } }),
    });
    assert.equal(noIdentity.status, 401);

    const token = signToken(secret, { roles: ["owner"], allowed_services: [] });
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "reason", arguments: {} } }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(JSON.parse(payload.result.content[0].text), {
      tenant_id: "agentry", user_id: "user-1", roles: ["owner"],
    });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
