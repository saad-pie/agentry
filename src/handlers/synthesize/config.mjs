// agentry/src/handlers/synthesize/config.mjs
// v0.53.0 — extracted from agentry.synthesize.mjs.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const HANDLERS_DIR = process.env.AGENTRY_HANDLERS_DIR
  || "/tmp/home/.dsh/agentry-synthesized/handlers";
export const SEEDS_DIR = process.env.AGENTRY_SEEDS_DIR
  || "/tmp/home/.dsh/agentry-synthesized/seeds";

export function synthesisPaths(ctx) {
  if (ctx?.config?.tenantId && ctx?.config?.dir) {
    const base = join(ctx.config.dir, "agentry-synthesized");
    return {
      handlersDir: join(base, "handlers"),
      seedsDir: join(base, "seeds"),
      outcomesFile: join(base, "outcomes.jsonl"),
      referencesDir: join(base, "references"),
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
  return join(handlersDir, capabilityFileName(capabilityId, ".mjs", prefix));
}

export function capabilitySeedPath(ctx, capabilityId, prefix = "") {
  const { seedsDir } = synthesisPaths(ctx);
  return join(seedsDir, capabilityFileName(capabilityId, ".json", prefix));
}
