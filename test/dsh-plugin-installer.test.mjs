import test from "node:test";
import assert from "node:assert/strict";
import { installDshPlugin } from "../src/runtime/dsh_plugin_installer.mjs";

test("DSH plugin installer fails closed rather than executing package scripts in the host", async () => {
  const result = await installDshPlugin({ profile: "headless", spec: "@example/plugin" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "PLUGIN_INSTALL_ISOLATION_UNAVAILABLE");
});

test("DSH plugin installer rejects malformed profile and plugin specs", async () => {
  const badProfile = await installDshPlugin({ profile: "../outside", spec: "@example/plugin" });
  assert.equal(badProfile.reason, "CONFIG_INVALID");
  const badSpec = await installDshPlugin({ profile: "headless", spec: " ".repeat(513) });
  assert.equal(badSpec.reason, "INVALID_SPEC");
});
