// agentry/src/events.mjs
// The event log. Every state change, every invocation, every adoption.
// Separate from the graph because events outlive tasks and capabilities.
// If you delete every other file, events.jsonl is enough to rebuild the rest.

import { constants, existsSync, mkdirSync, statSync, readFileSync, writeFileSync, readdirSync, unlinkSync, openSync, readSync, closeSync, fsyncSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { errors } from "./errors.mjs";
import { withFileLockSync } from "./storage/file_lock.mjs";
import { appendLineNoFollow } from "./storage/append_line.mjs";
import { readTextNoFollow, assertRegularFileNoFollow } from "./storage/read_text.mjs";
import { randomBytes } from "node:crypto";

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

export class EventLog {
  constructor({ dir }) {
    if (!dir) throw errors.internal("EventLog requires opts.dir");
    this.dir = dir;
    this.file = join(dir, "events.jsonl");
    mkdirSync(dir, { recursive: true });
  }

  /**
   * Append an event. Events are immutable facts about the past.
   * Required: kind. Optional but recommended: task_id, capability_id, by.
   * Everything else is free-form and will be preserved.
   */
  emit(kind, fields = {}) {
    if (!kind || typeof kind !== "string") throw errors.internal("event.kind required");
    const evt = {
      kind,
      at: Date.now(),
      ...fields,
    };
    const line = JSON.stringify(evt) + "\n";
    if (Buffer.byteLength(line) > 1024 * 1024) {
      const error = new Error("event exceeds the 1 MiB event-size limit");
      error.code = "EVENT_TOO_LARGE";
      throw error;
    }
    withFileLockSync(this.file, () => appendLineNoFollow(this.file, line));
    return evt;
  }

  /**
   * v0.56.36 — rotate events.jsonl when oversized. Events are append-only
   * facts, so unlike capabilities we do NOT fold — we archive the oldest
   * chunk verbatim and keep the most recent N lines live. Full history
   * preserved in uniquely named events-<timestamp>-<suffix>.archive.jsonl files (bounded retention; two archives by default).
   *
   * Runs at boot. No-op under thresholdMb (default 20). Safe to call anytime.
   */
  rotate({ thresholdMb = 20, keepLines = 50000, keepArchives = 2 } = {}) {
    return withFileLockSync(this.file, () => {
    try { assertRegularFileNoFollow(this.file, "EVENT_LOG_CORRUPT"); }
    catch (error) { if (error?.code === "ENOENT") return { rotated: false, reason: "no_file" }; throw error; }
    const st = statSync(this.file);
    const size_mb = st.size / 1024 / 1024;
    if (size_mb < thresholdMb) return { rotated: false, reason: "under_threshold", size_mb: Number(size_mb.toFixed(2)) };
    const raw = readFileSync(this.file, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    if (lines.length <= keepLines) return { rotated: false, reason: "few_lines", lines: lines.length };
    const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const archive = join(this.dir, "events-" + ts + "-" + randomBytes(3).toString("hex") + ".archive.jsonl");
    const archived = lines.slice(0, lines.length - keepLines);
    const kept = lines.slice(-keepLines);
    atomicWriteFile(archive, archived.join("\n") + "\n");
    atomicWriteFile(this.file, kept.join("\n") + "\n");
    try {
      const all = readdirSync(this.dir)
        .filter(f => /^events-\d+-[a-f0-9]+\.archive\.jsonl$/.test(f))
        .sort();
      while (all.length > keepArchives) {
        const oldest = all.shift();
        try { unlinkSync(join(this.dir, oldest)); } catch {}
      }
    } catch {}
    return {
      rotated: true,
      size_mb_before: Number(size_mb.toFixed(2)),
      before_lines: lines.length,
      after_lines: kept.length,
      archived_lines: archived.length,
      archive: archive.split("/").pop(),
    };
    });
  }

  /**
   * v0.56.51 — read only the last N events. Reads from end of file backwards,
   * capped at 2MB, so latency stays bounded regardless of file size. Used by
   * getPriorTurns to avoid loading 11MB events.jsonl on every chat turn.
   */
  recent(n = 500) {
    return withFileLockSync(this.file, () => {
    try { assertRegularFileNoFollow(this.file, "EVENT_LOG_CORRUPT"); }
    catch (error) { if (error?.code === "ENOENT") return []; throw error; }
    // v0.60.0-phase2 — real backwards chunked reader.
    const st = statSync(this.file);
    const CHUNK = 256 * 1024;
    const readSize = Math.min(st.size, CHUNK * 4);
    const buf = Buffer.alloc(readSize);
    const fd = openSync(this.file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try { readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize)); }
    finally { closeSync(fd); }
    const text = buf.toString("utf8");
    const lines = text.split("\n");
    // When reading a tail chunk, the first line may begin before the chunk
    // boundary. Drop only that incomplete prefix; never skip malformed
    // complete records in the inspected tail.
    if (st.size > readSize) lines.shift();
    const tail = lines.filter(Boolean).slice(-n);
    const out = [];
    for (let index = 0; index < tail.length; index++) {
      try {
        out.push(JSON.parse(tail[index]));
      } catch (cause) {
        const error = new Error(`event log tail is corrupt near byte offset ${Math.max(0, st.size - readSize)}: ${cause.message}`);
        error.code = "EVENT_LOG_CORRUPT";
        error.file = this.file;
        error.cause = cause;
        throw error;
      }
    }
    return out;
    });
  }

  /** Read all events. Cheap at our scale. */
  /** Read all events. Cheap at our scale. */
  all() {
    return withFileLockSync(this.file, () => {
      try { assertRegularFileNoFollow(this.file, "EVENT_LOG_CORRUPT"); }
      catch (error) { if (error?.code === "ENOENT") return []; throw error; }
      const out = [];
      const lines = readTextNoFollow(this.file, "utf8").split("\n");
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (!line) continue;
        try {
          out.push(JSON.parse(line));
        } catch (cause) {
          const error = new Error(`event log is corrupt at ${this.file}:${index + 1}; refusing to skip persisted evidence: ${cause.message}`);
          error.code = "EVENT_LOG_CORRUPT";
          error.file = this.file;
          error.line = index + 1;
          error.cause = cause;
          throw error;
        }
      }
      return out;
    });
  }

  filter(predicate) {
    return this.all().filter(predicate);
  }

  forTask(taskId) {
    return this.filter(e => e.task_id === taskId);
  }

  since(ms) {
    return this.filter(e => e.at >= ms);
  }

  byKind(kind) {
    return this.filter(e => e.kind === kind);
  }

  /** Count by kind — cheap telemetry without a metrics system. */
  counts() {
    const out = {};
    for (const e of this.all()) out[e.kind] = (out[e.kind] || 0) + 1;
    return out;
  }
}
