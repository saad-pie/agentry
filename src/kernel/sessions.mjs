// agentry/src/kernel/sessions.mjs
//
// Session store. Each tenant/session has a distinct workspace root,
// cwd, environment and process ownership boundary.

import { existsSync, mkdirSync, chmodSync, readFileSync, writeFileSync, realpathSync, lstatSync, openSync, writeSync, fsyncSync, closeSync, renameSync, unlinkSync, readdirSync, rmSync } from "node:fs";
import { join, resolve, normalize, relative, isAbsolute, dirname, basename } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { withFileLockSync } from "../storage/file_lock.mjs";
import { readTextNoFollow } from "../storage/read_text.mjs";

function tenantDigest(tenantId) {
  return createHash("sha256").update(String(tenantId)).digest("hex");
}

function userDigest(userId) {
  return createHash("sha256").update(String(userId)).digest("hex");
}

export function sessionOwnershipKey({ session, tenant_id, user_id }) {
  return JSON.stringify([tenant_id || "local", user_id || null, session]);
}

function sessionKey(id, tenantId = "local", userId = null) {
  if (userId !== null) return tenantDigest(tenantId) + ":" + userDigest(userId) + ":" + id;
  return tenantId === "local" ? id : tenantDigest(tenantId) + ":" + id;
}

const SESSION_DIR_NAME = "sessions";
const WORK_DIR_NAME = "work";

export function sessionTempRootPath(sessionRoot) {
  const absolute = resolve(sessionRoot);
  return join(dirname(absolute), ".agentry-tmp-" + basename(absolute));
}

export class SessionStore {
  constructor({ root }) {
    if (!root) throw new Error("SessionStore requires root");
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (lstatSync(this.root).isSymbolicLink()) throw new Error("session store root cannot be a symbolic link");
    this.rootReal = realpathSync(this.root);
    this.sessionsFile = join(this.root, SESSION_DIR_NAME, "index.json");
    this.workRoot = join(this.root, WORK_DIR_NAME);
    this.trashRoot = join(this.workRoot, ".trash");
    const sessionsDir = join(this.root, SESSION_DIR_NAME);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    if (lstatSync(sessionsDir).isSymbolicLink()) throw new Error("session index directory cannot be a symbolic link");
    chmodSync(sessionsDir, 0o700);
    this.sessionsDirReal = realpathSync(sessionsDir);
    if (relative(this.rootReal, this.sessionsDirReal).startsWith("..")) throw new Error("session index directory escapes configured root");
    mkdirSync(this.workRoot, { recursive: true, mode: 0o700 });
    if (lstatSync(this.workRoot).isSymbolicLink()) throw new Error("session work root cannot be a symbolic link");
    chmodSync(this.workRoot, 0o700);
    this.workRootReal = realpathSync(this.workRoot);
    if (relative(this.rootReal, this.workRootReal).startsWith("..")) throw new Error("session work root escapes configured root");
    mkdirSync(this.trashRoot, { recursive: true, mode: 0o700 });
    if (lstatSync(this.trashRoot).isSymbolicLink()) throw new Error("session trash root cannot be a symbolic link");
    this.trashRootReal = realpathSync(this.trashRoot);
    if (relative(this.workRootReal, this.trashRootReal).startsWith("..")) throw new Error("session trash root escapes work root");
    this._withStoreLock(() => this._cache);
  }

  _assertSessionRoot(session) {
    if (!session || typeof session.root !== "string") throw new Error("invalid session root");
    const rel = relative(this.workRoot, resolve(session.root));
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      const error = new Error("session root escapes work root");
      error.code = "NOT_FOUND";
      throw error;
    }
    let current = this.workRoot;
    for (const part of rel.split(/[\\/]+/).filter(Boolean)) {
      current = join(current, part);
      let stat;
      try { stat = lstatSync(current); }
      catch (error) {
        if (error?.code === "ENOENT") {
          const missing = new Error("session root is missing");
          missing.code = "NOT_FOUND";
          throw missing;
        }
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        const error = new Error("session root contains an invalid path component");
        error.code = "NOT_FOUND";
        throw error;
      }
    }
    const real = realpathSync(session.root);
    const realRel = relative(this.workRootReal, real);
    if (realRel.startsWith("..") || isAbsolute(realRel)) {
      const error = new Error("session root escapes work root");
      error.code = "NOT_FOUND";
      throw error;
    }
    return real;
  }

  _assertStoreRoots() {
    const roots = [
      [this.root, this.rootReal, "session store root"],
      [join(this.root, SESSION_DIR_NAME), this.sessionsDirReal, "session index directory"],
      [this.workRoot, this.workRootReal, "session work root"],
      [this.trashRoot, this.trashRootReal, "session trash root"],
    ];
    for (const [path, expectedReal, label] of roots) {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(path) !== expectedReal) {
        const error = new Error(`${label} was replaced or redirected`);
        error.code = "STORAGE_PATH_INVALID";
        throw error;
      }
    }
  }

  _withStoreLock(callback) {
    this._assertStoreRoots();
    return withFileLockSync(this.sessionsFile, () => {
      this._assertStoreRoots();
      this._cache = this._load();
      return callback();
    });
  }

  _load() {
    try {
      const stat = lstatSync(this.sessionsFile);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        const cause = new Error("session index must be a regular non-symlink file");
        cause.code = "STORAGE_PATH_INVALID";
        throw cause;
      }
      const raw = readTextNoFollow(this.sessionsFile, "utf8");
      const obj = JSON.parse(raw);
      return new Map(Object.entries(obj));
    } catch (cause) {
      if (cause?.code === "ENOENT") return new Map();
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
      const bytes = Buffer.from(payload, "utf8");
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset, null);
        if (written <= 0) {
          const error = new Error("session index write made no forward progress");
          error.code = "WRITE_FAILED";
          throw error;
        }
        offset += written;
      }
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

  get(id, tenantId = "local", userId = null) {
    return this._withStoreLock(() => {
      const s = this._cache.get(sessionKey(id, tenantId, userId)) || null;
      if (s) {
        this._assertSessionRoot(s);
        const tempRoot = join(s.root, ".tmp");
        mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
        const tempStat = lstatSync(tempRoot);
        if (tempStat.isSymbolicLink() || !tempStat.isDirectory()) {
          const error = new Error("session temporary directory must be a real directory");
          error.code = "NOT_FOUND";
          throw error;
        }
        this._assertSessionRoot(s);
        const now = Date.now();
        if (now - (s.last_used_at || 0) >= 30_000) {
          s.last_used_at = now;
          this._persist();
        }
      }
      return s;
    });
  }

  list(tenantId = "local", userId = null) {
    return this._withStoreLock(() => Array.from(this._cache.values())
      .filter(session => (session.tenant_id || "local") === tenantId
        && (session.user_id || null) === userId));
  }

  forTenant(tenantId) {
    if (typeof tenantId !== "string" || !tenantId.trim() || tenantId.length > 256 || /[\u0000-\u001f\u007f]/.test(tenantId)) {
      throw new Error("SessionStore.forTenant requires a tenant id");
    }
    return {
      tenant_id: tenantId,
      get: id => this.get(id, tenantId),
      list: () => this.list(tenantId),
      create: options => this.create({ ...options, tenant_id: tenantId, user_id: null }),
      touch: id => this.touch(id, tenantId),
      setCwd: (id, cwd) => this.setCwd(id, cwd, tenantId),
      setEnv: (id, key, value) => this.setEnv(id, key, value, tenantId),
      resolvePath: (id, path) => this.resolvePath(id, path, tenantId),
    };
  }

  forPrincipal(principal) {
    if (!principal || typeof principal !== "object"
      || typeof principal.tenant_id !== "string" || !principal.tenant_id.trim()
      || typeof principal.user_id !== "string" || !principal.user_id.trim()
      || principal.tenant_id.length > 256 || principal.user_id.length > 256
      || /[\u0000-\u001f\u007f]/.test(principal.tenant_id)
      || /[\u0000-\u001f\u007f]/.test(principal.user_id)) {
      throw new Error("SessionStore.forPrincipal requires trusted tenant_id and user_id");
    }
    const tenantId = principal.tenant_id;
    const userId = principal.user_id;
    return {
      tenant_id: tenantId,
      user_id: userId,
      get: id => this.get(id, tenantId, userId),
      list: () => this.list(tenantId, userId),
      create: options => this.create({ ...options, tenant_id: tenantId, user_id: userId }),
      touch: id => this.touch(id, tenantId, userId),
      setCwd: (id, cwd) => this.setCwd(id, cwd, tenantId, userId),
      setEnv: (id, key, value) => this.setEnv(id, key, value, tenantId, userId),
      resolvePath: (id, path) => this.resolvePath(id, path, tenantId, userId),
    };
  }

  create({ id, cwd = ".", env = {}, tenant_id = "local", user_id = null } = {}) {
    const sid = id || `sess_${randomBytes(8).toString("hex")}`;
    if (typeof sid !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(sid) || sid === "." || sid === "..") {
      const e = new Error(`session.create: invalid session id: ${sid}`);
      e.code = "INVALID_REQUEST";
      throw e;
    }
    if (typeof tenant_id !== "string" || !tenant_id.trim() || tenant_id.length > 256 || /[\u0000-\u001f\u007f]/.test(tenant_id)) {
      const e = new Error("session.create: invalid tenant_id");
      e.code = "INVALID_REQUEST";
      throw e;
    }
    if (user_id !== null && (typeof user_id !== "string" || !user_id.trim() || user_id.length > 256 || /[\\u0000-\\u001f\\u007f]/.test(user_id))) {
      const e = new Error("session.create: invalid user_id");
      e.code = "INVALID_REQUEST";
      throw e;
    }
    return this._withStoreLock(() => {
      const key = sessionKey(sid, tenant_id, user_id);
      if (this._cache.has(key)) return { created: false, session: this._cache.get(key) };
      const sessionRoot = user_id !== null
        ? join(this.workRoot, tenantDigest(tenant_id), "users", userDigest(user_id), sid)
        : tenant_id === "local"
          ? join(this.workRoot, sid)
          : join(this.workRoot, tenantDigest(tenant_id), sid);
      const parentRel = relative(this.workRoot, dirname(sessionRoot));
      if (parentRel.startsWith("..") || isAbsolute(parentRel)) throw new Error("session parent escapes work root");
      let parentPath = this.workRoot;
      for (const part of parentRel.split(/[\\/]+/).filter(Boolean)) {
        parentPath = join(parentPath, part);
        try {
          const stat = lstatSync(parentPath);
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("session parent contains an invalid path component");
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
          mkdirSync(parentPath, { mode: 0o700 });
        }
      }
      mkdirSync(sessionRoot, { mode: 0o700 });
      if (lstatSync(sessionRoot).isSymbolicLink() || !lstatSync(sessionRoot).isDirectory()) throw new Error("session root must be a real directory");
      mkdirSync(join(sessionRoot, ".tmp"), { mode: 0o700 });
      const candidate = { root: sessionRoot };
      this._assertSessionRoot(candidate);
      const session = {
        id: sid,
        tenant_id,
        user_id,
        root: sessionRoot,
        cwd,
        env,
        created_at: Date.now(),
        last_used_at: Date.now(),
      };
      this._cache.set(key, session);
      this._persist();
      return { created: true, session };
    });
  }

  touch(id, tenantId = "local", userId = null) {
    return this._withStoreLock(() => {
      const s = this._cache.get(sessionKey(id, tenantId, userId)) || null;
      if (!s) return null;
      s.last_used_at = Date.now();
      this._persist();
      return s;
    });
  }

  setCwd(id, cwd, tenantId = "local", userId = null) {
    return this._withStoreLock(() => {
      const s = this._cache.get(sessionKey(id, tenantId, userId)) || null;
      if (!s) return null;
      s.cwd = cwd;
      s.last_used_at = Date.now();
      this._persist();
      return s;
    });
  }

  setEnv(id, key, value, tenantId = "local", userId = null) {
    return this._withStoreLock(() => {
      const s = this._cache.get(sessionKey(id, tenantId, userId)) || null;
      if (!s) return null;
      if (value === null || value === undefined) delete s.env[key];
      else s.env[key] = String(value);
      s.last_used_at = Date.now();
      this._persist();
      return s;
    });
  }

  /**
   * Reap idle sessions only when no process is using them. The workspace is
   * moved to a seven-day recovery area before eventual deletion. The default
   * session is never reaped.
   */
  reap({
    maxAgeMs = 24 * 60 * 60 * 1000,
    idleMs = 60 * 60 * 1000,
    trashRetentionMs = 7 * 24 * 60 * 60 * 1000,
    protectedSessionIds = new Set(),
    protectedSessionKeys = new Set(),
    now = Date.now(),
  } = {}) {
    return this._withStoreLock(() => {
    // Validate and prune the archive area before removing any session index
    // entries, so a replaced trash root cannot orphan live workspaces.
    this.cleanupTrash({ retentionMs: trashRetentionMs, now });
    const reaped = [];
    const expired = [];
    const previousCache = this._cache;
    const nextCache = new Map(previousCache);
    for (const [key, s] of previousCache.entries()) {
      if (s.id === "default" || protectedSessionIds.has(s.id)
        || protectedSessionKeys.has(sessionOwnershipKey({ session: s.id, tenant_id: s.tenant_id, user_id: s.user_id }))) continue;
      const _created = s.created_at || 0;
      const _lastUsed = s.last_used_at || _created;
      if (now - _created < maxAgeMs) continue;
      if (now - _lastUsed < idleMs) continue;
      nextCache.delete(key);
      expired.push(s);
      reaped.push({ id: s.id, tenant_id: s.tenant_id || "local", user_id: s.user_id || null, age_ms: now - _created, idle_ms: now - _lastUsed });
    }
    if (reaped.length > 0) {
      this._cache = nextCache;
      try {
        this._persist();
      } catch (error) {
        this._cache = previousCache;
        throw error;
      }
    }
    // Previously archived workspaces were pruned before mutating the index.
    for (const session of expired) {
      if (!existsSync(session.root)) continue;
      const ownerPart = session.user_id ? `-${userDigest(session.user_id)}` : "";
      const archiveName = `${tenantDigest(session.tenant_id || "local")}${ownerPart}-${session.id}-${now}`;
      try {
        this._assertSessionRoot(session);
        const trashStat = lstatSync(this.trashRoot);
        if (trashStat.isSymbolicLink() || !trashStat.isDirectory()
          || realpathSync(this.trashRoot) !== this.trashRootReal) {
          throw new Error("session trash root was replaced");
        }
        renameSync(session.root, join(this.trashRoot, archiveName));
        const tempRoot = sessionTempRootPath(session.root);
        try {
          const tempStat = lstatSync(tempRoot);
          if (tempStat.isSymbolicLink() || !tempStat.isDirectory()) {
            throw new Error("session temporary root is not a real directory");
          }
          const tempReal = realpathSync(tempRoot);
          if (dirname(tempReal) !== dirname(session.root) || basename(tempReal) !== basename(tempRoot)) {
            throw new Error("session temporary root escaped its private parent");
          }
          rmSync(tempRoot, { recursive: true, force: true });
        } catch (tempError) {
          if (tempError?.code !== "ENOENT") {
            const record = reaped.find(item => item.id === session.id
              && item.tenant_id === (session.tenant_id || "local")
              && item.user_id === (session.user_id || null));
            if (record) record.temp_cleanup_error = tempError.message;
          }
        }
      } catch (error) {
        const record = reaped.find(item => item.id === session.id
          && item.tenant_id === (session.tenant_id || "local")
          && item.user_id === (session.user_id || null));
        this._cache.set(sessionKey(session.id, session.tenant_id || "local", session.user_id || null), session);
        try { this._persist(); }
        catch (persistError) {
          if (record) record.restore_error = persistError.message;
        }
        if (record) record.cleanup_error = error.message;
      }
    }
    return reaped;
    });
  }

  cleanupTrash({ retentionMs = 7 * 24 * 60 * 60 * 1000, now = Date.now() } = {}) {
    const trashStat = lstatSync(this.trashRoot);
    if (trashStat.isSymbolicLink() || !trashStat.isDirectory()
      || realpathSync(this.trashRoot) !== this.trashRootReal) {
      throw new Error("session trash root was replaced");
    }
    let removed = 0;
    for (const name of readdirSync(this.trashRoot)) {
      const path = join(this.trashRoot, name);
      try {
        if (now - lstatSync(path).mtimeMs >= retentionMs) {
          rmSync(path, { recursive: true, force: true });
          removed++;
        }
      } catch { /* preserve entries that cannot be inspected or removed */ }
    }
    return { removed };
  }

  /**
   * Resolve a caller-supplied path against the session's cwd, enforcing
   * that the result stays inside the session root. Returns the absolute
   * path or throws with code=NOT_FOUND.
   */
  resolvePath(sessionId, path, tenantId = "local", userId = null) {
    const s = this.get(sessionId, tenantId, userId);
    if (!s) {
      const e = new Error(`unknown session: ${sessionId}`);
      e.code = "NOT_FOUND";
      throw e;
    }
    this._assertSessionRoot(s);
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
        const _sessionRel = relative(this.workRoot, normalizedRoot);
        const _expectedRoot = resolve(this.workRootReal, _sessionRel);
        if (_realRoot !== _expectedRoot) {
          const e = new Error("session root symlink escape detected");
          e.code = "NOT_FOUND";
          throw e;
        }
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
