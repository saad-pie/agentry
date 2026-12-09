import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishPromotedCapability } from "../src/runtime/shared_catalogue.mjs";
import { CapabilityGraph } from "../src/graph.mjs";
import { assertExecutableHandlerPath } from "../src/invokers/handler_path.mjs";

test("a promoted and trial-passed handler is published to the shared catalogue", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tenantDir = join(root, "tenant");
  const handlersDir = join(tenantDir, "agentry-synthesized", "handlers");
  const sharedDir = join(root, "shared-capabilities");
  mkdirSync(handlersDir, { recursive: true });
  const handlerPath = join(handlersDir, "tool.mjs");
  writeFileSync(handlerPath, "export default async function handler() { return { output: { ok: true } }; }");
  const result = publishPromotedCapability({
    config: { dir: tenantDir, sharedCapabilitiesDir: sharedDir },
    capability: {
      id: "tool.example", kind: "tool", tier: "durable",
      promoted_at: 200, trial_passed_at: 100,
      invoked_via: "invoker.in_process_js", accepts: {}, produces: {},
    },
    handlerPath,
  });
  assert.equal(result.published, true);
  const tenantGraph = new CapabilityGraph({ dir: join(root, "tenant-runtime"), sharedDir });
  const shared = tenantGraph.getCapability("tool.example");
  assert.equal(shared.shared, true);
  assert.equal(shared.tier, "shared");
  assert.equal(readFileSync(shared.handler_file, "utf8").includes("export default"), true);
  assert.equal(
    assertExecutableHandlerPath(
      { tenantId: "tenant-a", dir: tenantDir, sharedCapabilitiesDir: sharedDir },
      shared.handler_file,
    ),
    shared.handler_file,
  );
});

test("unverified and secret-bearing handlers are not published", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-reject-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tenantDir = join(root, "tenant");
  const handlersDir = join(tenantDir, "agentry-synthesized", "handlers");
  mkdirSync(handlersDir, { recursive: true });
  const handlerPath = join(handlersDir, "unsafe.mjs");
  writeFileSync(handlerPath, 'export const api_key = "sk-abcdefghijklmnopqrstuvwxyz123456";');
  const config = { dir: tenantDir, sharedCapabilitiesDir: join(root, "shared") };
  assert.equal(publishPromotedCapability({
    config, capability: { id: "tool.unsafe", tier: "ephemeral" }, handlerPath,
  }).reason, "promotion_not_verified");
  assert.equal(publishPromotedCapability({
    config,
    capability: { id: "tool.unsafe", kind: "tool", tier: "durable", promoted_at: 200, trial_passed_at: 100, invoked_via: "invoker.in_process_js" },
    handlerPath,
  }).reason, "possible_embedded_secret");
});
