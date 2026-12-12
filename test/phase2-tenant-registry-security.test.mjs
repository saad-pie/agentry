import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TenantRuntimeRegistry } from "../src/runtime/tenant_registry.mjs";

test("tenant runtime registry rejects a tenant directory symlink", async t => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-tenant-registry-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-tenant-outside-"));
  t.after(() => { rmSync(baseDir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const tenantId = "tenant-a";
  const digest = createHash("sha256").update(tenantId).digest("hex");
  const tenantsRoot = join(baseDir, "tenants");
  mkdirSync(tenantsRoot, { recursive: true });
  symlinkSync(outside, join(tenantsRoot, digest), "dir");
  const registry = new TenantRuntimeRegistry({ baseDir, startRuntime: false, runtimeFactory: () => ({ async boot(){}, start(){}, stop(){}, deps:{} }) });
  await assert.rejects(() => registry.forTenant(tenantId), /symbolic link/);
  registry.close();
});


test("tenant registry stops a runtime whose boot fails", async t => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-tenant-boot-fail-"));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  let stopped = 0;
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: () => ({
      async boot() { throw new Error("boot failed"); },
      start() {},
      stop() { stopped++; },
      deps: {},
    }),
  });
  await assert.rejects(() => registry.forTenant("tenant-fail"), /boot failed/);
  assert.equal(stopped, 1);
  registry.close();
});


test("forPrincipal creates stable, separate user runtimes and preserves verified identity", async t => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-principal-runtime-"));
  const sharedDir = mkdtempSync(join(tmpdir(), "agentry-shared-capabilities-"));
  t.after(() => { rmSync(baseDir, { recursive: true, force: true }); rmSync(sharedDir, { recursive: true, force: true }); });
  const registry = new TenantRuntimeRegistry({
    baseDir,
    sharedCapabilitiesDir: sharedDir,
    startRuntime: false,
    runtimeFactory: config => ({
      config,
      deps: {},
      async boot() {},
      start() {},
      stop() {},
      async invoke(capabilityId, input, context) {
        return { ok: true, output: { capabilityId, user_id: context.user_id, tenant: context.tenant } };
      },
    }),
  });
  t.after(() => registry.close());

  const principalA = { tenant_id: "agentry", user_id: "user-a", roles: ["member"], request_id: "req-a" };
  const principalB = { tenant_id: "agentry", user_id: "user-b", roles: ["member"], request_id: "req-b" };
  const a = await registry.forPrincipal(principalA);
  const b = await registry.forPrincipal(principalB);
  const aAgain = await registry.forPrincipal(principalA);

  assert.notEqual(a.runtime, b.runtime);
  assert.equal(a.runtime, aAgain.runtime);
  assert.notEqual(a.runtime.config.dir, b.runtime.config.dir);
  assert.equal(a.runtime.config.userId, "user-a");
  assert.equal(b.runtime.config.userId, "user-b");
  assert.equal(a.runtime.config.sharedCapabilitiesDir, sharedDir);
  assert.equal(b.runtime.config.sharedCapabilitiesDir, sharedDir);

  const result = await a.invoke("test.capability", {}, { by: "mcp.test" });
  assert.equal(result.output.user_id, "user-a");
  assert.equal(result.output.tenant, "agentry");
});
