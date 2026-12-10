import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import agentryAdopt from "../src/handlers/agentry.adopt.mjs";

function makeContext(t, proposals) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-adopt-concurrency-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const nodes = new Map(proposals.map(proposal => [proposal.id, proposal]));
  const events = [];
  const graph = {
    dir,
    getCapability: id => nodes.get(id) || null,
    capabilities: () => new Map(nodes),
    putCapability: node => {
      const prior = nodes.get(node.id) || {};
      const next = { ...prior, ...node, version: (prior.version || 0) + 1 };
      nodes.set(node.id, next);
      return next;
    },
    retireCapability: id => {
      const prior = nodes.get(id);
      if (!prior) throw new Error("missing node: " + id);
      nodes.set(id, { ...prior, retired_at: Date.now() });
    },
  };
  let releaseDiscovery;
  let discoveryStarted;
  const started = new Promise(resolve => { discoveryStarted = resolve; });
  const discoveryGate = new Promise(resolve => { releaseDiscovery = resolve; });
  let discoveryCalls = 0;
  const ctx = {
    graph,
    events: { emit: (kind, data) => events.push({ kind, data }) },
    async invoke(id) {
      if (id !== "agentry.discover") throw new Error("unexpected nested invoke: " + id);
      discoveryCalls++;
      discoveryStarted();
      await discoveryGate;
      return { ok: true, output: { results: {} } };
    },
  };
  return {
    ctx, nodes, events, started,
    releaseDiscovery: () => releaseDiscovery(),
    get discoveryCalls() { return discoveryCalls; },
  };
}

function proposal(id, gapId) {
  return {
    id, kind: "proposal", state: "decided",
    gap_id: gapId, gap_wanted_id: "tool." + gapId,
    candidates: [], decisions: {}, skip_expansion: false,
  };
}

test("two scheduler calls cannot adopt the same proposal concurrently", async t => {
  const state = makeContext(t, [proposal("proposal-a", "gap-a")]);
  const first = agentryAdopt({ proposal_id: "proposal-a" }, state.ctx);
  await state.started;
  const second = await agentryAdopt({ proposal_id: "proposal-a" }, state.ctx);
  assert.equal(second.output.reason, "in_progress_elsewhere");
  assert.equal(state.discoveryCalls, 1);

  state.releaseDiscovery();
  const result = await first;
  assert.equal(result.output.reason, "no_candidates_approved");
  assert.equal(state.discoveryCalls, 1);
  assert.equal(state.nodes.get("proposal-a").state, "rejected");
});

test("different proposals targeting the same capability serialize on the shared adoption target", async t => {
  const state = makeContext(t, [
    proposal("proposal-a", "same-gap"),
    proposal("proposal-b", "same-gap"),
  ]);
  const first = agentryAdopt({ proposal_id: "proposal-a" }, state.ctx);
  await state.started;
  const second = await agentryAdopt({ proposal_id: "proposal-b" }, state.ctx);
  assert.equal(second.output.reason, "target_in_progress_elsewhere");
  assert.equal(state.discoveryCalls, 1);

  state.releaseDiscovery();
  const result = await first;
  assert.equal(result.output.reason, "no_candidates_approved");
  assert.equal(state.discoveryCalls, 1);
});
