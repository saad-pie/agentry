import test from "node:test";
import assert from "node:assert/strict";
import { canPrincipalUseKernel } from "../src/kernel/authorization.mjs";
import { resolveKernelCapabilityId } from "../src/handlers/agentry.os.mjs";

test("kernel allows privileged principals and only exact member capability grants", () => {
  assert.equal(canPrincipalUseKernel({ roles: ["owner"] }), true);
  assert.equal(canPrincipalUseKernel({ roles: ["admin"] }), true);
  assert.equal(canPrincipalUseKernel({ roles: ["service"] }), true);
  assert.equal(canPrincipalUseKernel({
    roles: ["member"], capability_id: "calendar.read", allowed_services: ["calendar.read"],
  }), true);
  assert.equal(canPrincipalUseKernel({
    roles: ["member"], capability_id: "admin.shell", allowed_services: ["calendar.read"],
  }), false);
  assert.equal(canPrincipalUseKernel({ roles: ["member"], capability_id: "calendar.read", allowed_services: [] }), false);
  assert.equal(canPrincipalUseKernel({ roles: ["member"], capability_id: "calendar.read" }), false);
  assert.equal(canPrincipalUseKernel(null), false);
});

test("nested kernel calls preserve the signed originating capability grant", () => {
  assert.equal(resolveKernelCapabilityId({
    capability: { id: "agentry.os" },
    principal: {
      capability_id: "service.root",
      allowed_services: ["service.root"],
    },
  }), "service.root");
});
