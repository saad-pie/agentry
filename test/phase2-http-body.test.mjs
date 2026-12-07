import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { readBoundedBody } from "../src/http_body.mjs";

test("readBoundedBody returns the complete body within the configured limit", async () => {
  const req = Readable.from([Buffer.from("hello "), Buffer.from("world")]);
  assert.equal(await readBoundedBody(req, 11), "hello world");
});

test("readBoundedBody rejects oversized requests with a stable error code", async () => {
  const req = Readable.from([Buffer.from("1234"), Buffer.from("5678"), Buffer.from("90")]);
  await assert.rejects(
    readBoundedBody(req, 8),
    error => error.code === "BODY_TOO_LARGE"
  );
});

test("readBoundedBody rejects invalid limits", () => {
  assert.throws(() => readBoundedBody(Readable.from([]), 0), /positive integer/);
});
