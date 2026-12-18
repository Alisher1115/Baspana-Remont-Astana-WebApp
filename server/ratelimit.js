// Ограничение частоты запросов в памяти экземпляра (§5.4): фиксированное окно на IP.

export function createRateLimiter({ limit = 60, windowMs = 15 * 60 * 1000 } = {}) {
  const buckets = new Map();

  /** Учитывает запрос. → { ok, retryAfter (сек) } */
  function hit(key, now = Date.now()) {
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    return { ok: b.count <= limit, retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
  }

  function prune(now = Date.now()) {
    for (const [key, b] of buckets) if (b.resetAt <= now) buckets.delete(key);
  }

  return { hit, prune };
}
