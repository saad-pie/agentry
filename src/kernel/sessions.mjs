// agentry/src/kernel/sessions.mjs
//
// Session store. A session is an isolated workspace for one agent.
// Each session has its own cwd, env, and process table. Filesystems
// are shared under /work by default; a session can be scoped to a
// subdirectory if the caller wants stronger isolation.

import { mkdirSync, existsSync, readFileSync, writeFileSync, realpathSync, openSync, writeSync, fsyncSync, closeSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve, normalize, relative, isAbsolute, dirname } from "node:path";
import { randomBytes } from "node:crypto";

const SESSION_DIR_NAME = "sessions";
const WORK_DIR_NAME = "work";

export class SessionStore {
  constructor({ root }) {
    if (!root) throw new Error("SessionStore requires root");
    this.root = root;
    this.sessionsFile = join(root, SESSION_DIR_NAME, "index.json");
    this.workRoot = join(root, WORK_DIR_NAME);
    mkdirSync(join(root, SESSION_DIR_NAME), { recursive: true });
    mkdirSync(this.workRoot, { recursive: true });
    this._cache = this._load();
  }

  _load() {
    if (!existsSync(this.sessionsFile)) return new Map();
    try {
      const raw = readFileSync(this.sessionsFile, "utf8");
      const obj = JSON.parse(raw);
      return new Map(Object.entries(obj));
    } catch (cause) {
      const error = new Error(`session store is unreadable; refusing to reset ${this.sessionsFile}: ${cause.message}`);
      error.code = "SESSION_STORE_CORRUPT";
      error.cause = cause;
      throw error;
    }
  }

  _persist() {
    const obj = Object.fromEntries(this._cache);
    const payload = JSON.stringify(obj, null, 2);
    const tempFile = `${this.sessionsFile}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    let fd;
    try {
      fd = openSync(tempFile, "wx", 0o600);
      writeSync(fd, payload, null, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tempFile, this.sessionsFile);
      try {
        const dirFd = openSync(dirname(this.sessionsFile), "r");
        try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
      } catch { /* Directory fsync is not supported on every platform. */ }
    } catch (error) {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
      try { unlinkSync(tempFile); } catch {}
      throw error;
    }
  }

  get(id) {
    const s = this._cache.get(id) || null;
    if (s) s.last_used_at = Date.now();
    return s;
  }

  list() {
    return Array.from(this._cache.values());
  }

  create({ id, cwd = ".", env = {} } = {}) {
    const sid = id || `sess_${randomBytes(8).toString("hex")}`;
    if (typeof sid === "string" && (sid.startsWith("/") || sid.split("/").some(s => s === ".."))) {
      const e = new Error(`session.create: absolute or .. rejected: ${sid}`);
      e.code = "INVALID_REQUEST";
      throw e;
    }
    if (this._cache.has(sid)) {
      return { created: false, session: this._cache.get(sid) };
    }
    const sessionRoot = join(this.workRoot, sid);
    mkdirSync(sessionRoot, { recursive: true });
    const session = {
      id: sid,
      root: sessionRoot,
      cwd,
      env,
      created_at: Date.now(),
      last_used_at: Date.now(),
    };
    this._cache.set(sid, session);
    this._persist();
    return { created: true, session };
  }

  touch(id) {
    const s = this._cache.get(id);
    if (!s) return null;
    s.last_used_at = Date.now();
    this._persist();
    return s;
  }

  setCwd(id, cwd) {
    const s = this._cache.get(id);
    if (!s) return null;
    s.cwd = cwd;
    s.last_used_at = Date.now();
    this._persist();
    return s;
  }

  setEnv(id, key, value) {
    const s = this._cache.get(id);
    if (!s) return null;
    if (value === null || value === undefined) {
      delete s.env[key];
    } else {
      s.env[key] = String(value);
    }
    s.last_used_at = Date.now();
    this._persist();
    return s;
  }

  /**
   * v0.56.20 — reap idle sessions. Removes from in-memory map but leaves
   * work/ directory intact (files may still be referenced by artifacts).
   * Called periodically by server.mjs. Conservative: only reaps sessions
   * older than maxAgeMs AND idle longer than idleMs. The "default" session
   * is never reaped.
   */
  reap({ maxAgeMs = 24 * 60 * 60 * 1000, idleMs = 60 * 60 * 1000, now = Date.now() } = {}) {
    const reaped = [];
    for (const [id, s] of this._cache.entries()) {
      if (id === "default") continue;
      const _created = s.created_at || 0;
      const _lastUsed = s.last_used_at || _created;
      if (now - _created < maxAgeMs) continue;
      if (now - _lastUsed < idleMs) continue;
      this._cache.delete(id);
      reaped.push({ id, age_ms: now - _created, idle_ms: now - _lastUsed });
    }
    if (reaped.length > 0) this._persist();
    return reaped;
  }

  /**
   * Resolve a caller-supplied path against the session's cwd, enforcing
   * that the result stays inside the session root. Returns the absolute
   * path or throws with code=NOT_FOUND.
   */
  resolvePath(sessionId, path) {
    const s = this._cache.get(sessionId);
    if (!s) {
      const e = new Error(`unknown session: ${sessionId}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    const base = resolve(s.root, s.cwd);
    const abs = resolve(base, path);
    const normalizedRoot = normalize(s.root);
    const normalizedAbs = normalize(abs);
    const _rel = relative(normalizedRoot, normalizedAbs);
    if (_rel.startsWith("..") || isAbsolute(_rel)) {
      const e = new Error(`path escapes session root: ${path}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    // v0.60.0-phase2 — symlink escape prevention.
    try {
      let _rp = normalizedAbs;
      let _depth = 0;
      while (!existsSync(_rp) && _depth++ < 50) {
        const _parent = dirname(_rp);
        if (_parent === _rp) break;
        _rp = _parent;
      }
      if (existsSync(_rp)) {
        const _real = realpathSync(_rp);
        const _realRoot = realpathSync(normalizedRoot);
        const _realRel = relative(_realRoot, _real);
        if (_realRel.startsWith("..") || isAbsolute(_realRel)) {
          const e = new Error(`symlink escape detected: ${path}`);
          e.code = "NOT_FOUND";
          throw e;
        }
      }
    } catch (e) { if (e.code === "NOT_FOUND") throw e; }
    return normalizedAbs;
  }
}
