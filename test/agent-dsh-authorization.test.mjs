import test from "node:test";
import assert from "node:assert/strict";
import agentryAgentDsh from "../src/handlers/agentry.agent.dsh.mjs";

test("member cannot invoke host-configured headless DSH execution", async () => {
  await assert.rejects(
    agentryAgentDsh({ prompt: "run" }, {
      tenant: "tenant-a",
      principal: { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] },
      invoke() { throw new Error("must not invoke kernel"); },
      events: { emit() {} },
    }),
    error => error.code === "PERMISSION_DENIED"
  );
});
