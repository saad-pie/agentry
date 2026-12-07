import test from "node:test";
import assert from "node:assert/strict";
import { createMcpServer } from "../src/mcp/server.mjs";
import { registerAgentryTools } from "../src/mcp/tools.mjs";

test("authenticated MCP tools resolve a tenant-specific runtime instead of the shared graph", async () => {
  const seen = [];
  registerAgentryTools({
    async forTenant(tenantId) {
      seen.push(tenantId);
      return {
        graph: { invalidateCache() {}, capabilities: () => new Map() },
        invoke: async (capabilityId, _input, context) => ({
          ok: true,
          output: { capabilityId, tenant: context.tenant },
        }),
      };
    },
  });
  const server = createMcpServer({
    authenticateRequest: async () => ({ tenant_id: "tenant-a", user_id: "user-a" }),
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
        params: { name: "search", arguments: { query: "test" } },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.tenant, "tenant-a");
    assert.ok(seen.every(tenant => tenant === "tenant-a"));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
