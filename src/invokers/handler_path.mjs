import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, lstatSync, realpathSync } from "node:fs";

const BUILTIN_HANDLERS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../handlers");

export function assertExecutableHandlerPath(config, handlerPath) {
  if (typeof handlerPath !== "string" || !handlerPath) {
    const error = new Error("capability handler_file must be a non-empty path");
    error.code = "INVALID_REQUEST";
    throw error;
  }
  const roots = [BUILTIN_HANDLERS_DIR];
  if (config?.tenantId && config?.dir) {
    roots.push(join(config.dir, "agentry-synthesized", "handlers"));
  }
  if (config?.sharedCapabilitiesDir) {
    roots.push(join(config.sharedCapabilitiesDir, "handlers"));
  }
  if (!config?.tenantId || !config?.dir) {
    roots.push(process.env.AGENTRY_HANDLERS_DIR || "/tmp/home/.dsh/agentry-synthesized/handlers");
  }
  const candidate = resolve(handlerPath);
  if (!existsSync(candidate) || lstatSync(candidate).isSymbolicLink()) {
    const error = new Error("handler_file is missing or is a symbolic link");
    error.code = "NOT_FOUND";
    throw error;
  }
  const candidateReal = realpathSync(candidate);
  for (const rootPath of roots) {
    if (!existsSync(rootPath)) continue;
    const rootReal = realpathSync(rootPath);
    const rel = relative(rootReal, candidateReal);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return candidateReal;
  }
  const error = new Error("handler_file is outside the trusted built-in or tenant handlers directory");
  error.code = "INVALID_REQUEST";
  throw error;
}
