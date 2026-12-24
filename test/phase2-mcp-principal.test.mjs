import test from "node:test";
import assert from "node:assert/strict";
import { createMcpServer } from "../src/mcp/server.mjs";
import { normalizePrincipal } from "../src/mcp/principal.mjs";

test("normalizePrincipal requires trusted tenant and user identifiers", () => {
  assert.throws(() => normalizePrincipal(null), /principal is required/);
  assert.throws(() => normalizePrincipal({ tenant_id: "tenant-a" }), /user_id/);
  const principal = normalizePrincipal({ tenant_id: "tenant-a", user_id: "user-a", roles: ["member"] });
  assert.equal(principal.tenant_id, "tenant-a");
  assert.equal(principal.user_id, "user-a");
  assert.equal(Object.isFrozen(principal), true);
  assert.equal(Object.isFrozen(principal.roles), true);
});

test("MCP authenticateRequest supplies a verified principal to tool handlers", async () => {
  const server = createMcpServer({
    authenticateRequest: async req => {
      if (req.headers.authorization !== "Bearer user-a-token") throw new Error("bad token");
      return { tenant_id: "tenant-a", user_id: "user-a", roles: ["member"] };
    },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const denied = await fetch(base + "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/list" }) });
    assert.equal(denied.status, 401);
    const allowed = await fetch(base + "/mcp", {
      method: "POST",
      headers: { authorization: "Bearer user-a-token", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/list" }),
    });
    assert.equal(allowed.status, 200);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("per-request authentication switches principals and rejects expired or revoked credentials", async () => {
  const { registerTool } = await import("../src/mcp/server.mjs");
  registerTool({ name: "phase2_whoami", inputSchema: { type: "object", properties: {} } }, async (_args, ctx) => ({
    output: { tenant_id: ctx.principal.tenant_id, user_id: ctx.principal.user_id },
  }));
  const server = createMcpServer({
    authenticateRequest: async req => {
      const token = req.headers.authorization;
      if (token === "Bearer user-a") return { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] };
      if (token === "Bearer user-b") return { tenant_id: "tenant-a", user_id: "bob", roles: ["member"] };
      throw new Error("expired or revoked credential");
    },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const call = async token => {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { authorization: token, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "phase2_whoami", arguments: {} },
      }),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const alice = await call("Bearer user-a");
    const bob = await call("Bearer user-b");
    const revoked = await call("Bearer revoked");
    assert.equal(alice.status, 200);
    assert.deepEqual(JSON.parse(alice.body.result.content[0].text), { tenant_id: "tenant-a", user_id: "alice" });
    assert.equal(bob.status, 200);
    assert.deepEqual(JSON.parse(bob.body.result.content[0].text), { tenant_id: "tenant-a", user_id: "bob" });
    assert.equal(revoked.status, 401);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("principal normalization rejects conflicting or unknown role claims", () => {
  assert.throws(
    () => normalizePrincipal({ tenant_id: "tenant-a", user_id: "user-a", roles: ["member", "owner"] }),
    /at most one recognized role/,
  );
  assert.throws(
    () => normalizePrincipal({ tenant_id: "tenant-a", user_id: "user-a", roles: ["superuser"] }),
    /at most one recognized role/,
  );
});
