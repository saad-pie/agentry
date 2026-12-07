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
  const grandchild = `process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "stopped"); process.exit(0); }); setInterval(() => {}, 1000);`;
  const parent = `const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", parent], { detached: true, stdio: "ignore" });
  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    signalProcessTree(child, "SIGTERM");
    await Promise.race([once(child, "exit"), new Promise((_, reject) => setTimeout(() => reject(new Error("parent did not exit")), 3000))]);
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
