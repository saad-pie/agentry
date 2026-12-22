import test from "node:test";
import assert from "node:assert/strict";
import { scoreOutput } from "../src/runtime/quality.mjs";

test("PDF path quality scoring requires a session-scoped reader", async () => {
  const result = await scoreOutput({ produces: { pdf_path: true } }, { pdf_path: "/etc/passwd" });
  assert.equal(result.reason, "pdf_path_requires_session_reader");
});

test("PDF path quality scoring uses only the supplied session reader", async () => {
  const pdf = Buffer.from("%PDF-1.4\n" + "x".repeat(40));
  let requestedPath = null;
  const result = await scoreOutput(
    { produces: { pdf_path: true } },
    { pdf_path: "artifacts/report.pdf" },
    { readFile: async path => { requestedPath = path; return pdf; } }
  );
  assert.equal(requestedPath, "artifacts/report.pdf");
  assert.equal(result.magic, "%PDF-");
  assert.equal(result.bytes, pdf.length);
});

test("PDF path scoring preserves safe reader error codes", async () => {
  const result = await scoreOutput(
    { produces: { pdf_path: true } },
    { pdf_path: "link.pdf" },
    { readFile: async () => { const error = new Error("blocked"); error.code = "SYMLINK_NOT_ALLOWED"; throw error; } }
  );
  assert.equal(result.reason, "pdf_path_unavailable");
  assert.equal(result.error_code, "SYMLINK_NOT_ALLOWED");
});
