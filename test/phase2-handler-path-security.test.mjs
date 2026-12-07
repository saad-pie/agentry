import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capabilityHandlerPath, assertHandlerPath } from "../src/handlers/synthesize/config.mjs";
import { assertExecutableHandlerPath } from "../src/invokers/handler_path.mjs";

test("synthesis and executable handler paths reject traversal and symlink escapes", t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-handler-path-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-handler-outside-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const config = { tenantId: "tenant-a", dir };
  const handler = capabilityHandlerPath({ config }, "../../outside/evil");
  writeFileSync(handler, "export default async () => ({ ok: true });");
  assert.equal(assertHandlerPath({ config }, handler), handler);
  assert.equal(assertExecutableHandlerPath(config, handler), handler);
  assert.throws(() => assertHandlerPath({ config }, join(outside, "evil.mjs")), error => error.code === "INVALID_REQUEST");
  const linked = join(dir, "agentry-synthesized", "handlers", "linked.mjs");
  const outsideFile = join(outside, "outside.mjs");
  writeFileSync(outsideFile, "export default null;");
  symlinkSync(outsideFile, linked);
  assert.throws(() => assertHandlerPath({ config }, linked), error => error.code === "INVALID_REQUEST");
  assert.throws(() => assertExecutableHandlerPath(config, linked), error => error.code === "NOT_FOUND");
});
