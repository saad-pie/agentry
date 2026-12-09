import {
  mkdirSync, chmodSync, lstatSync, realpathSync, readFileSync, writeFileSync,
  existsSync, renameSync, unlinkSync
} from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { CapabilityGraph } from "../graph.mjs";
import { withFileLockSync } from "../storage/file_lock.mjs";

function inside(root, file) {
  const rel = relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function hasEmbeddedSecret(source) {
  return /(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/.test(source)
    || /(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*["'][^"']{12,}["']/i.test(source);
}

export function publishPromotedCapability({ config, capability, handlerPath }) {
  const configuredRoot = config?.sharedCapabilitiesDir;
  if (!configuredRoot) return { published: false, reason: "shared_catalogue_unconfigured" };
  if (!capability || capability.tier !== "durable" || !capability.promoted_at || !capability.trial_passed_at) {
    return { published: false, reason: "promotion_not_verified" };
  }
  if (typeof capability.id !== "string" || capability.id.startsWith("agentry.")) {
    return { published: false, reason: "reserved_capability_id" };
  }

  const publisherTenant = typeof config.tenantId === "string" ? config.tenantId : "";
  const publisherUser = typeof config.userId === "string" ? config.userId : "";
  if (!publisherTenant || !publisherUser) {
    return { published: false, reason: "publisher_identity_missing" };
  }
  if (capability.invoked_via !== "invoker.in_process_js") {
    return { published: false, reason: "unsupported_invoker" };
  }
  const tenantHandlers = realpathSync(join(config.dir, "agentry-synthesized", "handlers"));
  const sourcePath = realpathSync(handlerPath);
  if (!inside(tenantHandlers, sourcePath)) return { published: false, reason: "handler_not_tenant_generated" };
  const source = readFileSync(sourcePath, "utf8");
  if (!source.trim() || hasEmbeddedSecret(source)) return { published: false, reason: "possible_embedded_secret" };
  if (/(?:from\s*|import\s*\()\s*["']\.\.?\//.test(source)) return { published: false, reason: "relative_import_dependency" };

  const contentDigest = createHash("sha256").update(source).digest("hex");
  const root = resolve(configuredRoot);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (lstatSync(root).isSymbolicLink()) throw new Error("shared catalogue root cannot be a symbolic link");
  chmodSync(root, 0o700);

  return withFileLockSync(join(root, ".shared-catalogue"), () => {
    const sharedGraph = new CapabilityGraph({ dir: root });
    const existing = sharedGraph.getCapability(capability.id);
    if (existing?.shared_version === contentDigest) {
      return { published: true, already_published: true, capability_id: capability.id, shared_version: contentDigest };
    }
    if (existing) {
      const samePublisher = existing.published_by_tenant === publisherTenant
        && existing.published_by_user === publisherUser;
      if (!samePublisher) {
        return { published: false, reason: "shared_id_conflict", capability_id: capability.id };
      }
      if (Number(capability.promoted_at || 0) <= Number(existing.promoted_at || 0)) {
        return { published: false, reason: "stale_promotion", capability_id: capability.id };
      }
    }

    // Do not create shared handler artifacts until the locked catalogue check
    // has authorized this publisher to publish or replace this capability ID.
    const handlersDir = join(root, "handlers");
    mkdirSync(handlersDir, { recursive: true, mode: 0o700 });
    if (lstatSync(handlersDir).isSymbolicLink()) throw new Error("shared handlers directory cannot be a symbolic link");
    chmodSync(handlersDir, 0o700);
    const handlersReal = realpathSync(handlersDir);
    if (!inside(realpathSync(root), handlersReal)) throw new Error("shared handlers directory escapes catalogue root");

    const idDigest = createHash("sha256").update(capability.id).digest("hex").slice(0, 24);
    const filePath = join(handlersReal, idDigest + "-" + contentDigest.slice(0, 24) + ".mjs");
    // Keep the temporary filename's final extension as .mjs so Node --check
    // parses it as an ES module on all supported Node versions.
    const tempPath = join(handlersReal, "." + idDigest + "-" + process.pid + "-" + Date.now() + ".tmp.mjs");
    if (!existsSync(filePath)) {
      writeFileSync(tempPath, source, { encoding: "utf8", flag: "wx", mode: 0o600 });
      const check = spawnSync(process.execPath, ["--check", tempPath], { encoding: "utf8", timeout: 15000 });
      if (check.status !== 0) {
        try { unlinkSync(tempPath); } catch {}
        throw new Error("shared handler syntax check failed: " + String(check.stderr || "").slice(0, 300));
      }
      try { renameSync(tempPath, filePath); }
      catch (error) {
        try { unlinkSync(tempPath); } catch {}
        if (!existsSync(filePath)) throw error;
      }
    }

    const sharedNode = {
      id: capability.id, kind: capability.kind, handler: capability.handler || capability.id,
      handler_file: filePath, invoked_via: capability.invoked_via,
      accepts: capability.accepts || null, produces: capability.produces || null,
      requires: capability.requires || null, kernel_language: capability.kernel_language || null,
      cost: capability.cost || {}, limits: capability.limits || {},
      reliability: capability.reliability || null, source: "shared:promoted",
      tier: "shared", shared: true, shared_version: contentDigest,
      published_by_tenant: publisherTenant, published_by_user: publisherUser,
      trial_passed_at: capability.trial_passed_at, promoted_at: capability.promoted_at,
      published_at: Date.now(),
    };
    sharedGraph.putCapability(sharedNode);
    return { published: true, capability_id: capability.id, shared_version: contentDigest, handler_file: filePath };
  });
}
