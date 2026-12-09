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

import { constants, existsSync, statSync, readFileSync, writeFileSync, openSync, closeSync, fsyncSync, renameSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { withFileLockSync } from "../storage/file_lock.mjs";
import { appendLineNoFollow } from "../storage/append_line.mjs";
import { readTextNoFollow, assertRegularFileNoFollow } from "../storage/read_text.mjs";
import { redactSensitiveText } from "../util/redact.mjs";

const RUNS_FILE = "runs.jsonl";
const MAX_RUNS_BYTES = 8 * 1024 * 1024;
const KEEP_LINES = 5000;

function runsPath(graph) {
  return join(graph.dir, RUNS_FILE);
}

function atomicWriteFile(path, data) {
  const temp = path + ".tmp-" + randomBytes(8).toString("hex");
  let fd;
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
    try {
      const dirFd = openSync(dirname(path), constants.O_RDONLY);
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } catch {}
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}

function rid() {
  return "run_" + Date.now().toString(36) + "_" + randomBytes(4).toString("hex");
}

export function recordRun(graph, run) {
  if (!run || !run.capability_id) return null;
  const rec = {
    id: rid(),
    capability_id: run.capability_id,
    session_id: run.session_id || null,
    tenant: run.tenant || null,
    user_id: run.user_id || null,
    request_id: run.request_id || null,
    roles: Array.isArray(run.roles) ? run.roles : [],
    by: run.by || null,
    task_id: run.task_id || null,
    ok: run.ok === true,
    ms: Number(run.ms) || 0,
    error_code: run.error_code || null,
    error_message: run.error_message ? redactSensitiveText(String(run.error_message)).slice(0, 300) : null,
    cost: run.cost || null,
    at: Date.now(),
  };
  const path = runsPath(graph);
  withFileLockSync(path, () => {
    appendLineNoFollow(path, JSON.stringify(rec) + "\n");
    try { maybeTruncateUnlocked(graph); }
    catch (error) { rec.maintenance_error = String(error.message || error).slice(0, 200); }
  });
  return rec;
}

function maybeTruncateUnlocked(graph) {
  try {
    const p = runsPath(graph);
    if (!existsSync(p)) return;
    const raw = readTextNoFollow(p, "utf8");
    if (Buffer.byteLength(raw) < MAX_RUNS_BYTES) return;
    const lines = raw.split("\n").filter(Boolean);
    const parsed = lines.map((line, index) => {
      try { return JSON.parse(line); }
      catch (cause) {
        const error = new Error(`runs log is corrupt at ${p}:${index + 1}: ${cause.message}`);
        error.code = "RUNS_CORRUPT";
        error.file = p;
        error.line = index + 1;
        throw error;
      }
    });
    // Bound both line count and bytes. A fixed 5,000-line tail can still
    // exceed the byte budget when records are large.
    let kept = parsed.slice(-KEEP_LINES);
    let payload = kept.map(row => JSON.stringify(row)).join("\n") + "\n";
    while (kept.length > 1 && Buffer.byteLength(payload) >= MAX_RUNS_BYTES) {
      kept.shift();
      payload = kept.map(row => JSON.stringify(row)).join("\n") + "\n";
    }
    atomicWriteFile(p, payload);
  } catch (error) {
    throw error;
  }
}

export function readRuns(graph) {
  const p = runsPath(graph);
  return withFileLockSync(p, () => {
    if (!existsSync(p)) return [];
    const raw = readTextNoFollow(p, "utf8");
    const out = [];
    const lines = raw.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line) continue;
      try { out.push(JSON.parse(line)); }
      catch (cause) {
        const error = new Error(`runs log is corrupt at ${p}:${index + 1}: ${cause.message}`);
        error.code = "RUNS_CORRUPT";
        error.file = p;
        error.line = index + 1;
        throw error;
      }
    }
    return out;
  });
}

export function findRuns(graph, filter = {}) {
  const { capability_id, session_id, ok, since } = filter;
  return readRuns(graph).filter(r => {
    if (capability_id !== undefined && r.capability_id !== capability_id) return false;
    if (session_id !== undefined && r.session_id !== session_id) return false;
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
