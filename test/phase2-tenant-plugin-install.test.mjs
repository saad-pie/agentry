import test from "node:test";
import assert from "node:assert/strict";
import { installDshPlugin } from "../src/runtime/dsh_plugin_installer.mjs";

test("DSH plugin installation is disabled in tenant-scoped runtimes", async () => {
  const result = await installDshPlugin({ spec: "example-plugin", tenant_id: "tenant-a" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "tenant_isolation_unavailable");
});

test("DSH plugin installation rejects invalid profile and flag-like specs", async () => {
  const profile = await installDshPlugin({ spec: "example-plugin", profile: "../../outside" });
  assert.equal(profile.ok, false);
  assert.equal(profile.reason, "invalid_profile");
  const spec = await installDshPlugin({ spec: "--help" });
  assert.equal(spec.ok, false);
  assert.equal(spec.reason, "invalid_spec");
});
