// Deterministic logical output-contract checks shared by trial and recovery.
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

function readPath(value, path) {
  return String(path).split(".").reduce((v, key) =>
    v != null && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined, value);
}

function isType(value, type) {
  switch (type) {
    case "string": return typeof value === "string";
    case "non_empty_string": return typeof value === "string" && value.trim().length > 0;
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "url": {
      if (typeof value !== "string" || !value.trim()) return false;
      try { const u = new URL(value); return u.protocol === "https:" || u.protocol === "http:"; }
      catch { return false; }
    }
    case "file_ref":
      return (typeof value === "string" && value.trim().length > 0)
        || (value !== null && typeof value === "object" && ["url", "path", "artifact_id", "id"].some(k => typeof value[k] === "string" && value[k].trim()));
    case "base64":
      return typeof value === "string" && value.length > 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
    default: return false;
  }
}

/**
 * Contract shape:
 * { required: ["download_url"], forbidden: ["pptx_base64"],
 *   types: { download_url: "url" }, equals: { status: "ready" } }
 * Paths may be dotted. No model judgement or network access is performed.
 */
export function validateOutputContract(output, contract) {
  const failures = [];
  const checked = [];
  if (!isRecord(contract)) {
    return { ok: false, failures: [{ code: "OUTPUT_CONTRACT_INVALID" }], checked_count: 0, checked };
  }
  for (const [key, valid] of [
    ["required", Array.isArray(contract.required)],
    ["forbidden", Array.isArray(contract.forbidden)],
    ["types", contract.types === undefined || isRecord(contract.types)],
    ["equals", contract.equals === undefined || isRecord(contract.equals)],
    ["contains", contract.contains === undefined || isRecord(contract.contains)],
  ]) {
    if (contract[key] !== undefined && !valid) failures.push({ code: "OUTPUT_CONTRACT_INVALID", path: key });
  }
  if (failures.length) return { ok: false, failures, checked_count: 0, checked };
  const value = isRecord(output) ? output : {};
  if (!isRecord(output)) failures.push({ code: "OUTPUT_NOT_OBJECT" });
  const ruleCount = (contract.required?.length || 0) + (contract.forbidden?.length || 0)
    + Object.keys(contract.types || {}).length + Object.keys(contract.equals || {}).length
    + Object.keys(contract.contains || {}).length;
  if (ruleCount === 0) return { ok: false, failures: [{ code: "OUTPUT_CONTRACT_EMPTY" }], checked_count: 0, checked };

  for (const path of Array.isArray(contract?.required) ? contract.required : []) {
    const actual = readPath(value, path);
    checked.push({ path, rule: "required" });
    if (actual === undefined || actual === null || actual === "") {
      failures.push({ code: "OUTPUT_REQUIRED_MISSING", path });
    }
  }

  for (const path of Array.isArray(contract?.forbidden) ? contract.forbidden : []) {
    checked.push({ path, rule: "forbidden" });
    if (readPath(value, path) !== undefined) failures.push({ code: "OUTPUT_FORBIDDEN_PRESENT", path });
  }

  for (const [path, type] of Object.entries(contract?.types || {})) {
    const actual = readPath(value, path);
    checked.push({ path, rule: "type", expected: type });
    if (!isType(actual, type)) failures.push({ code: "OUTPUT_TYPE_MISMATCH", path, expected: type });
  }

  for (const [path, expected] of Object.entries(contract?.equals || {})) {
    checked.push({ path, rule: "equals" });
    const actual = readPath(value, path);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      failures.push({ code: "OUTPUT_VALUE_MISMATCH", path, expected });
    }
  }

  for (const [path, fragment] of Object.entries(contract?.contains || {})) {
    checked.push({ path, rule: "contains" });
    const actual = readPath(value, path);
    if (typeof actual !== "string" || !actual.includes(String(fragment))) {
      failures.push({ code: "OUTPUT_CONTENT_MISMATCH", path, contains: String(fragment) });
    }
  }

  return { ok: failures.length === 0, failures, checked_count: checked.length, checked };
}
