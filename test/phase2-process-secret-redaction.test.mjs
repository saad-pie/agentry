import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { ProcStore } from "../src/kernel/procs.mjs";
import { ShellStore } from "../src/kernel/shell.mjs";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test("persistent process logs redact explicit API tokens", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-proc-redact-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root }).forTenant("tenant-a");
  sessions.create({ id: "proc-redact" });
  const store = new ProcStore();
  const secret = "phase2-api-token-secret";
  const started = store.start(sessions, {
    session: "proc-redact",
    cmd: process.execPath,
    args: ["-e", "const s=process.env.API_TOKEN; process.stdout.write(s.slice(0,7)); setTimeout(()=>process.stdout.write(s.slice(7)),10)"],
    env: { API_TOKEN: secret },
  });
  const rec = store.procs.get(started.proc_id);
  const deadline = Date.now() + 3000;
  while (rec.state !== "exited" && Date.now() < deadline) await wait(20);
  const output = store.logs(sessions, { session: "proc-redact", proc_id: started.proc_id }).lines.join("\n");
  assert.ok(output.includes("[REDACTED]"));
  assert.equal(output.includes(secret), false);
});

test("shell read output redacts explicit passwords and bearer tokens", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shell-redact-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root }).forTenant("tenant-a");
  sessions.create({ id: "shell-redact" });
  const store = new ShellStore();
  const secret = "phase2-shell-password-secret";
  const started = store.spawn(sessions, {
    session: "shell-redact",
    cmd: process.execPath,
    args: ["-e", "process.stdout.write(process.env.SERVICE_PASSWORD)"],
    env: { SERVICE_PASSWORD: secret },
  });
  const rec = store.processes.get(started.pid);
  const deadline = Date.now() + 3000;
  while (!rec?.done && Date.now() < deadline) await wait(20);
  assert.equal(rec?.done, true, "shell process should finish before its output is inspected");
  const snapshot = store.read(sessions, { session: "shell-redact", pid: started.pid });
  assert.ok(snapshot.stdout.includes("[REDACTED]"));
  assert.equal(snapshot.stdout.includes(secret), false);
});
