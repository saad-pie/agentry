import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TenantRuntimeRegistry } from "../src/runtime/tenant_registry.mjs";

test("all tenant runtimes share one catalogue root but retain separate runtime directories", async t => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-shared-registry-"));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const configs = [];
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      configs.push(config);
      return { async boot() {}, start() {}, stop() {}, deps: {} };
    },
  });
  await registry.forTenant("tenant-a");
  await registry.forTenant("tenant-b");
  assert.equal(configs.length, 2);
  assert.equal(configs[0].sharedCapabilitiesDir, configs[1].sharedCapabilitiesDir);
  assert.notEqual(configs[0].dir, configs[1].dir);
  assert.equal(existsSync(configs[0].sharedCapabilitiesDir), true);
  registry.close();
});
