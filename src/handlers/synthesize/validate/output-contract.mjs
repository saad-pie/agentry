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
const VALID_TYPES = new Set([
  "string", "non_empty_string", "number", "boolean", "object", "array",
  "url", "file_ref", "base64",
]);

export function validateOutputContractDefinition(contract) {
  const failures = [];
  if (!isRecord(contract)) {
    return { ok: false, failures: [{ code: "OUTPUT_CONTRACT_INVALID" }] };
  }
  for (const key of ["required", "forbidden"]) {
    if (contract[key] !== undefined
        && (!Array.isArray(contract[key])
          || contract[key].some(path => typeof path !== "string" || !path.trim()))) {
      failures.push({ code: "OUTPUT_CONTRACT_INVALID", path: key });
    }
  }
  for (const key of ["types", "equals", "contains"]) {
    if (contract[key] !== undefined && !isRecord(contract[key])) {
      failures.push({ code: "OUTPUT_CONTRACT_INVALID", path: key });
    }
  }
  if (isRecord(contract.types)) {
    for (const [path, type] of Object.entries(contract.types)) {
      if (!path.trim() || typeof type !== "string" || !VALID_TYPES.has(type)) {
        failures.push({ code: "OUTPUT_CONTRACT_INVALID", path });
      }
    }
  }
  if (isRecord(contract.equals) && Object.keys(contract.equals).some(path => !path.trim())) {
    failures.push({ code: "OUTPUT_CONTRACT_INVALID", path: "equals" });
  }
  if (isRecord(contract.contains)) {
    for (const [path, fragment] of Object.entries(contract.contains)) {
      if (!path.trim() || typeof fragment !== "string") {
        failures.push({ code: "OUTPUT_CONTRACT_INVALID", path });
      }
    }
  }
  if (contract.produces !== undefined
      && (!isRecord(contract.produces) || Object.keys(contract.produces).length === 0)) {
    failures.push({ code: "OUTPUT_CONTRACT_INVALID", path: "produces" });
  }
  const ruleCount = (Array.isArray(contract.required) ? contract.required.length : 0)
    + (Array.isArray(contract.forbidden) ? contract.forbidden.length : 0)
    + (isRecord(contract.types) ? Object.keys(contract.types).length : 0)
    + (isRecord(contract.equals) ? Object.keys(contract.equals).length : 0)
    + (isRecord(contract.contains) ? Object.keys(contract.contains).length : 0);
  if (ruleCount === 0) failures.push({ code: "OUTPUT_CONTRACT_EMPTY" });
  return { ok: failures.length === 0, failures };
}

export function validateOutputContract(output, contract) {
  const failures = [];
  const checked = [];
  const definition = validateOutputContractDefinition(contract);
  if (!definition.ok) {
    return { ok: false, failures: definition.failures, checked_count: 0, checked };
  }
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
