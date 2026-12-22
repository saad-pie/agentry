import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createDshMcpAuthenticator, signDshMcpToken } from "../src/mcp/dsh_auth.mjs";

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
