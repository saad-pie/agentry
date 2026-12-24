import test from "node:test";
import assert from "node:assert/strict";
import { canUseTool, assertToolPermission, assertCapabilityPermission } from "../src/mcp/authorization.mjs";

test("RBAC matrix grants only documented MCP tools", () => {
  const owner = { roles: ["owner"] };
  const admin = { roles: ["admin"] };
  const member = { roles: ["member"] };
  const service = { roles: ["service"] };
  for (const tool of ["reason", "check", "search", "build", "build_from_plan", "invoke", "status", "trace"]) {
    assert.equal(canUseTool(owner, tool), true);
    assert.equal(canUseTool(admin, tool), true);
  }
  for (const tool of ["reason", "check", "search", "invoke", "status", "trace"]) {
    assert.equal(canUseTool(member, tool), true);
  }
  for (const tool of ["build", "build_from_plan"]) assert.equal(canUseTool(member, tool), false);
  assert.equal(canUseTool(service, "invoke"), true);
  for (const tool of ["reason", "check", "search", "build", "build_from_plan", "status", "trace"]) {
    assert.equal(canUseTool(service, tool), false);
  }
  assert.equal(canUseTool({ roles: [] }, "invoke"), false);
});

test("tool permission failures fail closed", () => {
  assert.throws(() => assertToolPermission({ roles: ["member"] }, "build"), e => e.code === "FORBIDDEN");
  assert.throws(() => assertToolPermission({ roles: ["service"] }, "status"), e => e.code === "FORBIDDEN");
});

test("privileged internal capabilities remain admin-only", () => {
  assert.throws(() => assertCapabilityPermission("agentry.adopt", { principal: { roles: ["member"] } }), e => e.code === "FORBIDDEN");
  assert.throws(() => assertCapabilityPermission("agentry.build_from_plan", { principal: { roles: ["service"] } }), e => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertCapabilityPermission("agentry.adopt", { principal: { roles: ["admin"] } }));
  assert.throws(() => assertCapabilityPermission("agentry.future_internal_action", { principal: { roles: ["service"] } }), e => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertCapabilityPermission("agentry.capability_gap", { principal: { roles: ["service"] } }));
});

test("each user and service principal is denied every service not explicitly granted", () => {
  const serviceA = { roles: ["member"], allowed_services: ["email.send"] };
  const serviceB = { roles: ["service"], allowed_services: ["calendar.read"] };

  assert.doesNotThrow(() => assertCapabilityPermission("email.send", { principal: serviceA }));
  assert.throws(() => assertCapabilityPermission("calendar.read", { principal: serviceA }), e => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertCapabilityPermission("calendar.read", { principal: serviceB }));
  assert.throws(() => assertCapabilityPermission("email.send", { principal: serviceB }), e => e.code === "FORBIDDEN");
  assert.throws(() => assertCapabilityPermission("email.send", { principal: { roles: ["member"] } }), e => e.code === "FORBIDDEN");
  assert.throws(() => assertCapabilityPermission("email.send", { principal: { roles: [], allowed_services: ["email.send"] } }), e => e.code === "FORBIDDEN");
  assert.throws(() => assertCapabilityPermission("email.send", { principal: { roles: ["member"], allowed_services: ["*"] } }), e => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertCapabilityPermission("email.send", { principal: { roles: ["admin"] } }));
});

test("service background tasks may use the read-only Agentry discovery capability", () => {
  assert.doesNotThrow(() => assertCapabilityPermission("agentry.discover", { principal: { roles: ["service"] } }));
});

test("authenticated principals cannot execute tenant-generated or shared handlers without a sandbox", async () => {
  const { invoke, registerInvoker } = await import("../src/invoke.mjs");
  let called = 0;
  registerInvoker("phase2.generated_policy_test", async () => {
    called++;
    return { output: { ok: true } };
  });
  const root = "/tmp/agentry-phase2-generated-policy";
  const events = { emit() {} };
  const graph = {
    getCapability(id) {
      if (id === "tool.generated") return {
        id, invoked_via: "phase2.generated_policy_test", source: "synthesized",
        handler_file: root + "/agentry-synthesized/handlers/generated.mjs",
      };
      if (id === "tool.shared") return {
        id, invoked_via: "phase2.generated_policy_test", source: "shared:promoted", shared: true,
        handler_file: root + "/shared-capabilities/handlers/shared.mjs",
      };
      return null;
    },
  };
  const deps = { graph, events, config: { dir: root } };
  const principal = { tenant_id: "tenant-a", user_id: "alice", roles: ["admin"] };
  const generated = await invoke(deps, "tool.generated", {}, { principal, tenant: "tenant-a", user_id: "alice", roles: ["admin"] });
  const shared = await invoke(deps, "tool.shared", {}, { principal, tenant: "tenant-a", user_id: "alice", roles: ["admin"] });
  assert.equal(generated.ok, false);
  assert.equal(generated.error.code, "forbidden");
  assert.equal(generated.error.meta.reason, "sandbox_required");
  assert.equal(shared.ok, false);
  assert.equal(shared.error.meta.reason, "sandbox_required");
  assert.equal(called, 0);
});
