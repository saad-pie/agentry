import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EventLog } from "../src/events.mjs";

test("EventLog serializes concurrent process appends without losing records", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-concurrent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(join(process.cwd(), "src/events.mjs")).href;
  const childCode = `
    const { EventLog } = await import(${JSON.stringify(moduleUrl)});
    const log = new EventLog({ dir: process.env.TEST_EVENT_DIR });
    for (let i = 0; i < 100; i++) log.emit("test.concurrent", { writer: process.env.TEST_WRITER, index: i });
  `;
  const runChild = writer => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_EVENT_DIR: dir, TEST_WRITER: writer },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr || "writer failed: " + code)));
  });
  await Promise.all([runChild("a"), runChild("b")]);
  const events = new EventLog({ dir }).all();
  assert.equal(events.length, 200);
  assert.equal(events.filter(event => event.writer === "a").length, 100);
  assert.equal(events.filter(event => event.writer === "b").length, 100);
});

test("EventLog rotation writes a complete archive and keeps a bounded live tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-rotate-"));
  try {
    const log = new EventLog({ dir });
    for (let i = 0; i < 20; i++) log.emit("test.rotate", { index: i });
    const result = log.rotate({ thresholdMb: 0, keepLines: 5, keepArchives: 2 });
    assert.equal(result.rotated, true);
    assert.equal(log.all().length, 5);
    const archives = readdirSync(dir).filter(name => name.endsWith(".archive.jsonl"));
    assert.equal(archives.length, 1);
    const archived = readFileSync(join(dir, archives[0]), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(archived.length, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EventLog refuses to silently skip malformed persisted records", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-corrupt-"));
  try {
    writeFileSync(join(dir, "events.jsonl"), '{"kind":"ok"}\n{bad json}\n');
    const log = new EventLog({ dir });
    assert.throws(() => log.all(), error => error.code === "EVENT_LOG_CORRUPT" && error.line === 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
