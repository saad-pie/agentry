import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";

test("tenant graphs read shared capabilities without mutating the shared catalogue", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-catalogue-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sharedDir = join(root, "shared");
  const shared = new CapabilityGraph({ dir: sharedDir });
  shared.putCapability({ id: "tool.shared", kind: "tool", source: "shared-catalogue" });
  const a = new CapabilityGraph({ dir: join(root, "tenant-a"), sharedDir });
  const b = new CapabilityGraph({ dir: join(root, "tenant-b"), sharedDir });
  assert.equal(a.getCapability("tool.shared").source, "shared-catalogue");
  assert.equal(b.getCapability("tool.shared").source, "shared-catalogue");
  a.putCapability({ id: "tool.shared", kind: "tool", source: "tenant-a-override" });
  assert.equal(a.getCapability("tool.shared").source, "tenant-a-override");
  assert.equal(b.getCapability("tool.shared").source, "shared-catalogue");
  assert.equal(shared.getCapability("tool.shared").source, "shared-catalogue");
});

test("tenant retirement cannot retire a shared-only capability", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-shared-retire-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sharedDir = join(root, "shared");
  new CapabilityGraph({ dir: sharedDir }).putCapability({ id: "tool.shared", kind: "tool" });
  const tenant = new CapabilityGraph({ dir: join(root, "tenant"), sharedDir });
  assert.throws(() => tenant.retireCapability("tool.shared"), error => error.code === "invalid_capability");
});
