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
//     open-ended — a gap node can carry `hits`, a watch node can carry
//     `seen_ids`, and the graph doesn't need to know about either.

import { constants, writeFileSync, existsSync, mkdirSync, statSync, copyFileSync, readdirSync, unlinkSync, openSync, closeSync, fsyncSync, renameSync, lstatSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { withFileLockSync } from "./storage/file_lock.mjs";
import { appendLineNoFollow } from "./storage/append_line.mjs";
import { readTextNoFollow, assertRegularFileNoFollow } from "./storage/read_text.mjs";
import { errors } from "./errors.mjs";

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

export class CapabilityGraph {
  #sharedGraph;
  /**
   * @param {object} opts
   * @param {string} opts.dir       — directory for JSONL files
   */
  constructor({ dir, sharedDir = null, atomicWrite = atomicWriteFile }) {
    if (!dir) throw errors.internal("CapabilityGraph requires opts.dir");
    this.dir = dir;
    if (typeof atomicWrite !== "function") throw errors.internal("CapabilityGraph atomicWrite must be a function");
    this.atomicWrite = atomicWrite;
    this.#sharedGraph = sharedDir && resolve(sharedDir) !== resolve(dir) ? new CapabilityGraph({ dir: sharedDir }) : null;
    this.capsFile = join(dir, "capabilities.jsonl");
    this.tasksFile = join(dir, "tasks.jsonl");
    mkdirSync(dir, { recursive: true });
    this._cache = null;
    this._capsStat = null;
    this._tasksStat = null;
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
    this._capsStat = null;
    this._tasksStat = null;
  }

  // ---------- low-level: append + read ----------
  _append(file, obj) {
    return withFileLockSync(file, () => this._appendUnlocked(file, obj));
  }

  _appendUnlocked(file, obj) {
    appendLineNoFollow(file, JSON.stringify(obj) + "\n");
    if (file === this.capsFile) {
      this._cache = null;
      this._capsStat = existsSync(file) ? statSync(file) : null;
    } else if (file === this.tasksFile) {
      this._cache = null;
      this._tasksStat = existsSync(file) ? statSync(file) : null;
    } else {
      this._cache = null;
    }
  }

  _readAll(file) {
    try { assertRegularFileNoFollow(file, "GRAPH_CORRUPT"); }
    catch (error) { if (error?.code === "ENOENT") return []; throw error; }
    const raw = readTextNoFollow(file, "utf8");
    const out = [];
    const lines = raw.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line) continue;
      try {
        out.push(JSON.parse(line));
      } catch (cause) {
        const error = new Error(`graph data is corrupt at ${file}:${index + 1}; refusing to skip persisted state: ${cause.message}`);
        error.code = "GRAPH_CORRUPT";
        error.file = file;
        error.line = index + 1;
        error.cause = cause;
        throw error;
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
    const local = withFileLockSync(this.capsFile, () => this._capabilitiesUnlocked());
    if (!this.#sharedGraph) return local;
    const merged = new Map(this.#sharedGraph.capabilities());
    for (const [id, cap] of local) merged.set(id, cap);
    return merged;
  }

  _capabilitiesUnlocked() {
    const currentStat = existsSync(this.capsFile) ? statSync(this.capsFile) : null;
    if (this._cache?.caps && currentStat && this._capsStat?.size === currentStat.size && this._capsStat?.mtimeMs === currentStat.mtimeMs) {
      return this._cache.caps;
    }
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
    this._capsStat = currentStat;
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
    return withFileLockSync(this.capsFile, () => {
    this._cache = null;
    const existing = this._capabilitiesUnlocked().get(cap.id) || null;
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

    this._appendUnlocked(this.capsFile, node);
    return node;
    });
  }

  /**
   * v0.56.31 — compact capabilities.jsonl by folding to last-line-per-id.
   * The graph is append-only, so a single capability with 50 lifetime writes
   * produces 50 lines. Fold-on-read only uses the last line per id, so
   * compaction to N lines (one per id) is semantically identical.
   *
   * Archives the full history to capabilities.pre-compact-<ts>.jsonl first.
   * Keeps the last `keepArchives` (default 1) archives and deletes older ones
   * to bound disk usage.
   *
   * Returns { compacted, size_mb_before, before_lines, after_lines, parse_errors, archive }.
   * Safe to call on any size — skips below 10 MB.
   */
  compact({ thresholdMb = 10, keepArchives = 1 } = {}) {
    return withFileLockSync(this.capsFile, () => {
    let st;
    try { st = assertRegularFileNoFollow(this.capsFile, "GRAPH_CORRUPT"); }
    catch (error) { if (error?.code === "ENOENT") return { compacted: false, reason: "no_file" }; throw error; }
    const size_mb = st.size / 1024 / 1024;
    if (size_mb < thresholdMb) return { compacted: false, reason: "under_threshold", size_mb: Number(size_mb.toFixed(2)) };
    const archive = join(this.dir, "capabilities.pre-compact-" + Date.now() + "-" + randomBytes(3).toString("hex") + ".jsonl");
    copyFileSync(this.capsFile, archive);
    const records = this._readAll(this.capsFile);
    const byId = new Map();
    const parse_errors = 0;
    for (const record of records) {
      if (record.id) byId.set(record.id, JSON.stringify(record));
    }
    if (parse_errors > 0) {
      const error = new Error(`refusing to compact ${this.capsFile}: ${parse_errors} malformed JSONL record(s); original data and archive preserved`);
      error.code = "GRAPH_CORRUPT";
      error.file = this.capsFile;
      error.parse_errors = parse_errors;
      throw error;
    }
    this.atomicWrite(this.capsFile, Array.from(byId.values()).join("\n") + "\n");
    this._cache = null;
    this._capsStat = null;
    // Bound archive retention
    try {
      const all = readdirSync(this.dir)
        .filter(f => f.startsWith("capabilities.pre-compact-"))
        .sort();
      while (all.length > keepArchives) {
        const oldest = all.shift();
        try { unlinkSync(join(this.dir, oldest)); } catch {}
      }
    } catch {}
    return {
      compacted: true,
      size_mb_before: Number(size_mb.toFixed(2)),
      before_lines: records.length,
      after_lines: byId.size,
      parse_errors,
      archive: archive.split("/").pop(),
    };
    });
  }

  /** Retire a capability. Data stays; it just stops being selected. */
  retireCapability(id, reason = null) {
    return withFileLockSync(this.capsFile, () => {
    this._cache = null;
    const existing = this._capabilitiesUnlocked().get(id) || null;
    if (!existing) throw errors.invalidCapability(id);
    const node = {
      ...existing,
      version: existing.version + 1,
      retired_at: Date.now(),
      retired_reason: reason,
      updated_at: Date.now(),
    };
    this._appendUnlocked(this.capsFile, node);
    return node;
    });
  }

  /**
   * Select capabilities matching a predicate, sorted by a scoring function.
   * This is the ground floor of election — the caller supplies the scorer.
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
    return withFileLockSync(this.tasksFile, () => this._tasksUnlocked());
  }

  _tasksUnlocked() {
    const currentStat = existsSync(this.tasksFile) ? statSync(this.tasksFile) : null;
    if (this._cache?.tasks && currentStat && this._tasksStat?.size === currentStat.size && this._tasksStat?.mtimeMs === currentStat.mtimeMs) {
      return this._cache.tasks;
    }
    const map = new Map();
    for (const line of this._readAll(this.tasksFile)) {
      if (!line.id) continue;
      map.set(line.id, { ...(map.get(line.id) || {}), ...line });
    }
    this._cache = { ...(this._cache || {}), tasks: map };
    this._tasksStat = currentStat;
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
