export function createRequestLimiter(maxActive = 64) {
  const limit = Math.max(1, Math.min(4096, Math.floor(Number(maxActive) || 64)));
  let active = 0;
  return function acquire() {
    if (active >= limit) return null;
    active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
    };
  };
}
