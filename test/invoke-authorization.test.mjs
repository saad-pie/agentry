import test from "node:test";
import assert from "node:assert/strict";
import { invoke, registerInvoker, isMemberCapabilityAllowed } from "../src/invoke.mjs";

test("member grant is limited to the root capability and its transitive declared dependencies", () => {
  const caps = new Map([
    ["service.root", { id: "service.root", requires: { capability: ["service.helper"] } }],
    ["service.helper", { id: "service.helper", requires: { capability: ["agentry.os"] } }],
    ["agentry.os", { id: "agentry.os", requires: {} }],
    ["agentry.promote", { id: "agentry.promote", requires: {} }],
  ]);
  const graph = { getCapability: id => caps.get(id) || null };
  const principal = { capability_id: "service.root", allowed_services: ["service.root"] };
  assert.equal(isMemberCapabilityAllowed(graph, principal, "service.root"), true);
  assert.equal(isMemberCapabilityAllowed(graph, principal, "service.helper"), true);
  assert.equal(isMemberCapabilityAllowed(graph, principal, "agentry.os"), true);
  assert.equal(isMemberCapabilityAllowed(graph, principal, "agentry.promote"), false);
  assert.equal(isMemberCapabilityAllowed(graph, { ...principal, allowed_services: [] }, "service.root"), false);
});

test("member nested invocation cannot escape its declared dependency closure", async () => {
  const calls = [];
  let promoteCalls = 0;
  const caps = new Map([
    ["service.root", { id: "service.root", invoked_via: "test.member.root", tier: "ephemeral", requires: { capability: ["service.helper"] } }],
    ["service.helper", { id: "service.helper", invoked_via: "test.member.helper", requires: { capability: ["agentry.os"] } }],
    ["agentry.os", { id: "agentry.os", invoked_via: "test.member.noop", requires: {} }],
    ["agentry.promote", { id: "agentry.promote", invoked_via: "test.member.noop", requires: {} }],
  ]);
  const events = { emit: (name, payload) => calls.push({ event: name, payload }) };
  const graph = {
    dir: "/nonexistent-test-graph",
    getCapability: id => caps.get(id) || null,
    putCapability: patch => {
      const current = caps.get(patch.id) || {};
      caps.set(patch.id, { ...current, ...patch });
    },
  };
  registerInvoker("test.member.root", async (_cap, _input, ctx) => {
    const helper = await ctx.invoke("service.helper");
    const forbidden = await ctx.invoke("agentry.promote");
    return { output: { helper_ok: helper.ok, forbidden_code: forbidden.error?.code || null } };
  });
  registerInvoker("test.member.helper", async (_cap, _input, ctx) => {
    const kernel = await ctx.invoke("agentry.os");
    return { output: { kernel_ok: kernel.ok } };
  });
  registerInvoker("test.member.noop", async cap => {
    if (cap.id === "agentry.promote") promoteCalls++;
    return { output: { ok: true } };
  });
  const principal = {
    tenant_id: "tenant-a", user_id: "member-a", roles: ["member"],
    capability_id: "service.root", allowed_services: ["service.root"],
  };
  const result = await invoke({ graph, events, config: {} }, "service.root", {}, {
    tenant: "tenant-a", principal,
  });
  assert.equal(result.ok, true);
  assert.equal(result.output.helper_ok, true);
  assert.equal(result.output.forbidden_code, "forbidden");
  assert.equal(calls.some(item => item.event === "invoke.failed" && item.payload.auth_denied), true);
  assert.equal(calls.some(item => item.event === "invoke.auto_promote_skipped" && item.payload.reason === "member_identity"), true);
  assert.equal(promoteCalls, 0);
});
