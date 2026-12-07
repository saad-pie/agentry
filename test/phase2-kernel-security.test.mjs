import test from "node:test";
import assert from "node:assert/strict";
import { assertKernelBindPolicy, isAuthorizedKernelRequest } from "../src/kernel/security.mjs";

test("remote kernel binding requires an explicit bearer token", () => {
  assert.doesNotThrow(() => assertKernelBindPolicy("127.0.0.1", ""));
  assert.doesNotThrow(() => assertKernelBindPolicy("localhost", ""));
  assert.throws(() => assertKernelBindPolicy("0.0.0.0", ""), /requires AGENTRY_KERNEL_AUTH_TOKEN/);
  assert.doesNotThrow(() => assertKernelBindPolicy("0.0.0.0", "kernel-secret"));
});

test("kernel bearer token comparison is exact", () => {
  assert.equal(isAuthorizedKernelRequest("Bearer kernel-secret", "kernel-secret"), true);
  assert.equal(isAuthorizedKernelRequest("Bearer wrong", "kernel-secret"), false);
  assert.equal(isAuthorizedKernelRequest(undefined, "kernel-secret"), false);
  assert.equal(isAuthorizedKernelRequest(undefined, ""), true);
});


test("kernel tenant token map resolves each bearer to its own tenant", async () => {
  const { parseKernelTenantTokens, resolveKernelTenant } = await import("../src/kernel/security.mjs");
  const tenants = parseKernelTenantTokens(JSON.stringify({
    "tenant-a": "token-a",
    "tenant-b": "token-b",
  }));
  assert.equal(resolveKernelTenant("Bearer token-a", { tenantTokens: tenants }), "tenant-a");
  assert.equal(resolveKernelTenant("Bearer token-b", { tenantTokens: tenants }), "tenant-b");
  assert.equal(resolveKernelTenant("Bearer unknown", { tenantTokens: tenants }), null);
  assert.equal(resolveKernelTenant(undefined, {}), "local");
  assert.equal(resolveKernelTenant("Bearer service", { authToken: "service", defaultTenantId: "single-tenant" }), "single-tenant");
});
