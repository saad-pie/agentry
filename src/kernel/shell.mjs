// agentry/src/kernel/shell.mjs
//
// Shell primitives. Spawns a subprocess, streams stdout/stderr into
// a bounded buffer, and exposes read/write/kill. Processes are
// tracked per-session so the session's shell history can be listed
// and (later) killed on session expiry.

import { spawnSandboxed } from "./sandbox.mjs";
import { randomBytes } from "node:crypto";
import { buildSessionChildEnv, collectSecretValues, redactSensitiveText } from "./child_env.mjs";
import { signalProcessTree } from "./process_tree.mjs";
import { sessionOwnershipKey } from "./sessions.mjs";

const MAX_OUTPUT_BYTES = 1 * 1024 * 1024;  // 1 MB per stream per process
const MAX_CONCURRENT_PROCS = 8;
const MAX_TOTAL_CONCURRENT_PROCS = 128;
const MAX_SHELL_TIMEOUT_MS = 5 * 60 * 1000;

export class ShellStore {
  constructor() {
    this.processes = new Map();  // pid → { id, session, child, stdout, stderr, exit_code, done, started_at }
  }

  _sessionProcs(session, tenantId, userId = null) {
    return Array.from(this.processes.values()).filter(p => p.session === session
      && p.tenant_id === tenantId && (p.user_id || null) === userId);
  }

  activeSessionIds() {
    return new Set(Array.from(this.processes.values()).filter(p => !p.done).map(p => sessionOwnershipKey({ session: p.session, tenant_id: p.tenant_id, user_id: p.user_id })));
  }

  spawn(sessions, { session, cmd, args = [], cwd, env = {}, timeout_ms = 30000 }) {
    const s = sessions.get(session);
    if (!s) throw new Error(`unknown session: ${session}`);
    const live = this._sessionProcs(session, s.tenant_id || "local", s.user_id || null).filter(p => !p.done);
    const totalLive = Array.from(this.processes.values()).filter(p => !p.done);
    if (totalLive.length >= MAX_TOTAL_CONCURRENT_PROCS) {
      const e = new Error(`kernel shell process limit reached: ${totalLive.length} (max ${MAX_TOTAL_CONCURRENT_PROCS})`);
      e.code = "TOO_MANY_PROCS";
      throw e;
    }
    if (live.length >= MAX_CONCURRENT_PROCS) {
      const e = new Error(`too many concurrent processes in session: ${live.length} (max ${MAX_CONCURRENT_PROCS})`);
      e.code = "TOO_MANY_PROCS";
      throw e;
    }

    const absCwd = cwd ? sessions.resolvePath(session, cwd) : sessions.resolvePath(session, ".");
    const mergedEnv = buildSessionChildEnv({ sessionEnv: s.env, explicitEnv: env, sessionRoot: s.root });
    const secretValues = collectSecretValues(mergedEnv);

    const child = spawnSandboxed(cmd, args, {
      cwd: absCwd,
      env: mergedEnv,
      sessionRoot: s.root,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const id = `proc_${randomBytes(6).toString("hex")}`;
    const rec = {
      id,
      session,
      tenant_id: s.tenant_id || "local",
      user_id: s.user_id || null,
      cmd,
      args,
      cwd: absCwd,
      child,
      secretValues,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      exit_code: null,
      signal: null,
      done: false,
      started_at: Date.now(),
    };

    const append = (stream, chunk) => {
      const current = rec[stream];
      const next = Buffer.concat([current, chunk]);
      rec[stream] = next.length > MAX_OUTPUT_BYTES
        ? next.slice(next.length - MAX_OUTPUT_BYTES)
        : next;
    };

    child.stdout.on("data", c => append("stdout", c));
    child.stderr.on("data", c => append("stderr", c));
    child.on("exit", (code, signal) => {
      rec.exit_code = code;
      rec.signal = signal;
      rec.done = true;
      rec.finished_at = Date.now();
      if (rec.timeout) clearTimeout(rec.timeout);
      if (rec.killTimeout) clearTimeout(rec.killTimeout);
    });
    child.on("error", (e) => {
      append("stderr", Buffer.from(`\n[spawn error] ${e.message}\n`));
      rec.exit_code = -1;
      rec.done = true;
      rec.finished_at = Date.now();
      if (rec.timeout) clearTimeout(rec.timeout);
      if (rec.killTimeout) clearTimeout(rec.killTimeout);
    });

    const boundedTimeout = Math.max(1000, Math.min(MAX_SHELL_TIMEOUT_MS, Number(timeout_ms) || 30000));
    if (boundedTimeout > 0) {
      rec.timeout = setTimeout(() => {
        if (!rec.done) {
          signalProcessTree(rec.child, "SIGTERM");
          rec.killTimeout = setTimeout(() => signalProcessTree(rec.child, "SIGKILL"), 2000);
          if (typeof rec.killTimeout.unref === "function") rec.killTimeout.unref();
        }
      }, boundedTimeout);
    }

    this.processes.set(id, rec);
    return { pid: id, started_at: rec.started_at };
  }

  write(sessions, { session, pid, data }) {
    const ownerSession = sessions.get(session);
    const rec = this.processes.get(pid);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${pid}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    if (rec.done) {
      const e = new Error(`process already finished`);
      e.code = "ALREADY_DONE";
      throw e;
    }
    try {
      rec.child.stdin.write(String(data));
      return { ok: true, bytes_written: String(data).length };
    } catch (err) {
      const e = new Error(`write failed: ${err.message}`);
      e.code = "WRITE_FAILED";
      throw e;
    }
  }

  read(sessions, { session, pid, wait_ms = 0 }) {
    const ownerSession = sessions.get(session);
    const rec = this.processes.get(pid);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${pid}`);
      e.code = "NOT_FOUND";
      throw e;
    }

    if (wait_ms > 0 && !rec.done) {
      const deadline = Date.now() + Math.min(wait_ms, 30000);
      return new Promise(resolve => {
        const check = () => {
          if (rec.done || Date.now() >= deadline) {
            resolve(this._snapshot(rec));
          } else {
            setTimeout(check, 50);
          }
        };
        check();
      });
    }

    return this._snapshot(rec);
  }

  _snapshot(rec) {
    // Consume the buffers on read so the caller gets new output only.
    const stdout = redactSensitiveText(rec.stdout.toString("utf8"), rec.secretValues);
    const stderr = redactSensitiveText(rec.stderr.toString("utf8"), rec.secretValues);
    rec.stdout = Buffer.alloc(0);
    rec.stderr = Buffer.alloc(0);
    return {
      stdout,
      stderr,
      exit_code: rec.exit_code,
      done: rec.done,
      started_at: rec.started_at,
      finished_at: rec.finished_at || null,
      ms: (rec.finished_at || Date.now()) - rec.started_at,
    };
  }

  kill(sessions, { session, pid, signal = "SIGTERM" }) {
    const ownerSession = sessions.get(session);
    const rec = this.processes.get(pid);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${pid}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    if (rec.done) return { ok: true, already_done: true };
    try {
      signalProcessTree(rec.child, signal);
      return { ok: true };
    } catch (err) {
      const e = new Error(`kill failed: ${err.message}`);
      e.code = "KILL_FAILED";
      throw e;
    }
  }

  list(sessions, { session }) {
    const ownerSession = sessions.get(session);
    if (!ownerSession) {
      const e = new Error(`unknown session: ${session}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    return {
      processes: this._sessionProcs(session, ownerSession.tenant_id || "local", ownerSession.user_id || null).map(p => ({
        pid: p.id,
        cmd: p.cmd,
        args: p.args,
        cwd: p.cwd,
        done: p.done,
        exit_code: p.exit_code,
        started_at: p.started_at,
        finished_at: p.finished_at || null,
      })),
    };
  }

  async shutdown({ graceMs = 1500 } = {}) {
    const active = Array.from(this.processes.values()).filter(rec => !rec.done);
    for (const rec of active) {
      if (rec.timeout) clearTimeout(rec.timeout);
      signalProcessTree(rec.child, "SIGTERM");
    }
    const deadline = Date.now() + Math.max(100, Math.min(10_000, Number(graceMs) || 1500));
    while (active.some(rec => !rec.done) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    for (const rec of active) {
      if (!rec.done) signalProcessTree(rec.child, "SIGKILL");
    }
    const killDeadline = Date.now() + 500;
    while (active.some(rec => !rec.done) && Date.now() < killDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return { terminated: active.filter(rec => rec.done).length, remaining: active.filter(rec => !rec.done).length };
  }

  reap(now = Date.now()) {
    // Kill any process alive longer than 10 minutes. Called periodically
    // by the server to bound total resource use.
    const LIMIT_MS = 10 * 60 * 1000;
    for (const rec of this.processes.values()) {
      if (!rec.done && (now - rec.started_at) > LIMIT_MS) {
        signalProcessTree(rec.child, "SIGTERM");
        rec.killTimeout = setTimeout(() => signalProcessTree(rec.child, "SIGKILL"), 2000);
        if (typeof rec.killTimeout.unref === "function") rec.killTimeout.unref();
      }
    }
  }
}
