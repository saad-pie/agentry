// agentry/src/graph/runs.mjs
//
// v0.16.1 — runs as a separate append-only log.
//
// Before this, invoke() wrote a reliability update to the capability
// node on EVERY call. One JSON line per invoke, forever, in
// capabilities.jsonl. That's why a graph with 32 live nodes was 865
// lines and growing linearly with total invocations. And the
// reliability block was a scalar snapshot with no history — no way
// to ask "what did this capability do last Tuesday in session X."
//
// Runs now go to their own file: runs.jsonl. Same append-only model,
// but NOT autosaved (individual runs are working data, not durable
// state; the aggregated reliability on the capability node is what
// survives). Capability reliability is a periodic rollup over the
// runs log.

import { constants, readFileSync, writeSync, openSync, closeSync, fsyncSync, fstatSync, lstatSync, fchmodSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { withFileLockSync } from "../storage/file_lock.mjs";

const RUNS_FILE = "runs.jsonl";
const MAX_RUNS_BYTES = 8 * 1024 * 1024;
const KEEP_LINES = 5000;

function runsPath(graph) {
  return join(graph.dir, RUNS_FILE);
}

function rid() {
  return "run_" + Date.now().toString(36) + "_" + randomBytes(4).toString("hex");
}

function assertRegularLedger(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
      const error = new Error("run ledger must be a single-link regular non-symlink file");
      error.code = "STORAGE_PATH_INVALID";
      throw error;
    }
    return false;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

function noFollowFlag() {
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW; refusing unsafe run-ledger access");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  return constants.O_NOFOLLOW;
}

function openLedger(path, flags, mode) {
  const fd = openSync(path, flags | noFollowFlag(), mode);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) {
      const error = new Error("run ledger must be a regular file");
      error.code = "STORAGE_PATH_INVALID";
      throw error;
    }
    if ((stat.mode & 0o077) !== 0) fchmodSync(fd, 0o600);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset, null);
    if (!written) {
      const error = new Error("run ledger write made no progress");
      error.code = "FILE_WRITE_FAILED";
      throw error;
    }
    offset += written;
  }
}

function syncDirectory(directory) {
  let fd;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function compactLedger(path) {
  let sourceFd;
  let payload;
  try {
    sourceFd = openLedger(path, constants.O_RDONLY);
    const stat = fstatSync(sourceFd);
    if (stat.size < MAX_RUNS_BYTES) return;
    const lines = readFileSync(sourceFd, "utf8").split("\n").filter(Boolean);
    payload = Buffer.from(lines.slice(-KEEP_LINES).join("\n") + "\n", "utf8");
  } finally {
    if (sourceFd !== undefined) closeSync(sourceFd);
  }

  const temporary = path + ".tmp-" + process.pid + "-" + randomBytes(8).toString("hex");
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeAll(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, path);
    syncDirectory(join(path, ".."));
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
}

function readRunsUnlocked(path) {
  let fd;
  try {
    fd = openLedger(path, constants.O_RDONLY);
    const raw = readFileSync(fd, "utf8");
    const out = [];
    const lines = raw.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line) continue;
      try {
        out.push(JSON.parse(line));
      } catch (error) {
        console.error(`[runs] skipping malformed line in ${path} at line ${index + 1}: ${error.message}`);
      }
    }
    return out;
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function recordRun(graph, run) {
  if (!run || !run.capability_id) return null;
  const rec = {
    id: rid(),
    capability_id: run.capability_id,
    session_id: run.session_id || null,
    tenant: run.tenant || null,
    user_id: run.user_id || null,
    by: run.by || null,
    task_id: run.task_id || null,
    ok: run.ok === true,
    ms: Number(run.ms) || 0,
    error_code: run.error_code || null,
    error_message: run.error_message ? String(run.error_message).slice(0, 300) : null,
    cost: run.cost || null,
    at: Date.now(),
  };
  const path = runsPath(graph);
  withFileLockSync(path, () => {
    const created = assertRegularLedger(path);
    let fd;
    try {
      fd = openLedger(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o600);
      writeAll(fd, Buffer.from(JSON.stringify(rec) + "\n", "utf8"));
      fsyncSync(fd);
      if (created) syncDirectory(graph.dir);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    try { compactLedger(path); }
    catch (cause) {
      const error = new Error("run was persisted but ledger compaction failed: " + cause.message);
      error.code = "RUN_LEDGER_COMPACTION_FAILED";
      error.cause = cause;
      throw error;
    }
  });
  return rec;
}

export function readRuns(graph) {
  const path = runsPath(graph);
  return withFileLockSync(path, () => readRunsUnlocked(path));
}

export function findRuns(graph, filter = {}) {
  const { capability_id, session_id, ok, since, tenant, user_id } = filter;
  return readRuns(graph).filter(r => {
    if (capability_id !== undefined && r.capability_id !== capability_id) return false;
    if (session_id !== undefined && r.session_id !== session_id) return false;
    if (tenant !== undefined && (r.tenant || "local") !== tenant) return false;
    if (user_id !== undefined && (r.user_id || null) !== user_id) return false;
    if (ok !== undefined && r.ok !== ok) return false;
    if (since !== undefined && r.at < since) return false;
    return true;
  });
}

export function rollupReliability(graph, events) {
  const all = readRuns(graph);
  if (!all.length) return { rolled: 0, runs: 0 };

  const byCap = new Map();
  for (const r of all) {
    if (!byCap.has(r.capability_id)) byCap.set(r.capability_id, []);
    byCap.get(r.capability_id).push(r);
  }

  let rolled = 0;
  for (const [capId, runs] of byCap) {
    const cap = graph.getCapability(capId);
    if (!cap) continue;
    if (cap.kind === "edge") continue;

    const sortedMs = runs.map(r => r.ms).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    const successes = runs.filter(r => r.ok).length;
    const p50 = sortedMs.length ? sortedMs[Math.floor(sortedMs.length * 0.50)] : null;
    const p99 = sortedMs.length ? sortedMs[Math.floor(sortedMs.length * 0.99)] : null;
    const lastRunAt = runs.reduce((a, r) => Math.max(a, r.at || 0), 0);

    try {
      graph.putCapability({
        id: capId,
        reliability: {
          runs: runs.length,
          successes,
          success_rate: runs.length ? successes / runs.length : null,
          p50_ms: p50,
          p99_ms: p99,
          last_run_at: lastRunAt || null,
        },
      });
      rolled++;
    } catch (e) {
      events?.emit("runs.rollup_write_failed", { capability_id: capId, error: e.message });
    }
  }

  events?.emit("runs.rollup_completed", { capabilities: rolled, runs: all.length });
  return { rolled, runs: all.length };
}

export function startRollupTimer(graph, events, intervalMs = 300000) {
  const ms = Math.max(30000, Number(intervalMs) || 300000);
  const t = setInterval(() => {
    try { rollupReliability(graph, events); } catch (e) {
      events?.emit("runs.rollup_failed", { error: e.message });
    }
  }, ms);
  if (typeof t.unref === "function") t.unref();
  return t;
}
