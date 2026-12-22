// agentry/src/events.mjs
// The event log. Every state change, every invocation, every adoption.
// Separate from the graph because events outlive tasks and capabilities.
// If you delete every other file, events.jsonl is enough to rebuild the rest.

import { constants, lstatSync, readdirSync, unlinkSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { errors } from "./errors.mjs";
import { withFileLockSync } from "./storage/file_lock.mjs";
import { appendPrivateFile, ensurePrivateDirectory, readPrivateFile, writePrivateFile } from "./util/private_file.mjs";
import { randomBytes } from "node:crypto";

export class EventLog {
  constructor({ dir }) {
    if (!dir) throw errors.internal("EventLog requires opts.dir");
    this.dir = ensurePrivateDirectory(dir);
    this.file = join(this.dir, "events.jsonl");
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
    withFileLockSync(this.file, () => appendPrivateFile(this.file, JSON.stringify(evt) + "\n", { rootDirectory: this.dir }));
    return evt;
  }

  /**
   * v0.56.36 â rotate events.jsonl when oversized. Events are append-only
   * facts, so unlike capabilities we do NOT fold â we archive the oldest
   * chunk verbatim and keep the most recent N lines live. Full history
   * preserved in events-YYYYMMDDHHMMSS.archive.jsonl (bounded retention).
   *
   * Runs at boot. No-op under thresholdMb (default 20). Safe to call anytime.
   */
  rotate({ thresholdMb = 20, keepLines = 50000, keepArchives = 2 } = {}) {
    return withFileLockSync(this.file, () => {
      let stat;
      try { stat = lstatSync(this.file); }
      catch (error) {
        if (error?.code === "ENOENT") return { rotated: false, reason: "no_file" };
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
        const error = new Error("event ledger must be a regular unlinked file");
        error.code = "EVENT_STORAGE_INVALID";
        throw error;
      }
      const size_mb = stat.size / 1024 / 1024;
      const parsedThreshold = Number(thresholdMb);
      const threshold = Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 20;
      if (size_mb < threshold) return { rotated: false, reason: "under_threshold", size_mb: Number(size_mb.toFixed(2)) };
      const raw = readPrivateFile(this.file, { rootDirectory: this.dir, maxBytes: 512 * 1024 * 1024 });
      const lines = raw.split("\n").filter(Boolean);
      const limit = Math.max(1, Math.min(1_000_000, Math.floor(Number(keepLines) || 50_000)));
      if (lines.length <= limit) return { rotated: false, reason: "few_lines", lines: lines.length };
      const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const archive = join(this.dir, "events-" + ts + "-" + randomBytes(4).toString("hex") + ".archive.jsonl");
      const archived = lines.slice(0, lines.length - limit);
      const kept = lines.slice(-limit);
      writePrivateFile(archive, archived.join("\n") + "\n", { rootDirectory: this.dir });
      writePrivateFile(this.file, kept.join("\n") + "\n", { rootDirectory: this.dir });
      const keep = Math.max(0, Math.min(100, Math.floor(Number(keepArchives) || 0)));
      const all = readdirSync(this.dir)
        .filter(file => /^events-\d+-[a-f0-9]+\.archive\.jsonl$/.test(file))
        .sort();
      while (all.length > keep) {
        const oldest = all.shift();
        try { unlinkSync(join(this.dir, oldest)); } catch {}
      }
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
   * v0.56.51 â read only the last N events. Reads from end of file backwards,
   * capped at 2MB, so latency stays bounded regardless of file size. Used by
   * getPriorTurns to avoid loading 11MB events.jsonl on every chat turn.
   */
  recent(n = 500) {
    return withFileLockSync(this.file, () => {
      let stat;
      try { stat = lstatSync(this.file); }
      catch (error) { if (error?.code === "ENOENT") return []; throw error; }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
        const error = new Error("event ledger must be a regular unlinked file");
        error.code = "EVENT_STORAGE_INVALID";
        throw error;
      }
      const fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.nlink > 1) {
          const error = new Error("event ledger changed during open");
          error.code = "EVENT_STORAGE_INVALID";
          throw error;
        }
        const CHUNK = 256 * 1024;
        const readSize = Math.min(opened.size, CHUNK * 4);
        const buf = Buffer.alloc(readSize);
        readSync(fd, buf, 0, readSize, Math.max(0, opened.size - readSize));
        const limit = Math.max(1, Math.min(10_000, Math.floor(Number(n) || 500)));
        const lines = buf.toString("utf8").split("\n").filter(Boolean);
        const out = [];
        for (const line of lines.slice(-limit)) {
          try { out.push(JSON.parse(line)); } catch {}
        }
        return out;
      } finally { closeSync(fd); }
    });
  }

  /** Read all events. Cheap at our scale. */
  all() {
    return withFileLockSync(this.file, () => {
      let raw;
      try { raw = readPrivateFile(this.file, { rootDirectory: this.dir, maxBytes: 512 * 1024 * 1024 }); }
      catch (error) { if (error.code === "FILE_NOT_FOUND") return []; throw error; }
      const out = [];
      for (const line of raw.split("\n")) {
        if (!line) continue;
        try { out.push(JSON.parse(line)); } catch {}
      }
      return out;
    });
  }

  /**
   * Filter by predicate. Kept as a callback so callers can express
   * "everything about task X" or "everything of kind Y since time Z"
   * without us enumerating filters.
   */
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

  /** Count by kind â cheap telemetry without a metrics system. */
  counts() {
    const out = {};
    for (const e of this.all()) out[e.kind] = (out[e.kind] || 0) + 1;
    return out;
  }
}
