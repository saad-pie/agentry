import { createHash } from "node:crypto";
import { mkdirSync, chmodSync, lstatSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { Runtime } from "../runtime.mjs";
import { loadConfig } from "../config.mjs";

export class TenantRuntimeRegistry {
  constructor({ baseDir, sharedCapabilitiesDir, runtimeFactory = config => new Runtime({ config }), startRuntime = true } = {}) {
    this.baseDir = resolve(baseDir || loadConfig().dir);
    this.runtimeFactory = runtimeFactory;
    this.startRuntime = startRuntime;
    this.runtimes = new Map();
    this.pending = new Map();
    this.closed = false;
    mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    const baseStat = lstatSync(this.baseDir);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) throw new Error("Agentry data directory must be a private real directory");
    chmodSync(this.baseDir, 0o700);
    const securedBaseStat = lstatSync(this.baseDir);
    if (securedBaseStat.isSymbolicLink() || !securedBaseStat.isDirectory() || (securedBaseStat.mode & 0o077) !== 0) throw new Error("Agentry data directory permissions could not be secured");
    this.baseReal = realpathSync(this.baseDir);
    if (this.baseReal !== this.baseDir) throw new Error("Agentry data directory cannot resolve through a symbolic link");
    this.sharedCapabilitiesDir = resolve(sharedCapabilitiesDir || join(this.baseDir, "shared-capabilities"));
    mkdirSync(this.sharedCapabilitiesDir, { recursive: true, mode: 0o700 });
    if (lstatSync(this.sharedCapabilitiesDir).isSymbolicLink()) throw new Error("shared capability directory cannot be a symbolic link");
    chmodSync(this.sharedCapabilitiesDir, 0o700);
    const sharedReal = realpathSync(this.sharedCapabilitiesDir);
    if (sharedReal !== this.sharedCapabilitiesDir) throw new Error("shared capability directory cannot resolve through a symbolic link");
    const sharedRel = relative(this.baseReal, sharedReal);
    if (!sharedRel || sharedRel.startsWith("..") || isAbsolute(sharedRel)) throw new Error("shared capability directory must remain inside the Agentry data directory");
    this.tenantsRoot = join(this.baseDir, "tenants");
    mkdirSync(this.tenantsRoot, { recursive: true, mode: 0o700 });
    if (lstatSync(this.tenantsRoot).isSymbolicLink()) throw new Error("tenant root cannot be a symbolic link");
    chmodSync(this.tenantsRoot, 0o700);
    this.tenantsRootReal = realpathSync(this.tenantsRoot);
    const tenantsRel = relative(this.baseReal, this.tenantsRootReal);
    if (!tenantsRel || tenantsRel.startsWith("..") || isAbsolute(tenantsRel)) {
      throw new Error("tenant root escapes Agentry data directory");
    }
  }

  _tenantDir(tenantId) {
    if (typeof tenantId !== "string" || !tenantId.trim() || tenantId.length > 256 || /[\u0000-\u001f\u007f]/.test(tenantId)) {
      const error = new Error("authenticated tenant_id must be a non-empty string of at most 256 characters");
      error.code = "INVALID_TENANT";
      throw error;
    }
    const digest = createHash("sha256").update(tenantId).digest("hex");
    return join(this.tenantsRootReal, digest);
  }

  _userDir(tenantId, userId) {
    if (typeof userId !== "string" || !userId.trim() || userId.length > 256 || /[\u0000-\u001f\u007f]/.test(userId)) {
      const error = new Error("authenticated user_id must be a non-empty string of at most 256 characters");
      error.code = "INVALID_USER";
      throw error;
    }
    const tenantDir = this._tenantDir(tenantId);
    mkdirSync(tenantDir, { recursive: true, mode: 0o700 });
    if (lstatSync(tenantDir).isSymbolicLink()) throw new Error("tenant runtime directory cannot be a symbolic link");
    chmodSync(tenantDir, 0o700);
    const tenantReal = realpathSync(tenantDir);
    const tenantRel = relative(this.tenantsRootReal, tenantReal);
    if (!tenantRel || tenantRel.startsWith("..") || isAbsolute(tenantRel)) {
      throw new Error("tenant runtime directory escapes tenant root");
    }
    const usersRoot = join(tenantReal, "users");
    mkdirSync(usersRoot, { recursive: true, mode: 0o700 });
    if (lstatSync(usersRoot).isSymbolicLink()) throw new Error("tenant users directory cannot be a symbolic link");
    chmodSync(usersRoot, 0o700);
    const usersReal = realpathSync(usersRoot);
    const usersRel = relative(tenantReal, usersReal);
    if (!usersRel || usersRel.startsWith("..") || isAbsolute(usersRel)) {
      throw new Error("tenant users directory escapes tenant root");
    }
    const userDir = join(usersReal, createHash("sha256").update(userId).digest("hex"));
    mkdirSync(userDir, { recursive: true, mode: 0o700 });
    if (lstatSync(userDir).isSymbolicLink()) throw new Error("user runtime directory cannot be a symbolic link");
    chmodSync(userDir, 0o700);
    const userReal = realpathSync(userDir);
    const userRel = relative(usersReal, userReal);
    if (!userRel || userRel.startsWith("..") || isAbsolute(userRel)) {
      throw new Error("user runtime directory escapes tenant users directory");
    }
    return userReal;
  }

  async get(tenantId, userId = null) {
    if (this.closed) throw new Error("tenant runtime registry is closed");
    this._tenantDir(tenantId);
    if (userId !== null && (typeof userId !== "string" || !userId.trim() || userId.length > 256 || /[\u0000-\u001f\u007f]/.test(userId))) {
      const error = new Error("authenticated user_id must be a non-empty string of at most 256 characters");
      error.code = "INVALID_USER";
      throw error;
    }
    const key = userId === null ? tenantId : JSON.stringify([tenantId, userId]);
    if (this.runtimes.has(key)) return this.runtimes.get(key);
    if (this.pending.has(key)) return this.pending.get(key);

    const pending = (async () => {
      const dir = userId === null ? this._tenantDir(tenantId) : this._userDir(tenantId, userId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (lstatSync(dir).isSymbolicLink()) throw new Error("runtime directory cannot be a symbolic link");
      chmodSync(dir, 0o700);
      const runtimeReal = realpathSync(dir);
      const allowedRoot = userId === null ? this.tenantsRootReal : realpathSync(join(this._tenantDir(tenantId), "users"));
      const runtimeRel = relative(allowedRoot, runtimeReal);
      if (!runtimeRel || runtimeRel.startsWith("..") || isAbsolute(runtimeRel)) {
        throw new Error("runtime directory escapes its isolation root");
      }
      const config = loadConfig({
        dir: runtimeReal,
        tenantId,
        userId,
        sharedCapabilitiesDir: this.sharedCapabilitiesDir,
      });
      const runtime = await this.runtimeFactory(config, key);
      try {
        await runtime.boot();
        if (this.closed) throw new Error("tenant runtime registry closed during startup");
        if (this.startRuntime) runtime.start();
        this.runtimes.set(key, runtime);
        return runtime;
      } catch (error) {
        try { runtime.stop(); } catch {}
        throw error;
      }
    })();

    this.pending.set(key, pending);
    try { return await pending; }
    finally { this.pending.delete(key); }
  }

  async forTenant(tenantId) {
    const runtime = await this.get(tenantId);
    return {
      ...runtime.deps,
      runtime,
      invoke: (capabilityId, input, context = {}) =>
        runtime.invoke(capabilityId, input, { ...context, tenant: tenantId }),
    };
  }

  async forPrincipal(principal) {
    if (!principal || typeof principal !== "object") {
      throw new TypeError("authenticated principal is required");
    }
    const { tenant_id: tenantId, user_id: userId } = principal;
    if (typeof tenantId !== "string" || !tenantId.trim()) {
      const error = new Error("authenticated principal requires a non-empty tenant_id");
      error.code = "INVALID_TENANT";
      throw error;
    }
    if (typeof userId !== "string" || !userId.trim() || userId.length > 256 || /[\u0000-\u001f\u007f]/.test(userId)) {
      const error = new Error("authenticated principal requires a valid non-empty user_id");
      error.code = "INVALID_USER";
      throw error;
    }
    const runtime = await this.get(tenantId, userId);
    return {
      ...runtime.deps,
      runtime,
      invoke: (capabilityId, input, context = {}) => runtime.invoke(capabilityId, input, {
        ...context,
        tenant: tenantId,
        user_id: userId,
        request_id: principal.request_id,
        roles: principal.roles,
        principal,
      }),
    };
  }

  close() {
    this.closed = true;
    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
    this.pending.clear();
  }
}
