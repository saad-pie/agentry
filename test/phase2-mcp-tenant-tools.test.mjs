import test from "node:test";
import assert from "node:assert/strict";
import { createMcpServer } from "../src/mcp/server.mjs";
import { registerAgentryTools } from "../src/mcp/tools.mjs";

test("authenticated MCP tools resolve a tenant-specific runtime instead of the shared graph", async () => {
  const seen = [];
  const invokeContexts = [];
  registerAgentryTools({
    async forTenant(tenantId) {
      seen.push(tenantId);
      return {
        graph: { invalidateCache() {}, capabilities: () => new Map() },
        invoke: async (capabilityId, _input, context) => {
          invokeContexts.push(context);
          return { ok: true, output: { capabilityId, tenant: context.tenant } };
        },
      };
    },
  });
  const server = createMcpServer({
    authenticateRequest: async () => ({ tenant_id: "tenant-a", user_id: "user-a", roles: ["member"] }),
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search", arguments: { query: "test", tenant_id: "tenant-b", user_id: "user-b" } },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.tenant, "tenant-a");
    assert.ok(seen.every(tenant => tenant === "tenant-a"));
    assert.equal(invokeContexts[0].user_id, "user-a");
    assert.deepEqual(invokeContexts[0].roles, ["member"]);
    assert.ok(invokeContexts[0].request_id);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
