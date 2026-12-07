import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { ProcStore } from "../src/kernel/procs.mjs";

test("persistent process logs are bounded by line count and byte size", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-proc-logs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root }).forTenant("tenant-a");
  sessions.create({ id: "logs" });
  const store = new ProcStore();
  const started = store.start(sessions, {
    session: "logs",
    cmd: process.execPath,
    args: ["-e", "process.stdout.write('x'.repeat(2_000_000)); setInterval(() => {}, 1000)"],
  });
  try {
    const rec = store.procs.get(started.proc_id);
    const deadline = Date.now() + 3000;
    while (rec.logBytes === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(rec.logBytes > 0);
    assert.ok(rec.logBytes <= 1024 * 1024);
    assert.ok(rec.logs.length <= 5000);
  } finally {
    store.stop(sessions, { session: "logs", proc_id: started.proc_id });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
});
