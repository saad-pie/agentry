// Deterministic validation and ordering for declarative agent task DAGs.
// Planning is data-only: callers remain responsible for policy checks,
// execution, cancellation, persistence, and result verification.
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function jsonInput(value) {
  if (!isRecord(value)) return { ok: false, reason: "input must be a JSON object" };
  const seen = new Set();
  function inspect(item, depth) {
    if (depth > 20) return "input exceeds maximum nesting depth";
    if (item === null || typeof item === "string" || typeof item === "boolean") return null;
    if (typeof item === "number") return Number.isFinite(item) ? null : "input contains a non-finite number";
    if (typeof item !== "object") return "input contains a non-JSON value";
    if (seen.has(item)) return "input contains a circular reference";
    seen.add(item);
    if (Array.isArray(item)) {
      for (const entry of item) {
        const error = inspect(entry, depth + 1);
        if (error) return error;
      }
    } else {
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) return "input contains a non-plain object";
      for (const [key, entry] of Object.entries(item)) {
        if (["__proto__", "prototype", "constructor"].includes(key)) return "input contains a forbidden object key";
        const error = inspect(entry, depth + 1);
        if (error) return error;
      }
    }
    seen.delete(item);
    return null;
  }
  const invalid = inspect(value, 0);
  if (invalid) return { ok: false, reason: invalid };
  try {
    const encoded = JSON.stringify(value);
    if (encoded.length > 65536) return { ok: false, reason: "input exceeds 64 KiB" };
    return { ok: true, value: JSON.parse(encoded) };
  } catch {
    return { ok: false, reason: "input must be JSON-serializable" };
  }
}

export function orderTaskPlan(agentSpec, input) {
  const errors = [];
  if (!agentSpec || !Array.isArray(agentSpec.capabilities)) {
    return { ok: false, errors: [{ path: "agentSpec.capabilities", message: "validated agent spec is required" }], layers: [] };
  }
  if (!isRecord(input) || !Array.isArray(input.nodes) || input.nodes.length === 0) {
    return { ok: false, errors: [{ path: "nodes", message: "task plan must contain at least one node" }], layers: [] };
  }
  if (input.nodes.length > agentSpec.limits.max_steps) {
    errors.push({ path: "nodes", message: "task plan exceeds agent max_steps" });
  }

  const byId = new Map();
  const nodes = [];
  for (let i = 0; i < input.nodes.length; i++) {
    const raw = input.nodes[i];
    const path = "nodes[" + i + "]";
    if (!isRecord(raw)) {
      errors.push({ path, message: "must be an object" });
      continue;
    }
    if (typeof raw.id !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(raw.id)) {
      errors.push({ path: path + ".id", message: "must be a stable lowercase task ID" });
      continue;
    }
    if (byId.has(raw.id)) errors.push({ path: path + ".id", message: "duplicate task ID" });
    if (typeof raw.capability_id !== "string" || !agentSpec.capabilities.includes(raw.capability_id)) {
      errors.push({ path: path + ".capability_id", message: "capability is not in the agent allowlist" });
    }
    const deps = raw.depends_on === undefined ? [] : raw.depends_on;
    if (!Array.isArray(deps) || deps.some(x => typeof x !== "string" || x === raw.id) || new Set(deps).size !== deps.length) {
      errors.push({ path: path + ".depends_on", message: "must be a unique list of other task IDs" });
    }
    const checkedInput = jsonInput(raw.input === undefined ? {} : raw.input);
    if (!checkedInput.ok) errors.push({ path: path + ".input", message: checkedInput.reason });
    const node = {
      id: raw.id,
      capability_id: raw.capability_id,
      input: checkedInput.ok ? checkedInput.value : {},
      depends_on: Array.isArray(deps) ? [...deps] : [],
      required: raw.required !== false,
    };
    byId.set(raw.id, node);
    nodes.push(node);
  }

  for (const node of nodes) {
    for (const dep of node.depends_on) {
      if (!byId.has(dep)) errors.push({ path: "nodes." + node.id + ".depends_on", message: "unknown dependency: " + dep });
    }
  }
  if (errors.length) return { ok: false, errors, layers: [] };

  const remaining = new Map(nodes.map(node => [node.id, new Set(node.depends_on)]));
  const layers = [];
  const completed = new Set();
  while (remaining.size) {
    const ready = nodes.filter(node => remaining.has(node.id) &&
      [...remaining.get(node.id)].every(dep => completed.has(dep)));
    if (!ready.length) {
      return { ok: false, errors: [{ path: "nodes", message: "task dependency cycle detected" }], layers: [] };
    }
    const width = agentSpec.limits.max_parallel;
    for (let i = 0; i < ready.length; i += width) {
      const batch = ready.slice(i, i + width).map(node => node.id);
      layers.push(batch);
      for (const id of batch) {
        completed.add(id);
        remaining.delete(id);
      }
    }
  }
  return { ok: true, errors: [], layers, nodes };
}
