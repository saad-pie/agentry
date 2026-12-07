import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { EventLog } from "../src/events.mjs";
import { invoke, registerInvoker } from "../src/invoke.mjs";

test("nested invocations preserve the authenticated tenant context", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-tenant-invoke-"));
  const graph = new CapabilityGraph({ dir });
  const events = new EventLog({ dir });
  const rootInvoker = "test.tenant.root." + Date.now();
  const childInvoker = "test.tenant.child." + Date.now();
  graph.putCapability({ id: "root", kind: "tool", invoked_via: rootInvoker });
  graph.putCapability({ id: "child", kind: "tool", invoked_via: childInvoker });
  registerInvoker(childInvoker, async (_cap, _input, ctx) => ({ output: { tenant: ctx.tenant } }));
  registerInvoker(rootInvoker, async (_cap, _input, ctx) => {
    const child = await ctx.invoke("child", {}, { by: "nested-handler" });
    return { output: child.output };
  });
  try {
    const result = await invoke({ graph, events, config: {} }, "root", {}, { tenant: "tenant-a", by: "mcp" });
    assert.equal(result.ok, true);
    assert.deepEqual(result.output, { tenant: "tenant-a" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
