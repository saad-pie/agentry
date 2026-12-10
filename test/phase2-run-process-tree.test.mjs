import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcessTree } from "../src/kernel/run_process_tree.mjs";

test("runProcessTree timeout terminates descendants in the process group", {
  skip: process.platform === "win32",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-run-tree-"));
  const ready = join(dir, "ready");
  const stopped = join(dir, "stopped");
  const grandchild = `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "ready"); process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(stopped)}, "stopped"); process.exit(0); }); setInterval(() => {}, 1000);`;
  const parent = `const {spawn}=require("node:child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], {stdio:"ignore"}); setInterval(() => {}, 1000);`;
  try {
    const resultPromise = runProcessTree(process.execPath, ["-e", parent], { timeout: 5000, graceMs: 500, maxOutputBytes: 4096 });
    const deadline = Date.now() + 8000;
    while (!existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(existsSync(ready), true, "descendant should start before timeout");
    const result = await resultPromise;
    assert.equal(result.timed_out, true);

    // The direct child can close before a descendant finishes its synchronous
    // signal handler. Observe the descendant independently of the parent close.
    const stopDeadline = Date.now() + 1500;
    while (!existsSync(stopped) && Date.now() < stopDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(existsSync(stopped), true, "descendant should receive the group termination signal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runProcessTree reports bounded output", async () => {
  const result = await runProcessTree(process.execPath, ["-e", "process.stdout.write('x'.repeat(10000))"], {
    timeout: 5000,
    maxOutputBytes: 1024,
    graceMs: 100,
  });
  assert.equal(result.output_limited, true);
  assert.ok(Buffer.byteLength(result.stdout) <= 1024);
});
