import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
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
    config: { dir: tenantDir, sharedCapabilitiesDir: sharedDir, tenantId: "tenant-a", userId: "alice" },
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
  const config = { dir: tenantDir, sharedCapabilitiesDir: join(root, "shared"), tenantId: "tenant-a", userId: "alice" };
  assert.equal(publishPromotedCapability({
    config, capability: { id: "tool.unsafe", tier: "ephemeral" }, handlerPath,
  }).reason, "promotion_not_verified");
  assert.equal(publishPromotedCapability({
    config,
    capability: { id: "tool.unsafe", kind: "tool", tier: "durable", promoted_at: 200, trial_passed_at: 100, invoked_via: "invoker.in_process_js" },
    handlerPath,
  }).reason, "possible_embedded_secret");
});


test("a different tenant or user cannot replace an existing shared capability ID", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-conflict-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sharedDir = join(root, "shared");
  const publish = (tenantId, userId, source, promotedAt) => {
    const dir = join(root, tenantId, userId);
    const handlerDir = join(dir, "agentry-synthesized", "handlers");
    mkdirSync(handlerDir, { recursive: true });
    const handlerPath = join(handlerDir, "tool.mjs");
    writeFileSync(handlerPath, source);
    return publishPromotedCapability({
      config: { dir, sharedCapabilitiesDir: sharedDir, tenantId, userId },
      capability: {
        id: "tool.globally-named", kind: "tool", tier: "durable",
        promoted_at: promotedAt, trial_passed_at: promotedAt - 1,
        invoked_via: "invoker.in_process_js",
      },
      handlerPath,
    });
  };
  const firstSource = "export default async function handler() { return { output: { owner: 'alice' } }; }";
  const secondSource = "export default async function handler() { return { output: { owner: 'bob' } }; }";
  assert.equal(publish("tenant-a", "alice", firstSource, 200).published, true);
  assert.deepEqual(
    { published: publish("tenant-b", "bob", secondSource, 300).published, reason: publish("tenant-b", "bob", secondSource, 301).reason },
    { published: false, reason: "shared_id_conflict" },
  );
  const shared = new CapabilityGraph({ dir: sharedDir }).getCapability("tool.globally-named");
  assert.equal(shared.published_by_tenant, "tenant-a");
  assert.equal(shared.published_by_user, "alice");
  assert.equal(readFileSync(shared.handler_file, "utf8"), firstSource);
  assert.deepEqual(
    readdirSync(join(sharedDir, "handlers")).filter(name => name.endsWith(".mjs")),
    [shared.handler_file.split("/").at(-1)],
    "a rejected publisher must not leave an orphan shared handler artifact",
  );
});

test("shared publication requires a verified tenant and user publisher identity", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-no-identity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "tenant");
  const handlerDir = join(dir, "agentry-synthesized", "handlers");
  mkdirSync(handlerDir, { recursive: true });
  const handlerPath = join(handlerDir, "tool.mjs");
  writeFileSync(handlerPath, "export default async function handler() { return { output: true }; }");
  const result = publishPromotedCapability({
    config: { dir, sharedCapabilitiesDir: join(root, "shared") },
    capability: { id: "tool.no-identity", kind: "tool", tier: "durable", promoted_at: 2, trial_passed_at: 1, invoked_via: "invoker.in_process_js" },
    handlerPath,
  });
  assert.equal(result.reason, "publisher_identity_missing");
  assert.equal(existsSync(join(root, "shared")), false, "missing publisher identity must not create shared catalogue files");
});


test("concurrent publishers cannot take over the same shared capability ID", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sharedDir = join(root, "shared");
  const moduleUrl = pathToFileURL(join(process.cwd(), "src/runtime/shared_catalogue.mjs")).href;
  const childCode = `
    const { publishPromotedCapability } = await import(${JSON.stringify(moduleUrl)});
    const input = JSON.parse(process.env.TEST_PUBLISH_INPUT);
    const result = publishPromotedCapability(input);
    process.stdout.write(JSON.stringify(result));
  `;
  const makeInput = (tenantId, userId, marker, promotedAt) => {
    const dir = join(root, tenantId, userId);
    const handlersDir = join(dir, "agentry-synthesized", "handlers");
    mkdirSync(handlersDir, { recursive: true });
    const handlerPath = join(handlersDir, "handler.mjs");
    writeFileSync(handlerPath, `export default async function handler() { return { output: { marker: '${marker}' } }; }`);
    return {
      config: { dir, sharedCapabilitiesDir: sharedDir, tenantId, userId },
      capability: {
        id: "tool.concurrent-global-id", kind: "tool", tier: "durable",
        promoted_at: promotedAt, trial_passed_at: promotedAt - 1,
        invoked_via: "invoker.in_process_js",
      },
      handlerPath,
    };
  };
  const inputs = [
    makeInput("tenant-a", "alice", "alice", 200),
    makeInput("tenant-b", "bob", "bob", 300),
  ];
  const run = input => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_PUBLISH_INPUT: JSON.stringify(input) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => {
      if (code !== 0) return reject(new Error(stderr || "publisher exited: " + code));
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
  const results = await Promise.all(inputs.map(run));
  assert.equal(results.filter(result => result.published === true).length, 1);
  assert.equal(results.filter(result => result.reason === "shared_id_conflict").length, 1);
  const shared = new CapabilityGraph({ dir: sharedDir }).getCapability("tool.concurrent-global-id");
  assert.ok(["tenant-a", "tenant-b"].includes(shared.published_by_tenant));
  assert.ok(["alice", "bob"].includes(shared.published_by_user));
});
