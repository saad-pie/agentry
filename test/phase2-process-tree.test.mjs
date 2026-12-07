import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signalProcessTree } from "../src/kernel/process_tree.mjs";

test("signalProcessTree targets a detached process group and terminates descendants", {
  skip: process.platform === "win32",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-process-tree-"));
  const marker = join(dir, "descendant-stopped");
  const ready = join(dir, "descendant-ready");
  const grandchild = `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "ready"); process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "stopped"); process.exit(0); }); setInterval(() => {}, 1000);`;
  const parent = `const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", parent], { detached: true, stdio: "ignore" });
  try {
    const readyDeadline = Date.now() + 3000;
    while (!existsSync(ready) && Date.now() < readyDeadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(ready), true, "descendant should start before the process group is signalled");
    signalProcessTree(child, "SIGTERM");
    let exitTimer;
    await Promise.race([once(child, "exit"), new Promise((_, reject) => { exitTimer = setTimeout(() => reject(new Error("parent did not exit")), 3000); })]);
    clearTimeout(exitTimer);
    const deadline = Date.now() + 3000;
    while (!existsSync(marker) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(existsSync(marker), true, "descendant should receive SIGTERM");
  } finally {
    try { signalProcessTree(child, "SIGKILL"); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("persistent process restart policy is bounded", async () => {
  const { ProcStore } = await import("../src/kernel/procs.mjs");
  const store = new ProcStore();
  const sessions = {
    get: () => ({ env: {} }),
    resolvePath: () => process.cwd(),
  };
  const started = store.start(sessions, {
    session: "test",
    cmd: process.execPath,
    args: ["-e", "process.exit(1)"],
    restart: "always",
    max_restarts: 2,
    restart_delay_ms: 100,
  });
  const deadline = Date.now() + 5000;
  let status;
  do {
    await new Promise(resolve => setTimeout(resolve, 50));
    status = store.status(sessions, { session: "test", proc_id: started.proc_id });
  } while (status.state !== "restart_limit_reached" && Date.now() < deadline);
  assert.equal(status.state, "restart_limit_reached");
  assert.equal(status.restarts, 2);
});
