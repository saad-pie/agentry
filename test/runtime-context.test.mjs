import test from "node:test";
import assert from "node:assert/strict";
import { Runtime } from "../src/runtime.mjs";

test("runtime helper calls preserve an explicit caller tenant and principal", () => {
  const runtime = Object.create(Runtime.prototype);
  runtime.invoke = (...args) => args;
  const context = {
    tenant: "tenant-a",
    principal: { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] },
  };
  assert.deepEqual(runtime.createWatch({ source: "web" }, context), [
    "watcher.polling", { source: "web" }, { ...context, by: "runtime" },
  ]);
  assert.deepEqual(runtime.notify({ message: "hello" }, "notify.console", context), [
    "notify.console", { message: "hello" }, { ...context, by: "runtime" },
  ]);
});
