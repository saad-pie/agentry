import test from "node:test";
import assert from "node:assert/strict";
import { handlerIsolationError } from "../src/invokers/handler_policy.mjs";
import { loadHandlerFromFile } from "../src/invokers/in_process_js.mjs";
import { runGeneratedHandler, validateWorkerRequirements } from "../src/invokers/handler_worker.mjs";

test("legacy in-process generated-handler loading remains disabled", () => {
  const error = handlerIsolationError("candidate.one", "/tmp/generated/candidate.one.mjs");
  assert.equal(error.code, "HANDLER_ISOLATION_UNAVAILABLE");
  assert.match(error.message, /cannot execute inside the Agentry process/);
  assert.equal(error.capability_id, "candidate.one");
});

test("direct dynamic import of generated handlers is refused", async () => {
  await assert.rejects(
    loadHandlerFromFile("candidate.one", "/tmp/generated/candidate.one.mjs"),
    error => error.code === "HANDLER_ISOLATION_UNAVAILABLE"
  );
});

test("isolated worker validates capability and execution mode before touching files", async () => {
  await assert.rejects(
    runGeneratedHandler({}),
    error => error.code === "VALIDATION_FAILED"
  );
  await assert.rejects(
    runGeneratedHandler({ capability: { id: "candidate.one" }, mode: "debug" }),
    error => error.code === "VALIDATION_FAILED"
  );
});

test("worker capability grants are explicit and limited to the supported bridge", async () => {
  const { validateWorkerCapabilityGrants } = await import("../src/invokers/handler_worker.mjs");
  assert.deepEqual(
    Array.from(validateWorkerCapabilityGrants({
      id: "skill.one", kind: "agent_skill",
      requires: { capability: ["agentry.os", "llm.openai_compat"] },
    })).sort(),
    ["agentry.os", "llm.openai_compat"]
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "skill.two", kind: "agent_skill",
      requires: { capability: ["agentry.os", "agentry.promote", "llm.openai_compat"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "skill.three", kind: "agent_skill",
      requires: { capability: ["agentry.os"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "plan.composed", kind: "tool",
      requires: { capability: ["agentry.os", "helper.fetch", "helper.parse"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  const safeHelperGraph = {
    getCapability(id) {
      return id === "helper.parse" ? {
        id, kind: "tool", invoked_via: "invoker.in_process_js",
        handler_file: "/app/src/handlers/generated/helper.parse.mjs", requires: {},
      } : null;
    },
  };
  assert.deepEqual(
    Array.from(validateWorkerCapabilityGrants({
      id: "plan.with-helper", kind: "tool",
      requires: { capability: ["agentry.os", "helper.parse"] },
    }, safeHelperGraph)).sort(),
    ["agentry.os", "helper.parse"]
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "plan.privileged", kind: "tool",
      requires: { capability: ["agentry.os", "agentry.admin"] },
    }, { getCapability: id => ({
      id, kind: "tool", invoked_via: "invoker.in_process_js",
      handler_file: "/app/src/handlers/generated/admin.mjs",
    }) }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "plan.missing-os", kind: "tool",
      requires: { capability: ["helper.fetch"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "plan.invalid-grant", kind: "tool",
      requires: { capability: ["agentry.os", 42] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
});

test("worker OS RPC pins every operation to the current session", async () => {
  const { normalizeWorkerOsInput } = await import("../src/invokers/handler_worker.mjs");
  assert.deepEqual(
    normalizeWorkerOsInput({ action: "node.run", session: "attacker-session", code: "1+1" }, "current-session"),
    { action: "node.run", session: "current-session", code: "1+1" }
  );
  assert.deepEqual(
    normalizeWorkerOsInput({ action: "session.create", id: "attacker-session" }, "current-session"),
    { action: "session.create", id: "current-session" }
  );
  assert.deepEqual(
    normalizeWorkerOsInput({ action: "fs.head", session: "attacker-session", path: "artifact.bin", bytes: 8 }, "current-session"),
    { action: "fs.head", session: "current-session", path: "artifact.bin", bytes: 8 }
  );
  assert.deepEqual(
    normalizeWorkerOsInput({ action: "fs.mkdir", session: "attacker-session", path: "artifacts" }, "current-session"),
    { action: "fs.mkdir", session: "current-session", path: "artifacts" }
  );
  for (const action of ["git.clone", "__proto__", "constructor"]) {
    assert.throws(
      () => normalizeWorkerOsInput({ action, url: "https://example.invalid" }, "current-session"),
      error => error.code === "HANDLER_CAPABILITY_DENIED"
    );
  }
});

test("generated-handler dependency policy rejects host and package installation", async () => {
  const { validateWorkerRequirements } = await import("../src/invokers/handler_worker.mjs");
  const graph = {
    getCapability(id) {
      if (id === "agentry.os") return { id, requires: {} };
      if (id === "llm.openai_compat") return { id, requires: {} };
      return null;
    },
  };
  assert.deepEqual(
    Array.from(validateWorkerRequirements({
      id: "skill.safe", kind: "agent_skill",
      requires: { capability: ["agentry.os", "llm.openai_compat"], npm: [], pip: [], post_install: null },
    }, graph)).sort(),
    ["agentry.os", "llm.openai_compat"]
  );
  assert.equal(
    validateWorkerRequirements({
      id: "plan.local-setup", kind: "tool",
      requires: { capability: ["agentry.os"], post_install: "mkdir -p .cache", post_install_timeout_ms: 5000 },
    }, graph).has("agentry.os"),
    true
  );
  for (const requires of [
    { capability: ["agentry.os"], npm: ["untrusted-package"] },
    { capability: ["agentry.os"], pip: ["untrusted-package"] },
  ]) {
    assert.throws(
      () => validateWorkerRequirements({ id: "plan.network", kind: "tool", requires }, graph),
      error => error.code === "NETWORK_DISABLED"
    );
  }
  for (const requires of [
    { capability: ["agentry.os"], dsh_plugin: ["untrusted-plugin"] },
    { capability: ["agentry.os"], git: ["https://example.invalid/repo.git"] },
  ]) {
    assert.throws(
      () => validateWorkerRequirements({ id: "plan.unsafe", kind: "tool", requires }, graph),
      error => error.code === "HANDLER_DEPENDENCY_UNSUPPORTED"
    );
  }
  assert.throws(
    () => validateWorkerRequirements({
      id: "plan.missing", kind: "tool",
      requires: { capability: ["agentry.os", "llm.openai_compat"] },
    }, { getCapability: id => id === "agentry.os" ? { id, requires: {} } : null }),
    error => error.code === "COMPOSED_DEPENDENCY_MISSING"
  );
});

test("worker grants include transitive declared dependencies but reject host installs", async () => {
  const { validateWorkerRequirements } = await import("../src/invokers/handler_worker.mjs");
  const caps = new Map([
    ["root", { id: "root", kind: "tool", requires: { capability: ["agentry.os", "helper.one"] } }],
    ["agentry.os", { id: "agentry.os", requires: {} }],
    ["helper.one", { id: "helper.one", kind: "tool", invoked_via: "invoker.in_process_js",
      handler_file: "/app/src/handlers/generated/helper.one.mjs", requires: { capability: ["helper.two"] } }],
    ["helper.two", { id: "helper.two", kind: "tool", invoked_via: "invoker.in_process_js",
      handler_file: "/app/src/handlers/generated/helper.two.mjs", requires: {} }],
  ]);
  const allowed = validateWorkerRequirements(caps.get("root"), { getCapability: id => caps.get(id) || null });
  assert.deepEqual(Array.from(allowed).sort(), ["agentry.os", "helper.one", "helper.two"]);
  assert.throws(
    () => validateWorkerRequirements({
      id: "root.npm",
      requires: { capability: ["agentry.os"], npm: ["left-pad"] },
    }, { getCapability: id => caps.get(id) || null }),
    error => error.code === "NETWORK_DISABLED"
  );
  assert.throws(
    () => validateWorkerRequirements({
      id: "root.missing",
      kind: "tool",
      requires: { capability: ["agentry.os", "helper.missing"] },
    }, { getCapability: id => id === "agentry.os" ? caps.get(id) : null }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
});

test("generated worker session ids are validated before workspace access", async () => {
  const { resolveGeneratedSessionId } = await import("../src/invokers/handler_worker.mjs");
  assert.equal(resolveGeneratedSessionId(undefined, "skill.one"), "skill.one-default");
  assert.equal(resolveGeneratedSessionId(undefined, "cap:with/slash"), "cap_with_slash-default");
  assert.equal(resolveGeneratedSessionId("session_123", "skill.one"), "session_123");
  for (const value of ["/tmp/escape", "../other", "bad session", "x".repeat(129), {}]) {
    assert.throws(
      () => resolveGeneratedSessionId(value, "skill.one"),
      error => error.code === "INVALID_REQUEST"
    );
  }
});

test("worker grant policy rejects undeclared high-privilege capabilities", async () => {
  const { validateWorkerCapabilityGrants } = await import("../src/invokers/handler_worker.mjs");
  const allowed = validateWorkerCapabilityGrants({
    id: "safe", kind: "tool",
    requires: { capability: ["agentry.os"] },
  });
  assert.equal(allowed.has("agentry.os"), true);
  assert.equal(allowed.has("agentry.admin"), false);
});

test("worker dependency validation rejects privileged nested graph dependencies", () => {
  const graph = {
    getCapability(id) {
      if (id === "agentry.os") {
        return { id, requires: { capability: ["agentry.agent.dsh"] } };
      }
      if (id === "agentry.agent.dsh") return { id, requires: {} };
      return null;
    },
  };
  assert.throws(
    () => validateWorkerRequirements({
      id: "generated.tool", kind: "tool", requires: { capability: ["agentry.os"] },
    }, graph),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
});

test("worker process tracking preserves opaque kernel process IDs", async () => {
  const { getWorkerProcessId } = await import("../src/invokers/handler_worker.mjs");
  assert.equal(getWorkerProcessId({ pid: "proc_a1b2c3d4e5f6" }), "proc_a1b2c3d4e5f6");
  assert.equal(getWorkerProcessId("proc_0123456789ab"), "proc_0123456789ab");
  assert.equal(getWorkerProcessId({ pid: 12345 }), null);
  assert.equal(getWorkerProcessId({ pid: "12345" }), null);
  assert.equal(getWorkerProcessId({ pid: "proc_../../etc" }), null);
});

test("generated handler source paths cannot escape the configured handler directory", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { assertGeneratedHandlerPath } = await import("../src/invokers/handler_worker.mjs");
  const root = mkdtempSync(join(tmpdir(), "agentry-handler-path-"));
  try {
    const handlers = join(root, "handlers");
    const outside = join(root, "outside.mjs");
    mkdirSync(handlers);
    writeFileSync(join(handlers, "safe.mjs"), "export default () => 1;");
    writeFileSync(outside, "export default () => 2;");
    symlinkSync(outside, join(handlers, "linked.mjs"));
    assert.equal(assertGeneratedHandlerPath(join(handlers, "safe.mjs"), handlers), join(handlers, "safe.mjs"));
    assert.throws(
      () => assertGeneratedHandlerPath(outside, handlers),
      error => error.code === "HANDLER_PATH_DENIED"
    );
    assert.throws(
      () => assertGeneratedHandlerPath(join(handlers, "linked.mjs"), handlers),
      error => error.code === "HANDLER_PATH_DENIED"
    );
    assert.throws(
      () => assertGeneratedHandlerPath(handlers, handlers),
      error => error.code === "HANDLER_PATH_DENIED"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worker event payloads redact secrets and bound nested data", async () => {
  const { sanitizeWorkerEventPayload } = await import("../src/invokers/handler_worker.mjs");
  const safe = sanitizeWorkerEventPayload({
    message: "Authorization: Bearer abc.def.ghi",
    api_key: "should-not-escape",
    nested: { password: "private", note: "ordinary" },
  });
  assert.equal(safe.api_key, "[redacted]");
  assert.equal(safe.nested.password, "[redacted]");
  assert.equal(safe.nested.note, "ordinary");
  assert.equal(safe.message.includes("abc.def.ghi"), false);
  const prototypePayload = sanitizeWorkerEventPayload(JSON.parse("{\"__proto__\":{\"polluted\":true},\"ok\":1}"));
  assert.equal(Object.getPrototypeOf(prototypePayload), null);
  assert.equal(Object.hasOwn(prototypePayload, "__proto__"), true);
  assert.equal(sanitizeWorkerEventPayload({ deep: { deeper: { value: { x: { y: { z: 1 } } } } } }).deep.deeper.value.x.y.z, "[depth-limited]");
});

test("worker process tracking releases only successfully finished processes", async () => {
  const { getFinishedWorkerProcessId } = await import("../src/invokers/handler_worker.mjs");
  const input = { pid: "proc_0123456789ab" };
  assert.equal(getFinishedWorkerProcessId("shell.read", input, { ok: true, output: { result: { done: false } } }), null);
  assert.equal(getFinishedWorkerProcessId("shell.read", input, { ok: true, output: { result: { done: true } } }), input.pid);
  assert.equal(getFinishedWorkerProcessId("shell.kill", input, { ok: false }), null);
  assert.equal(getFinishedWorkerProcessId("shell.kill", input, { ok: true }), input.pid);
  assert.equal(getFinishedWorkerProcessId("shell.write", input, { ok: true }), null);
});
