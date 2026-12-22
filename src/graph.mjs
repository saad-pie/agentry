// agentry/src/graph.mjs
// The capability graph. Append-only. Replayable. One file, one truth.
//
// Design rules:
//   - Every node is a JSON line in capabilities.jsonl.
//   - Current state of a node = fold all lines with the same id, in order.
//   - No mutations. To change a node, append a new line with a bumped version.
//   - Delete is not a thing. Mark `retired_at` and stop selecting it.
//   - Rebuild from disk on every read. Cheap at our scale. Always correct.
//   - The graph owns exactly six fields on a node: id, kind, version,
//     discovered_at, updated_at, retired_at. Every other field belongs to
//     the caller and is preserved verbatim. This is what makes capabilities
//     open-ended â a gap node can carry `hits`, a watch node can carry
//     `seen_ids`, and the graph doesn't need to know about either.

import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { errors } from "./errors.mjs";
import { withFileLockSync } from "./storage/file_lock.mjs";
import { appendPrivateFile, ensurePrivateDirectory, readPrivateFile, writePrivateFile } from "./util/private_file.mjs";
import { randomBytes } from "node:crypto";

export class CapabilityGraph {
  /**
   * @param {object} opts
   * @param {string} opts.dir       â directory for JSONL files
   */
  constructor({ dir }) {
    if (!dir) throw errors.internal("CapabilityGraph requires opts.dir");
    this.dir = ensurePrivateDirectory(dir);
    this.capsFile = join(this.dir, "capabilities.jsonl");
    this.tasksFile = join(this.dir, "tasks.jsonl");
    this._cache = null;
  }

  // ---------- cache ----------
  /**
   * Clear the in-memory cache so the next read re-reads from disk.
   * Needed because multiple processes (the MCP server, the discovery
   * loop, the CLI) share the same JSONL files. When one process writes
   * a node, the others still hold stale in-memory snapshots until they
   * invalidate.
   */
  invalidateCache() {
    this._cache = null;
  }

  // ---------- low-level: append + read ----------
  _append(file, obj) {
    withFileLockSync(file, () => appendPrivateFile(file, JSON.stringify(obj) + "\n", { rootDirectory: this.dir }));
    if (this._cache?.caps && obj.id && file === this.capsFile) {
      const existing = this._cache.caps.get(obj.id);
      if (obj.retired_at) this._cache.caps.delete(obj.id);
      else this._cache.caps.set(obj.id, { ...(existing || {}), ...obj });
    } else {
      this._cache = null;
    }
  }

  _readAll(file) {
    let raw;
    try { raw = readPrivateFile(file, { rootDirectory: this.dir, maxBytes: 512 * 1024 * 1024 }); }
    catch (error) {
      if (error.code === "FILE_NOT_FOUND") return [];
      throw error;
    }
    const out = [];
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch (e) {
        // A corrupt line is not fatal; log and skip. Append-only means we can
        // always find the last good version of anything.
        console.error(`[graph] skipping malformed line in ${file}: ${e.message}`);
      }
    }
    return out;
  }

  // ---------- capability views ----------
  /**
   * Fold capabilities.jsonl into the current set of live capabilities.
   * A capability is a node; every write is a new line with the same id and
   * a bumped `version`. The last line wins for that id.
   */
  capabilities() {
    if (this._cache?.caps) return this._cache.caps;
    const map = new Map();
    for (const line of this._readAll(this.capsFile)) {
      if (!line.id) continue;
      map.set(line.id, line); // last wins
    }
    const live = new Map();
    for (const [id, cap] of map) {
      if (cap.retired_at) continue;
      live.set(id, cap);
    }
    this._cache = { ...(this._cache || {}), caps: live };
    return live;
  }

  getCapability(id) {
    return this.capabilities().get(id) || null;
  }

  /**
   * Add or update a capability.
   *
   * Graph-owned fields (always set by this method, never by the caller in
   * a way that can be silently overwritten by a spread):
   *   id, kind, version, discovered_at, updated_at
   *
   * Standard fields with defaults (preserved if set, else defaulted):
   *   accepts, produces, cost, limits, reliability, invoked_via, source,
   *   retired_at, notes
   *
   * Everything else the caller passes is preserved verbatim. That's how
   * kind-specific fields (wanted_kind, hits, seen_ids, ...) survive.
   *
   * Bumps `version` automatically if the id already exists.
   */
  putCapability(cap) {
    if (!cap?.id) throw errors.invalidCapability("<no id>", { reason: "id required" });
    const existing = this.getCapability(cap.id);
    const now = Date.now();

    // Order matters:
    //   1. Start from the existing node so kind-specific fields survive.
    //   2. Overlay the caller's fields.
    //   3. Force graph-owned fields to their correct values.
    //   4. Apply defaults only where nothing has been set anywhere.
    const node = {
      // (1) preserve existing
      ...(existing || {}),
      // (2) overlay caller
      ...cap,
      // (3) graph-owned fields always win
      id: cap.id,
      kind: cap.kind || existing?.kind || "unknown",
      version: (existing?.version || 0) + 1,
      discovered_at: existing?.discovered_at ?? now,
      updated_at: now,
      // (4) defaults only where nothing is set
      accepts: cap.accepts ?? existing?.accepts ?? null,
      produces: cap.produces ?? existing?.produces ?? null,
      cost: cap.cost ?? existing?.cost ?? {},
      limits: cap.limits ?? existing?.limits ?? {},
      reliability: cap.reliability ?? existing?.reliability
        ?? { success_rate: null, p50_ms: null, p99_ms: null },
      invoked_via: cap.invoked_via ?? existing?.invoked_via ?? null,
      source: cap.source ?? existing?.source ?? "unknown",
      notes: cap.notes ?? existing?.notes ?? null,
      retired_at: cap.retired_at ?? existing?.retired_at ?? null,
    };

    this._append(this.capsFile, node);
    return node;
  }

  /**
   * v0.56.31 â compact capabilities.jsonl by folding to last-line-per-id.
   * The graph is append-only, so a single capability with 50 lifetime writes
   * produces 50 lines. Fold-on-read only uses the last line per id, so
   * compaction to N lines (one per id) is semantically identical.
   *
   * Archives the full history to capabilities.pre-compact-<ts>.jsonl first.
   * Keeps the last `keepArchives` (default 1) archives and deletes older ones
   * to bound disk usage.
   *
   * Returns { compacted, size_mb_before, before_lines, after_lines, parse_errors, archive }.
   * Safe to call on any size â skips below 10 MB.
   */
  compact({ thresholdMb = 10, keepArchives = 1 } = {}) {
    return withFileLockSync(this.capsFile, () => {
      let stat;
      try { stat = lstatSync(this.capsFile); }
      catch (error) {
        if (error?.code === "ENOENT") return { compacted: false, reason: "no_file" };
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
        const error = new Error("capability graph ledger must be a regular unlinked file");
        error.code = "GRAPH_STORAGE_INVALID";
        throw error;
      }
      const size_mb = stat.size / 1024 / 1024;
      const threshold = Math.max(0, Number(thresholdMb) || 10);
      if (size_mb < threshold) {
        return { compacted: false, reason: "under_threshold", size_mb: Number(size_mb.toFixed(2)) };
      }
      const raw = readPrivateFile(this.capsFile, { rootDirectory: this.dir, maxBytes: 512 * 1024 * 1024 });
      const lines = raw.split("\n").filter(Boolean);
      const byId = new Map();
      let parse_errors = 0;
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          if (item.id) byId.set(item.id, line);
        } catch { parse_errors++; }
      }
      const archive = join(this.dir, "capabilities.pre-compact-" + Date.now() + "-" + randomBytes(4).toString("hex") + ".jsonl");
      writePrivateFile(archive, raw, { rootDirectory: this.dir });
      writePrivateFile(this.capsFile, Array.from(byId.values()).join("\n") + "\n", { rootDirectory: this.dir });
      this._cache = null;
      const keep = Math.max(0, Math.min(100, Math.floor(Number(keepArchives) || 0)));
      const all = readdirSync(this.dir)
        .filter(file => /^capabilities\.pre-compact-[0-9]+-[a-f0-9]+\.jsonl$/.test(file))
        .sort();
      while (all.length > keep) {
        const oldest = all.shift();
        try { unlinkSync(join(this.dir, oldest)); } catch {}
      }
      return {
        compacted: true,
        size_mb_before: Number(size_mb.toFixed(2)),
        before_lines: lines.length,
        after_lines: byId.size,
        parse_errors,
        archive: archive.split("/").pop(),
      };
    });
  }

  /** Retire a capability. Data stays; it just stops being selected. */
  retireCapability(id, reason = null) {
    const existing = this.getCapability(id);
    if (!existing) throw errors.invalidCapability(id);
    const node = {
      ...existing,
      version: existing.version + 1,
      retired_at: Date.now(),
      retired_reason: reason,
      updated_at: Date.now(),
    };
    this._append(this.capsFile, node);
    return node;
  }

  /**
   * Select capabilities matching a predicate, sorted by a scoring function.
   * This is the ground floor of election â the caller supplies the scorer.
   * Returning [] is valid (a gap).
   */
  select(predicate = () => true, score = () => 0, limit = Infinity) {
    const out = [];
    for (const cap of this.capabilities().values()) {
      if (predicate(cap)) out.push({ cap, score: score(cap) });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit === Infinity ? out.length : limit).map(x => x.cap);
  }

  /** Find gaps: kinds that are referenced but have zero live capabilities. */
  gapsFor(kinds = []) {
    const have = new Set();
    for (const cap of this.capabilities().values()) have.add(cap.kind);
    return kinds.filter(k => !have.has(k));
  }

  // ---------- task views ----------
  /** Fold tasks.jsonl into current tasks. Same model as capabilities. */
  tasks() {
    if (this._cache?.tasks) return this._cache.tasks;
    const map = new Map();
    for (const line of this._readAll(this.tasksFile)) {
      if (!line.id) continue;
      map.set(line.id, { ...(map.get(line.id) || {}), ...line });
    }
    this._cache = { ...(this._cache || {}), tasks: map };
    return map;
  }

  getTask(id) {
    return this.tasks().get(id) || null;
  }

  putTask(task) {
    if (!task?.id) throw errors.internal("task.id required");
    this._append(this.tasksFile, task);
    return task;
  }
}
