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
