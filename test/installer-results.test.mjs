import test from "node:test";
import assert from "node:assert/strict";
import { assertPackageInstallSucceeded } from "../src/runtime/installer.mjs";

test("package installer does not treat nonzero exit codes as success", () => {
  assert.equal(assertPackageInstallSucceeded("node.install", {
    ok: true, output: { result: { exit_code: 0, stdout: "ok" } },
  }, ["safe-package"]).exit_code, 0);
  assert.throws(
    () => assertPackageInstallSucceeded("node.install", {
      ok: true, output: { result: { exit_code: 1, stderr: "npm ERR! code ERESOLVE" } },
    }, ["bad-package"]),
    error => error.code === "PACKAGE_INSTALL_FAILED"
  );
  assert.throws(
    () => assertPackageInstallSucceeded("node.install", {
      ok: true, output: { result: { exit_code: 1, stderr: "connect ENETUNREACH registry.npmjs.org" } },
    }, ["network-package"]),
    error => error.code === "NETWORK_DISABLED"
  );
  assert.throws(
    () => assertPackageInstallSucceeded("python.install", {
      ok: false, error: { code: "UPSTREAM_TIMEOUT", message: "timeout" },
    }, ["pkg"]),
    error => error.code === "UPSTREAM_TIMEOUT"
  );
});
