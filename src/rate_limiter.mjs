export function createRateLimiter({ limit = 60, windowMs = 60_000, maxKeys = 10_000 } = {}) {
  const maxRequests = Math.max(1, Math.floor(Number(limit) || 60));
  const duration = Math.max(1000, Number(windowMs) || 60_000);
  const capacity = Math.max(100, Math.floor(Number(maxKeys) || 10_000));
  const buckets = new Map();

  return function allow(key, now = Date.now()) {
    const id = String(key || "unknown").slice(0, 128);
    let bucket = buckets.get(id);
    if (!bucket || now - bucket.startedAt >= duration || now < bucket.startedAt) {
      bucket = { startedAt: now, count: 0 };
    }
    bucket.count++;
    buckets.set(id, bucket);

    if (buckets.size > capacity) {
      for (const [storedKey, stored] of buckets) {
        if (now - stored.startedAt >= duration || now < stored.startedAt) buckets.delete(storedKey);
      }
      while (buckets.size > capacity) buckets.delete(buckets.keys().next().value);
    }
    return bucket.count <= maxRequests;
  };
}
