import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, linkSync, lstatSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderHandlerFromPlan, withWorkerCapabilityGrants } from "../src/handlers/agentry.build_from_plan.mjs";
import { readPrivateFile, writePrivateFile } from "../src/util/private_file.mjs";

test("build_from_plan renders worker-compatible handlers without host installer imports", () => {
  const source = renderHandlerFromPlan({
    capability: {
      id: "candidate.one", kind: "tool",
      accepts: {}, produces: { result: { type: "string" } },
      requires: { npm: ["left-pad"], capability: ["helper.one"] },
    },
    plan: [{ step: 1, verb: "emit", code: 'console.log(JSON.stringify({result:"ok"}));' }],
    glue: { pre_invoke: { lookup: { capability: "helper.two" } } },
    kernel_language: "node",
  });
  assert.doesNotMatch(source, /prepareSession|INSTALLER_PATH|node_modules\/agentry\/src\/runtime/);
  assert.match(source, /"agentry\.os"/);
  assert.match(source, /"helper\.one"/);
  assert.match(source, /"helper\.two"/);
  assert.match(source, /ctx\.invoke\("agentry\.os"/);
});

test("generated plan artifact writes replace symlinks instead of following them", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-build-write-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-build-outside-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const victim = join(outside, "victim.txt");
  const link = join(root, "handler.mjs");
  writeFileSync(victim, "keep-me");
  symlinkSync(victim, link);
  writePrivateFile(link, "export default async () => ({ output: true });");
  assert.equal(readFileSync(victim, "utf8"), "keep-me");
  assert.equal(lstatSync(link).isSymbolicLink(), false);
  assert.equal(lstatSync(link).mode & 0o777, 0o600);
});

test("generated plan artifact writes reject symlinked parent directories", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-build-write-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-build-outside-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const alias = join(root, "alias");
  symlinkSync(outside, alias);
  assert.throws(
    () => writePrivateFile(join(alias, "candidate.json"), "{}"),
    error => error.code === "STORAGE_PATH_INVALID"
  );
});

test("build_from_plan persists transitive worker grants for seed and runtime", () => {
  const requires = withWorkerCapabilityGrants(
    { npm: ["left-pad"], capability: ["helper.one"] },
    { pre_invoke: { lookup: { capability: "helper.two" } } }
  );
  assert.deepEqual(requires.capability.sort(), ["agentry.os", "helper.one", "helper.two"]);
  assert.deepEqual(requires.npm, ["left-pad"]);
});

test("private writer enforces an explicit storage root", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-private-root-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-private-outside-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const escapedParent = join(outside, "must-not-be-created");
  assert.throws(
    () => writePrivateFile(join(escapedParent, "escape.json"), "{}", { rootDirectory: root }),
    error => error.code === "STORAGE_PATH_DENIED"
  );
  assert.equal(existsSync(escapedParent), false);
});

test("private reader accepts only bounded regular files under the configured root", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-private-read-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-private-outside-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const good = join(root, "good.json");
  const external = join(outside, "external.json");
  const link = join(root, "link.json");
  const hardlink = join(root, "hardlink.json");
  writePrivateFile(good, '{"ok":true}', { rootDirectory: root });
  writeFileSync(external, '{"secret":true}');
  symlinkSync(external, link);
  linkSync(good, hardlink);
  assert.equal(readPrivateFile(good, { rootDirectory: root }), '{"ok":true}');
  assert.throws(() => readPrivateFile(external, { rootDirectory: root }), error => error.code === "STORAGE_PATH_DENIED");
  assert.throws(() => readPrivateFile(link, { rootDirectory: root }), error => error.code === "FILE_READ_FAILED");
  assert.throws(() => readPrivateFile(good, { rootDirectory: root, maxBytes: 2 }), error => error.code === "FILE_READ_FAILED");
  assert.throws(() => readPrivateFile(hardlink, { rootDirectory: root }), error => error.code === "FILE_READ_FAILED");
});
