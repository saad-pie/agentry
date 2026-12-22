import test from "node:test";
import assert from "node:assert/strict";
import { canInstallDshPlugin } from "../src/runtime/installer.mjs";

test("shared DSH plugin installation requires an owner, admin or service principal", () => {
  assert.equal(canInstallDshPlugin({ roles: ["owner"] }), true);
  assert.equal(canInstallDshPlugin({ roles: ["admin"] }), true);
  assert.equal(canInstallDshPlugin({ roles: ["service"] }), true);
  assert.equal(canInstallDshPlugin({ roles: ["member"] }), false);
  assert.equal(canInstallDshPlugin({}), false);
  assert.equal(canInstallDshPlugin(null), false);
});
