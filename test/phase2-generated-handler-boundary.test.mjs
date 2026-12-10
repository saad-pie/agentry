import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { invoke } from "../src/invoke.mjs";

function makeDeps(capability, dir) {
  const events = { emit() {} };
  const graph = {
    getCapability(id) { return id === capability.id ? capability : null; },
  };
  return { graph, events, config: { dir } };
}

test("generated JavaScript handlers fail closed even for trusted local invocations", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-generated-boundary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capability = {
    id: "generated.echo",
    source: "generated",
    invoked_via: "invoker.in_process_js",
    handler: "generated.echo",
  };
  const result = await invoke(makeDeps(capability, dir), capability.id, { value: "hello" });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "forbidden");
  assert.match(result.error.message, /OS\/container sandbox/);
});

test("handler files under the generated-handler root cannot fall through to in-process execution", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-generated-path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capability = {
    id: "generated.by-path",
    handler_file: join(dir, "agentry-synthesized", "handlers", "generated-by-path.mjs"),
    invoked_via: "invoker.in_process_js",
  };
  const result = await invoke(makeDeps(capability, dir), capability.id, {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "forbidden");
  assert.match(result.error.message, /OS\/container sandbox/);
});

test("DSH-verified dynamic handler files cannot bypass the boundary by using an external path", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-dsh-handler-boundary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capability = {
    id: "generated.dsh-verified",
    source: "dsh_synth:verified",
    handler_file: join(dir, "outside-generated-root", "handler.mjs"),
    invoked_via: "invoker.in_process_js",
  };
  const result = await invoke(makeDeps(capability, dir), capability.id, {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "forbidden");
  assert.match(result.error.message, /OS\/container sandbox/);
});

test("unlabelled dynamic handler files outside the built-in source tree fail closed", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-unlabelled-handler-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capability = {
    id: "generated.unlabelled",
    handler_file: join(dir, "generated", "handler.mjs"),
    invoked_via: "invoker.in_process_js",
  };
  const result = await invoke(makeDeps(capability, dir), capability.id, {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "forbidden");
});


test("a symlink inside the built-in handler directory cannot redirect trust outside it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-handler-symlink-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outside = join(dir, "outside-handler.mjs");
  const link = join(fileURLToPath(new URL("../src/handlers/", import.meta.url)), ".p0-test-handler-link.mjs");
  const { writeFileSync, symlinkSync, unlinkSync } = await import("node:fs");
  writeFileSync(outside, "export default () => 'untrusted';");
  try {
    symlinkSync(outside, link);
    const capability = {
      id: "generated.symlinked-builtin",
      handler_file: link,
      invoked_via: "invoker.in_process_js",
    };
    const result = await invoke(makeDeps(capability, dir), capability.id, {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "forbidden");
  } finally {
    try { unlinkSync(link); } catch {}
  }
});

test("built-in capabilities are not rejected by the generated-handler boundary", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-builtin-boundary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capability = {
    id: "agentry.check",
    source: "hand-written:reportlab",
    handler_file: fileURLToPath(new URL("../src/handlers/pdf.render.mjs", import.meta.url)),
    invoked_via: "not-registered",
  };
  const result = await invoke(makeDeps(capability, dir), capability.id, {});
  assert.equal(result.ok, false);
  assert.notEqual(result.error.code, "forbidden");
});

test("direct handler loading refuses generated code before module evaluation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-direct-handler-load-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { writeFileSync, existsSync } = await import("node:fs");
  const generated = join(dir, "generated.mjs");
  const marker = join(dir, "module-was-evaluated");
  writeFileSync(generated, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "executed"); export default () => "unsafe";`);
  const { loadHandlerFromFile } = await import("../src/invokers/in_process_js.mjs");
  await assert.rejects(loadHandlerFromFile("generated.direct", generated, { dir, tenantId: "tenant-a" }), /OS\/container sandbox/);
  assert.equal(existsSync(marker), false);
});
