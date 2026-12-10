import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/events.mjs";
import { atomicWriteFile } from "../src/storage/atomic_write.mjs";

test("event rotation archives old records and retains the requested live tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-rotate-"));
  try {
    const log = new EventLog({ dir });
    log.emit("first", { sequence: 1 });
    log.emit("second", { sequence: 2 });
    const result = log.rotate({ thresholdMb: 0, keepLines: 1, keepArchives: 2 });
    assert.equal(result.rotated, true);
    assert.equal(result.before_lines, 2);
    assert.equal(result.archived_lines, 1);
    assert.deepEqual(log.all().map(event => event.kind), ["second"]);
    const archive = readdirSync(dir).find(name => name.endsWith(".archive.jsonl"));
    assert.ok(archive);
    assert.equal(JSON.parse(readFileSync(join(dir, archive), "utf8").trim()).kind, "first");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("event rotation recovers idempotently after archive write but before live-log replacement", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-rotate-crash-"));
  try {
    let writes = 0;
    const log = new EventLog({
      dir,
      atomicWrite(path, data) {
        writes++;
        if (writes === 2) throw new Error("simulated crash before live-log replacement");
        return atomicWriteFile(path, data);
      },
    });
    log.emit("before", { sequence: 1 });
    log.emit("after", { sequence: 2 });
    assert.throws(
      () => log.rotate({ thresholdMb: 0, keepLines: 1, keepArchives: 2 }),
      /simulated crash before live-log replacement/,
    );
    assert.equal(log.all().length, 2, "the live log remains intact after the interrupted rotation");
    assert.equal(readdirSync(dir).filter(name => name.endsWith(".archive.jsonl")).length, 1);

    log.atomicWrite = atomicWriteFile;
    log.rotate({ thresholdMb: 0, keepLines: 1, keepArchives: 2 });
    assert.deepEqual(log.all().map(event => event.kind), ["after"]);
    const archives = readdirSync(dir).filter(name => name.endsWith(".archive.jsonl"));
    assert.equal(archives.length, 1, "retry reuses the same content-addressed archive");
    assert.equal(JSON.parse(readFileSync(join(dir, archives[0]), "utf8").trim()).kind, "before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
