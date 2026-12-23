import test from "node:test";
import assert from "node:assert/strict";
import { validateOutputContract } from "../src/handlers/synthesize/validate/output-contract.mjs";

test("accepts a URL-backed downloadable output", () => {
  const result = validateOutputContract(
    { download_url: "https://files.example.test/report.pptx", file_name: "report.pptx" },
    { required: ["download_url", "file_name"], types: { download_url: "url", file_name: "non_empty_string" } },
  );
  assert.equal(result.ok, true);
  assert.equal(result.failures.length, 0);
});

test("rejects Base64-only output when a URL is required", () => {
  const result = validateOutputContract(
    { pptx_base64: "UEsDBA==" },
    { required: ["download_url"], types: { download_url: "url" }, forbidden: ["pptx_base64"] },
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures.map(f => f.code), [
    "OUTPUT_REQUIRED_MISSING", "OUTPUT_FORBIDDEN_PRESENT", "OUTPUT_TYPE_MISMATCH",
  ]);
});

test("supports nested paths and equality assertions", () => {
  const result = validateOutputContract(
    { artifact: { url: "https://example.test/a.pdf" }, status: "ready" },
    { required: ["artifact.url"], types: { "artifact.url": "url" }, equals: { status: "ready" } },
  );
  assert.equal(result.ok, true);
});

test("rejects malformed URLs and unknown type rules", () => {
  const result = validateOutputContract(
    { url: "data:text/plain,hello", item: 3 },
    { types: { url: "url", item: "unknown" } },
  );
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].code, "OUTPUT_CONTRACT_INVALID");
});

test("rejects an empty contract rather than treating it as proof", () => {
  const result = validateOutputContract({ arbitrary: true }, {});
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].code, "OUTPUT_CONTRACT_EMPTY");
});

test("rejects malformed contracts and non-object outputs", () => {
  const malformed = validateOutputContract({ url: "https://example.test" }, { required: "url" });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.failures[0].code, "OUTPUT_CONTRACT_INVALID");

  const arrayOutput = validateOutputContract(["https://example.test"], { required: ["download_url"] });
  assert.equal(arrayOutput.ok, false);
  assert.equal(arrayOutput.failures[0].code, "OUTPUT_NOT_OBJECT");
});

test("validates contract definitions before execution", async () => {
  const { validateOutputContractDefinition } = await import("../src/handlers/synthesize/validate/output-contract.mjs");
  assert.equal(validateOutputContractDefinition({
    required: ["download_url"],
    types: { download_url: "url" },
    forbidden: ["pptx_base64"],
    produces: { download_url: "string" },
  }).ok, true);
  assert.equal(validateOutputContractDefinition({
    types: { download_url: "made_up_type" },
  }).failures[0].code, "OUTPUT_CONTRACT_INVALID");
  assert.equal(validateOutputContractDefinition({
    required: [""],
  }).failures[0].code, "OUTPUT_CONTRACT_INVALID");
});

test("rejects malformed produces metadata in an output contract", async () => {
  const { validateOutputContractDefinition } = await import("../src/handlers/synthesize/validate/output-contract.mjs");
  const result = validateOutputContractDefinition({
    required: ["download_url"],
    produces: [],
  });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some(f => f.path === "produces"));
});
