// Run an async task immediately, then schedule the next run only after it settles.
// This prevents interval drift from turning slow work into overlapping executions.
export function startSerialLoop(task, intervalMs, {
  schedule = setTimeout,
  cancel = clearTimeout,
  onError = () => {},
} = {}) {
  if (typeof task !== "function") throw new TypeError("serial loop task must be a function");
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new RangeError("serial loop interval must be a finite non-negative number");
  }

  let stopped = false;
  let timer = null;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await task();
    } catch (error) {
      onError(error);
    } finally {
      running = false;
      if (!stopped) timer = schedule(tick, intervalMs);
    }
  };

  void tick();

  return () => {
    stopped = true;
    if (timer !== null) cancel(timer);
    timer = null;
  };
}
