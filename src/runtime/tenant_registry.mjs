import { createHash } from "node:crypto";
import { mkdirSync, chmodSync, lstatSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { Runtime } from "../runtime.mjs";
import { loadConfig } from "../config.mjs";

export class TenantRuntimeRegistry {
  constructor({ baseDir, runtimeFactory = config => new Runtime({ config }), startRuntime = true } = {}) {
    this.baseDir = resolve(baseDir || loadConfig().dir);
    this.runtimeFactory = runtimeFactory;
    this.startRuntime = startRuntime;
    this.runtimes = new Map();
    this.pending = new Map();
    this.closed = false;
    mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    this.baseReal = realpathSync(this.baseDir);
    this.sharedCapabilitiesDir = join(this.baseDir, "shared-capabilities");
    mkdirSync(this.sharedCapabilitiesDir, { recursive: true, mode: 0o700 });
    if (lstatSync(this.sharedCapabilitiesDir).isSymbolicLink()) throw new Error("shared capability directory cannot be a symbolic link");
    chmodSync(this.sharedCapabilitiesDir, 0o700);
    const sharedReal = realpathSync(this.sharedCapabilitiesDir);
    const sharedRel = relative(this.baseReal, sharedReal);
    if (!sharedRel || sharedRel.startsWith("..") || isAbsolute(sharedRel)) throw new Error("shared capability directory escapes Agentry data directory");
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
    return join(this.baseDir, "tenants", digest);
  }

  async get(tenantId) {
    if (this.closed) throw new Error("tenant runtime registry is closed");
    if (typeof tenantId !== "string") {
      const error = new Error("authenticated tenant_id must be a non-empty string of at most 256 characters");
      error.code = "INVALID_TENANT";
      throw error;
    }
    const key = tenantId;
    this._tenantDir(key);
    if (this.runtimes.has(key)) return this.runtimes.get(key);
    if (this.pending.has(key)) return this.pending.get(key);

    const pending = (async () => {
      const dir = this._tenantDir(key);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (lstatSync(dir).isSymbolicLink()) throw new Error("tenant runtime directory cannot be a symbolic link");
      chmodSync(dir, 0o700);
      const tenantReal = realpathSync(dir);
      const tenantRel = relative(this.tenantsRootReal, tenantReal);
      if (!tenantRel || tenantRel.startsWith("..") || isAbsolute(tenantRel)) {
        throw new Error("tenant runtime directory escapes tenant root");
      }
      const config = loadConfig({ dir: tenantReal, tenantId: key, sharedCapabilitiesDir: this.sharedCapabilitiesDir });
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
    try {
      return await pending;
    } finally {
      this.pending.delete(key);
    }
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

  close() {
    this.closed = true;
    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
    this.pending.clear();
  }
}
