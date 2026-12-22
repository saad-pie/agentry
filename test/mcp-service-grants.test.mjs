import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createDshMcpAuthenticator, signDshMcpToken } from "../src/mcp/dsh_auth.mjs";
import { createMcpServer, registerTool } from "../src/mcp/server.mjs";

test("member kernel assertions are capability-bound and preserve the exact service grant", async () => {
  const secret = randomBytes(32).toString("base64");
  const auth = createDshMcpAuthenticator(secret);
  const principal = {
    tenant_id: "tenant-a", user_id: "member-a", roles: ["member"],
    allowed_services: ["calendar.read"],
  };
  const valid = signDshMcpToken({ ...principal, capability_id: "calendar.read" }, secret);
  const verified = await auth({ headers: { authorization: "Bearer " + valid } });
  assert.equal(verified.capability_id, "calendar.read");
  assert.ok(verified.allowed_services.includes(verified.capability_id));
  const invalid = signDshMcpToken({ ...principal, capability_id: "admin.shell" }, secret);
  const denied = await auth({ headers: { authorization: "Bearer " + invalid } });
  assert.equal(denied.allowed_services.includes(denied.capability_id), false);
});

test("kernel signing refuses caller-supplied wildcard or malformed capability grants", () => {
  const secret = randomBytes(32).toString("base64");
  const base = { tenant_id: "tenant-a", user_id: "member-a", roles: ["member"], allowed_services: [] };
  assert.throws(() => signDshMcpToken({ ...base, capability_id: "*" }, secret), /invalid trusted kernel principal/);
  assert.throws(() => signDshMcpToken({ ...base, capability_id: "bad\nclaim" }, secret), /invalid trusted kernel principal/);
});

test("MCP permits a member only the generic invoke tool for an exact granted capability", async () => {
  const secret = randomBytes(32).toString("base64");
  const auth = createDshMcpAuthenticator(secret);
  let calls = 0;
  registerTool({
    name: "invoke",
    inputSchema: { type: "object", properties: { capability_id: { type: "string" } } },
  }, async args => {
    calls++;
    return { content: [{ type: "text", text: args.capability_id }] };
  });
  registerTool({
    name: "build",
    inputSchema: { type: "object", properties: {} },
  }, async () => {
    calls++;
    return { content: [{ type: "text", text: "built" }] };
  });
  const server = createMcpServer({ authenticateRequest: auth, allowedOrigins: [] });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/mcp";
  async function call(name, args, capability = "calendar.read") {
    const token = signDshMcpToken({
      tenant_id: "tenant-a", user_id: "member-a", roles: ["member"],
      allowed_services: ["calendar.read"], capability_id: capability,
    }, secret);
    return fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
  }
  try {
    const allowed = await call("invoke", { capability_id: "calendar.read" });
    assert.equal((await allowed.json()).result.content[0].text, "calendar.read");
    const deniedCapability = await call("invoke", { capability_id: "admin.shell" });
    assert.equal((await deniedCapability.json()).error.code, -32003);
    const deniedTool = await call("build", {});
    assert.equal((await deniedTool.json()).error.code, -32003);
    assert.equal(calls, 1);
  } finally {
    await new Promise(resolve => server.close(error => error ? reject(error) : resolve()));
  }
});
