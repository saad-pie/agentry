// agentry/src/handlers/synthesize/config.mjs
// v0.53.0 — extracted from agentry.synthesize.mjs.

import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, mkdirSync, chmodSync } from "node:fs";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const HANDLERS_DIR = process.env.AGENTRY_HANDLERS_DIR
  || "/tmp/home/.dsh/agentry-synthesized/handlers";
export const SEEDS_DIR = process.env.AGENTRY_SEEDS_DIR
  || "/tmp/home/.dsh/agentry-synthesized/seeds";

export function synthesisPaths(ctx) {
  if (ctx?.config?.tenantId && ctx?.config?.dir) {
    const baseDir = resolve(ctx.config.dir);
    mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const baseReal = realpathSync(baseDir);
    const base = join(baseDir, "agentry-synthesized");
    const directories = ["handlers", "seeds", "references"].map(name => join(base, name));
    mkdirSync(base, { recursive: true, mode: 0o700 });
    if (lstatSync(base).isSymbolicLink()) throw new Error("tenant synthesis root cannot be a symbolic link");
    chmodSync(base, 0o700);
    const synthesisReal = realpathSync(base);
    const synthesisRel = relative(baseReal, synthesisReal);
    if (synthesisRel.startsWith("..") || isAbsolute(synthesisRel)) throw new Error("tenant synthesis root escapes runtime directory");
    for (const directory of directories) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (lstatSync(directory).isSymbolicLink()) throw new Error("tenant synthesis directories cannot be symbolic links");
      chmodSync(directory, 0o700);
      const directoryReal = realpathSync(directory);
      const rel = relative(synthesisReal, directoryReal);
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("tenant synthesis directory escapes synthesis root");
    }
    return {
      handlersDir: directories[0],
      seedsDir: directories[1],
      outcomesFile: join(base, "outcomes.jsonl"),
      referencesDir: directories[2],
    };
  }
  return {
    handlersDir: HANDLERS_DIR,
    seedsDir: SEEDS_DIR,
    outcomesFile: process.env.AGENTRY_OUTCOMES_FILE || "/tmp/home/.dsh/agentry-synthesized/outcomes.jsonl",
    referencesDir: process.env.AGENTRY_REFERENCES_DIR || "/tmp/home/.dsh/agentry-synthesized/references",
  };
}
export const MAX_README_CHARS = 12000;
export const MAX_MANIFEST_CHARS = 4000;

export const INSTALLER_PATH = join(HERE, "..", "..", "runtime", "installer.mjs").replace(/\\/g, "/");
export const SKILL_RUNNER_PATH = join(HERE, "..", "..", "runtime", "skill_runner.mjs").replace(/\\/g, "/");

// v0.56.45 — AnyRouter primary (1M ctx). Free models, 532 tok/s.
// v0.60.0-phase2.1 — Coarena primary (Sonnet). Best cost/quality for codegen.
export const MODEL_CHAIN = [
  { provider: "coarena", model: "claude-sonnet-5-5" },
  { provider: "groq", model: "openai/gpt-oss-120b" },
  { provider: "orcarouter", model: "tencent/hy4-preview-free" },
  { provider: "orcarouter", model: "z-ai/glm-5.3-flash-free" },
  { provider: "google", model: "gemini-2.5-flash" },
];


export function capabilityFileName(capabilityId, extension = ".mjs", prefix = "") {
  if (typeof capabilityId !== "string" || !capabilityId.trim() || capabilityId.length > 512) {
    const error = new Error("capability id must be a non-empty string of at most 512 characters");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  const digest = createHash("sha256").update(capabilityId).digest("hex");
  return `${prefix}${digest}${extension}`;
}

export function capabilityHandlerPath(ctx, capabilityId, prefix = "") {
  const { handlersDir } = synthesisPaths(ctx);
  return assertHandlerPath(ctx, join(handlersDir, capabilityFileName(capabilityId, ".mjs", prefix)));
}

export function capabilitySeedPath(ctx, capabilityId, prefix = "") {
  const { seedsDir } = synthesisPaths(ctx);
  return assertSeedPath(ctx, join(seedsDir, capabilityFileName(capabilityId, ".json", prefix)));
}


export function assertHandlerPath(ctx, handlerPath) {
  if (typeof handlerPath !== "string" || !handlerPath) {
    const error = new Error("handler path must be a non-empty string");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  const { handlersDir } = synthesisPaths(ctx);
  mkdirSync(handlersDir, { recursive: true, mode: 0o700 });
  const root = resolve(handlersDir);
  if (lstatSync(root).isSymbolicLink()) throw new Error("handlers directory cannot be a symbolic link");
  const candidate = resolve(handlerPath);
  const rel = relative(root, candidate);
  if (!rel || rel.includes("/") || rel.includes("\\") || rel.startsWith("..") || isAbsolute(rel)) {
    const error = new Error("handler path must be a file inside the configured handlers directory");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  if (existsSync(candidate)) {
    if (lstatSync(candidate).isSymbolicLink()) {
      const error = new Error("handler path cannot be a symbolic link");
      error.code = "INVALID_REQUEST";
      throw error;
    }
    const realRoot = realpathSync(root);
    const realCandidate = realpathSync(candidate);
    const realRel = relative(realRoot, realCandidate);
    if (realRel.startsWith("..") || isAbsolute(realRel)) {
      const error = new Error("handler path resolves outside the configured handlers directory");
      error.code = "INVALID_REQUEST";
      throw error;
    }
  }
  return candidate;
}


export function assertSeedPath(ctx, seedPath) {
  if (typeof seedPath !== "string" || !seedPath) {
    const error = new Error("seed path must be a non-empty string");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  const { seedsDir } = synthesisPaths(ctx);
  mkdirSync(seedsDir, { recursive: true, mode: 0o700 });
  const root = resolve(seedsDir);
  if (lstatSync(root).isSymbolicLink()) throw new Error("seeds directory cannot be a symbolic link");
  const candidate = resolve(seedPath);
  const rel = relative(root, candidate);
  if (!rel || rel.includes("/") || rel.includes("\\") || rel.startsWith("..") || isAbsolute(rel)) {
    const error = new Error("seed path must be a file inside the configured seeds directory");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  if (existsSync(candidate)) {
    if (lstatSync(candidate).isSymbolicLink()) {
      const error = new Error("seed path cannot be a symbolic link");
      error.code = "INVALID_REQUEST";
      throw error;
    }
    const realRoot = realpathSync(root);
    const realCandidate = realpathSync(candidate);
    const realRel = relative(realRoot, realCandidate);
    if (realRel.startsWith("..") || isAbsolute(realRel)) {
      const error = new Error("seed path resolves outside the configured seeds directory");
      error.code = "INVALID_REQUEST";
      throw error;
    }
  }
  return candidate;
}
