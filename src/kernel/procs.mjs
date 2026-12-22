// agentry/src/kernel/procs.mjs
//
// Long-running process supervisor. Unlike shell.spawn (which is
// fire-and-forget with a timeout), procs.start launches a persistent
// process that lives until explicitly stopped. Logs are retained and
// streamed on demand. Restart policies supported.

import { spawnSandboxed } from "./sandbox.mjs";
import { randomBytes } from "node:crypto";
import { buildSessionChildEnv, collectSecretValues, redactSensitiveText } from "./child_env.mjs";
import { signalProcessTree } from "./process_tree.mjs";
import { sessionOwnershipKey } from "./sessions.mjs";

const MAX_LOG_LINES = 5000;
const MAX_LOG_BYTES = 1 * 1024 * 1024;
const MAX_LOG_LINE_BYTES = 8192;
const MAX_PROCS_PER_SESSION = 4;
const MAX_TOTAL_PROCS = 64;

export class ProcStore {
  constructor() {
    this.procs = new Map();   // proc_id → record
  }

  _sessionProcs(session, tenantId, userId = null) {
    return Array.from(this.procs.values()).filter(p => p.session === session
      && p.tenant_id === tenantId && (p.user_id || null) === userId);
  }

  activeSessionIds() {
    return new Set(Array.from(this.procs.values())
      .filter(p => ["starting", "running", "restarting", "stopping"].includes(p.state))
      .map(p => sessionOwnershipKey({ session: p.session, tenant_id: p.tenant_id, user_id: p.user_id })));
  }

  async shutdown({ graceMs = 1500 } = {}) {
    const active = Array.from(this.procs.values()).filter(rec => !["exited", "errored", "restart_limit_reached"].includes(rec.state));
    for (const rec of active) {
      rec.restart = "no";
      if (rec.restartTimer) clearTimeout(rec.restartTimer);
      rec.restartTimer = null;
      rec.state = "stopping";
      if (rec.child) signalProcessTree(rec.child, "SIGTERM");
    }
    const deadline = Date.now() + Math.max(100, Math.min(10_000, Number(graceMs) || 1500));
    const finished = rec => ["exited", "errored", "restart_limit_reached"].includes(rec.state);
    while (active.some(rec => !finished(rec)) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    for (const rec of active) if (!finished(rec) && rec.child) signalProcessTree(rec.child, "SIGKILL");
    const killDeadline = Date.now() + 500;
    while (active.some(rec => !finished(rec)) && Date.now() < killDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return { terminated: active.filter(finished).length, remaining: active.filter(rec => !finished(rec)).length };
  }

  reap(now = Date.now()) {
    const limitMs = 10 * 60 * 1000;
    for (const rec of this.procs.values()) {
      if (!["starting", "running", "restarting"].includes(rec.state)) continue;
      if (now - rec.started_at <= limitMs) continue;
      rec.restart = "no";
      if (rec.restartTimer) clearTimeout(rec.restartTimer);
      rec.restartTimer = null;
      rec.state = "stopping";
      signalProcessTree(rec.child, "SIGTERM");
      rec.killTimeout = setTimeout(() => signalProcessTree(rec.child, "SIGKILL"), 2000);
      if (typeof rec.killTimeout.unref === "function") rec.killTimeout.unref();
    }
  }

  start(sessions, { session, name, cmd, args = [], cwd, env = {}, restart = "no", max_restarts = 5, restart_delay_ms = 1000 } = {}) {
    const s = sessions.get(session);
    if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
    if (!cmd) { const e = new Error("proc.start requires 'cmd'"); e.code = "INVALID_REQUEST"; throw e; }
    const live = this._sessionProcs(session, s.tenant_id || "local", s.user_id || null)
      .filter(p => ["starting", "running", "restarting", "stopping"].includes(p.state));
    const totalLive = Array.from(this.procs.values())
      .filter(p => ["starting", "running", "restarting", "stopping"].includes(p.state));
    if (totalLive.length >= MAX_TOTAL_PROCS) {
      const e = new Error(`kernel process limit reached: ${totalLive.length} (max ${MAX_TOTAL_PROCS})`);
      e.code = "TOO_MANY_PROCS";
      throw e;
    }
    if (live.length >= MAX_PROCS_PER_SESSION) {
      const e = new Error(`too many live processes in session: ${live.length} (max ${MAX_PROCS_PER_SESSION})`);
      e.code = "TOO_MANY_PROCS";
      throw e;
    }

    const id = `proc_${randomBytes(6).toString("hex")}`;
    const absCwd = cwd ? sessions.resolvePath(session, cwd) : sessions.resolvePath(session, ".");
    const mergedEnv = buildSessionChildEnv({ sessionEnv: s.env, explicitEnv: env, sessionRoot: s.root });
    const secretValues = collectSecretValues(mergedEnv);

    const rec = {
      id, session, tenant_id: s.tenant_id || "local", user_id: s.user_id || null, name: name || cmd,
      cmd, args, cwd: absCwd, env: mergedEnv, session_root: s.root, secretValues,
      restart,
      max_restarts: Math.max(0, Math.min(50, Number(max_restarts) || 0)),
      restart_delay_ms: Math.max(100, Math.min(30000, Number(restart_delay_ms) || 1000)),
      restartTimer: null,
      killTimeout: null,
      logs: [],
      logBytes: 0,
      logCarry: { stdout: "", stderr: "" },
      state: "starting",
      started_at: Date.now(),
      restarts: 0,
      child: null,
      exit_code: null,
      signal: null,
    };

    const launch = () => {
      rec.logCarry = { stdout: "", stderr: "" };
      const child = spawnSandboxed(rec.cmd, rec.args, {
        cwd: rec.cwd, env: rec.env, sessionRoot: rec.session_root, stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      rec.child = child;
      rec.state = "running";

      const push = (stream, chunk, flush = false) => {
        const combined = (rec.logCarry[stream] || "") + chunk.toString("utf8");
        const carrySize = Math.max(256, ...rec.secretValues.map(value => value.length));
        const safeLength = flush ? combined.length : Math.max(0, combined.length - carrySize + 1);
        const text = redactSensitiveText(combined.slice(0, safeLength), rec.secretValues);
        rec.logCarry[stream] = combined.slice(safeLength);
        for (const line of text.split("\n")) {
          if (line === "" && !text.endsWith("\n")) continue;
          const entry = { at: Date.now(), stream, line: line.slice(0, MAX_LOG_LINE_BYTES) };
          rec.logs.push(entry);
          rec.logBytes += Buffer.byteLength(entry.line) + 32;
        }
        while (rec.logs.length > MAX_LOG_LINES || rec.logBytes > MAX_LOG_BYTES) {
          const removed = rec.logs.shift();
          rec.logBytes -= Buffer.byteLength(removed.line) + 32;
        }
      };
      child.stdout.on("data", c => push("stdout", c));
      child.stderr.on("data", c => push("stderr", c));

      child.on("exit", (code, signal) => {
        push("stdout", Buffer.alloc(0), true);
        push("stderr", Buffer.alloc(0), true);
        rec.exit_code = code;
        rec.signal = signal;
        rec.state = "exited";
        rec.stopped_at = Date.now();
        if (rec.killTimeout) clearTimeout(rec.killTimeout);
        if (rec.restart === "always" && rec.state === "exited" && rec.restarts < rec.max_restarts) {
          rec.restarts++;
          rec.state = "restarting";
          const delay = Math.min(30000, rec.restart_delay_ms * (2 ** (rec.restarts - 1)));
          rec.restartTimer = setTimeout(() => {
            rec.restartTimer = null;
            if (rec.state === "restarting") launch();
          }, delay);
          if (typeof rec.restartTimer.unref === "function") rec.restartTimer.unref();
        } else if (rec.restart === "always" && rec.restarts >= rec.max_restarts) {
          rec.state = "restart_limit_reached";
        }
      });
      child.on("error", (e) => {
        push("stderr", Buffer.from(`[spawn error] ${e.message}`));
        rec.state = "errored";
      });
    };

    launch();
    this.procs.set(id, rec);
    return {
      proc_id: id,
      name: rec.name,
      cmd: rec.cmd,
      state: rec.state,
      started_at: rec.started_at,
    };
  }

  status(sessions, { session, proc_id }) {
    const ownerSession = sessions.get(session);
    const rec = this.procs.get(proc_id);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${proc_id}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    return {
      proc_id: rec.id,
      name: rec.name,
      state: rec.state,
      cmd: rec.cmd,
      args: rec.args,
      restarts: rec.restarts,
      pid: rec.child?.pid || null,
      started_at: rec.started_at,
      stopped_at: rec.stopped_at || null,
      exit_code: rec.exit_code,
      signal: rec.signal,
      log_lines: rec.logs.length,
    };
  }

  stop(sessions, { session, proc_id, signal = "SIGTERM", timeout_ms = 5000 }) {
    const ownerSession = sessions.get(session);
    const rec = this.procs.get(proc_id);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${proc_id}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    if (["exited", "errored", "restart_limit_reached"].includes(rec.state)) return { ok: true, already_exited: true };
    rec.restart = "no";   // prevent auto-restart from resurrecting it
    if (rec.restartTimer) clearTimeout(rec.restartTimer);
    rec.restartTimer = null;
    rec.state = "stopping"; // also cancels a pending restart timer
    signalProcessTree(rec.child, signal);
    const killAfterMs = Math.max(100, Math.min(30_000, Number(timeout_ms) || 5000));
    rec.killTimeout = setTimeout(() => signalProcessTree(rec.child, "SIGKILL"), killAfterMs);
    if (typeof rec.killTimeout.unref === "function") rec.killTimeout.unref();
    return { ok: true };
  }

  logs(sessions, { session, proc_id, tail = 100 } = {}) {
    const ownerSession = sessions.get(session);
    const rec = this.procs.get(proc_id);
    if (!ownerSession || !rec || rec.session !== session || rec.tenant_id !== (ownerSession.tenant_id || "local") || (rec.user_id || null) !== (ownerSession.user_id || null)) {
      const e = new Error(`unknown process: ${proc_id}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    const n = Math.min(Number(tail) || 100, MAX_LOG_LINES);
    const slice = rec.logs.slice(-n);
    return {
      proc_id: rec.id,
      state: rec.state,
      lines: slice.map(l => `[${l.stream}] ${l.line}`),
      total_lines: rec.logs.length,
    };
  }

  list(sessions, { session }) {
    const ownerSession = sessions.get(session);
    if (!ownerSession) {
      const e = new Error(`unknown session: ${session}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    return {
      processes: this._sessionProcs(session, ownerSession.tenant_id || "local", ownerSession.user_id || null).map(rec => ({
        proc_id: rec.id,
        name: rec.name,
        state: rec.state,
        cmd: rec.cmd,
        started_at: rec.started_at,
        restarts: rec.restarts,
      })),
    };
  }
}
