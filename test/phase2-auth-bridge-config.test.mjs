import test from "node:test";
import assert from "node:assert/strict";
import { loadAuthBridgeConfig, isAllowedAuthOrigin } from "../src/runtime/auth_bridge_config.mjs";

test("auth bridge defaults to a disabled provisioning state", () => {
  const config = loadAuthBridgeConfig({});
  assert.deepEqual(config.allowedOrigins, []);
  assert.equal(config.provisioningEnabled, false);
});

test("auth bridge accepts an exact origin allowlist", () => {
  const config = loadAuthBridgeConfig({
    AUTH_BRIDGE_ALLOWED_ORIGINS: "https://app.example, http://localhost:3000,https://app.example",
  });
  assert.deepEqual(config.allowedOrigins, ["https://app.example", "http://localhost:3000"]);
  assert.equal(isAllowedAuthOrigin("https://app.example", config.allowedOrigins), true);
  assert.equal(isAllowedAuthOrigin("https://evil.example", config.allowedOrigins), false);
});

test("auth bridge rejects malformed or non-origin allowlist entries", () => {
  assert.throws(
    () => loadAuthBridgeConfig({ AUTH_BRIDGE_ALLOWED_ORIGINS: "https://example.com/path" }),
    /exact HTTP\(S\) origins/
  );
  assert.throws(
    () => loadAuthBridgeConfig({ AUTH_BRIDGE_ALLOWED_ORIGINS: "not a url" }),
    /valid origins/
  );
});
