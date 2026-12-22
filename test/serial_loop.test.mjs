import test from "node:test";
import assert from "node:assert/strict";
import { startSerialLoop } from "../src/util/serial_loop.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test("serial loop waits for each task before scheduling the next", async () => {
  const pending = deferred();
  const scheduled = [];
  let calls = 0;
  const stop = startSerialLoop(async () => {
    calls++;
    if (calls === 1) await pending.promise;
  }, 25, {
    schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    cancel: () => {},
  });

  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(scheduled.length, 0);
  pending.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 25);

  scheduled[0].fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(scheduled.length, 2);
  stop();
});

test("serial loop stops scheduling after stop is called", async () => {
  const scheduled = [];
  const stop = startSerialLoop(async () => {}, 10, {
    schedule: fn => { scheduled.push(fn); return 1; },
    cancel: () => {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduled.length, 1);
  stop();
  scheduled[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduled.length, 1);
});

test("serial loop validates its task and interval", () => {
  assert.throws(() => startSerialLoop(null, 10), /task must be a function/);
  assert.throws(() => startSerialLoop(() => {}, NaN), /finite non-negative/);
});

test("serial loop reports task failures and continues", async () => {
  const scheduled = [];
  const failures = [];
  let calls = 0;
  const stop = startSerialLoop(async () => {
    calls++;
    if (calls === 1) throw new Error("transient");
  }, 5, {
    schedule: fn => { scheduled.push(fn); return scheduled.length; },
    cancel: () => {},
    onError: error => failures.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(failures, ["transient"]);
  scheduled[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  stop();
});
