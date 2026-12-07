import test from "node:test";
import assert from "node:assert/strict";
import { normalizePrincipal } from "../src/mcp/principal.mjs";

test("normalizes an authenticated principal and generates a request ID", () => {
  const principal = normalizePrincipal({ tenant_id: " tenant-a ", user_id: " user-1 ", roles: ["member"] });
  assert.equal(principal.tenant_id, "tenant-a");
  assert.equal(principal.user_id, "user-1");
  assert.deepEqual(principal.roles, ["member"]);
  assert.match(principal.request_id, /^[a-f0-9]{24}$/);
  assert.equal(Object.isFrozen(principal), true);
  assert.equal(Object.isFrozen(principal.roles), true);
});

test("rejects missing or unsafe principal identity", () => {
  assert.throws(() => normalizePrincipal(null), /authenticated principal is required/);
  assert.throws(() => normalizePrincipal({ tenant_id: "tenant-a" }), /user_id/);
  assert.throws(() => normalizePrincipal({ tenant_id: "bad\\nvalue", user_id: "user-1" }), /tenant_id/);
});

test("preserves an explicitly supplied request ID", () => {
  const principal = normalizePrincipal({ tenant_id: "tenant-a", user_id: "user-1", request_id: "req-123" });
  assert.equal(principal.request_id, "req-123");
});
