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
