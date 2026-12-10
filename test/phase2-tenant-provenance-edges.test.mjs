import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { link, findEdges, RELATIONS } from "../src/graph/edges.mjs";

test("provenance edges remain tenant-local over a shared capability overlay", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-provenance-tenant-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sharedDir = join(root, "shared");
  const shared = new CapabilityGraph({ dir: sharedDir });
  shared.putCapability({ id: "tool.shared", kind: "tool", source: "shared-catalogue", shared: true });

  const tenantA = new CapabilityGraph({ dir: join(root, "tenant-a"), sharedDir });
  const tenantB = new CapabilityGraph({ dir: join(root, "tenant-b"), sharedDir });
  link(tenantA, {
    from: "tool.shared",
    to: "candidate:registry-a/package-x",
    relation: RELATIONS.CAPABILITY_SOURCED_FROM,
    meta: { proposal_id: "proposal-a", publisher_tenant: "tenant-a" },
  });

  const aEdges = findEdges(tenantA, { from: "tool.shared", relation: RELATIONS.CAPABILITY_SOURCED_FROM });
  const bEdges = findEdges(tenantB, { from: "tool.shared", relation: RELATIONS.CAPABILITY_SOURCED_FROM });
  assert.equal(aEdges.length, 1);
  assert.equal(aEdges[0].meta.publisher_tenant, "tenant-a");
  assert.equal(bEdges.length, 0, "tenant B must not observe tenant A's private provenance edge");

  tenantA.retireCapability(aEdges[0].id, "provenance withdrawn");
  assert.equal(findEdges(tenantA, { from: "tool.shared", relation: RELATIONS.CAPABILITY_SOURCED_FROM }).length, 0);
  assert.equal(findEdges(tenantB, { from: "tool.shared", relation: RELATIONS.CAPABILITY_SOURCED_FROM }).length, 0);
  assert.equal(shared.getCapability("tool.shared").shared, true, "tenant-local edge retirement must not mutate shared catalogue content");
});
