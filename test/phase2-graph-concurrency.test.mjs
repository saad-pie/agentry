import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CapabilityGraph } from "../src/graph.mjs";

test("CapabilityGraph serializes cross-process read-modify-write updates", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-concurrent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(join(process.cwd(), "src/graph.mjs")).href;
  const childCode = `
    const { CapabilityGraph } = await import(${JSON.stringify(moduleUrl)});
    const graph = new CapabilityGraph({ dir: process.env.TEST_GRAPH_DIR });
    for (let i = 0; i < 50; i++) {
      graph.putCapability({ id: "shared", kind: "tool", [process.env.TEST_FIELD]: i });
    }
  `;
  const runChild = field => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_GRAPH_DIR: dir, TEST_FIELD: field },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr || "graph writer failed: " + code)));
  });
  await Promise.all([runChild("writer_a"), runChild("writer_b")]);
  const graph = new CapabilityGraph({ dir });
  const capability = graph.getCapability("shared");
  assert.equal(capability.version, 100);
  assert.equal(capability.writer_a, 49);
  assert.equal(capability.writer_b, 49);
});
