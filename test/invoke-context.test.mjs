import test from "node:test";
import assert from "node:assert/strict";
import { inheritInvokeContext, isMemberCapabilityAllowed } from "../src/invoke.mjs";

test("nested invocations cannot switch tenant or impersonate another principal", () => {
  const principal = { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] };
  const parent = { tenant: "local", principal, task_id: "parent-task", by: "mcp", request_id: "req-1", deadline_ms: 5000 };
  const nested = inheritInvokeContext(parent, {
    tenant: "tenant-b",
    principal: { tenant_id: "tenant-b", user_id: "mallory", roles: ["owner"] },
    task_id: "forged-task",
    deadline_ms: 1,
    by: "generated-handler:skill.one",
  });
  assert.deepEqual(nested, {
    tenant: "tenant-a",
    principal,
    task_id: "parent-task",
    by: "generated-handler:skill.one",
    request_id: "req-1",
    deadline_ms: 5000,
  });
});

test("member invocations fail closed without tenant and user identity", () => {
  const graph = { getCapability: id => id === "root.cap"
    ? { id, requires: { capability: ["child.cap"] } }
    : null };
  const base = { roles: ["member"], capability_id: "root.cap", allowed_services: ["root.cap"] };
  assert.equal(isMemberCapabilityAllowed(graph, { ...base, tenant_id: "tenant-a", user_id: "alice" }, "child.cap"), true);
  assert.equal(isMemberCapabilityAllowed(graph, { ...base, tenant_id: "tenant-a", user_id: "alice" }, "watcher.polling"), false);
  assert.equal(isMemberCapabilityAllowed(graph, { ...base, tenant_id: "tenant-a" }, "child.cap"), false);
  assert.equal(isMemberCapabilityAllowed(graph, { ...base, user_id: "alice" }, "child.cap"), false);
});
