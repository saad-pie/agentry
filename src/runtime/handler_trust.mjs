import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errors } from "../errors.mjs";

const BUILTIN_HANDLERS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../handlers");

function isWithinPath(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export function assertTrustedHandlerPath(capabilityId, filePath) {
  try {
    if (typeof filePath !== "string" || !filePath) throw new Error("handler path is required");
    const trustedRoot = realpathSync(BUILTIN_HANDLERS_DIR);
    const abs = realpathSync(resolve(filePath));
    if (!statSync(abs).isFile() || !isWithinPath(trustedRoot, abs)) {
      throw new Error("handler path is outside the built-in handler tree");
    }
    return abs;
  } catch {
    throw errors.forbidden(
      capabilityId,
      "dynamic handler execution is disabled until an OS/container sandbox provider is integrated",
      { reason: "sandbox_required" },
    );
  }
}
