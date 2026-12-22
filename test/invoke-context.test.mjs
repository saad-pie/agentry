import test from "node:test";
import assert from "node:assert/strict";
import { inheritInvokeContext } from "../src/invoke.mjs";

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
