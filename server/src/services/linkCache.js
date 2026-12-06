const NOT_FOUND = '!nf';

/**
 * Cache-aside resolver for short codes — the hot path of every redirect.
 *
 *   1. GET snip:link:<code> from Redis  -> hit: redirect without touching MongoDB
 *   2. miss: load from MongoDB, then SET with a TTL (never longer than the link's own expiry)
 *   3. unknown codes are cached as "not found" for 60 s, so scanning random codes can't hammer the DB
 *
 * Concurrent misses for the same code share one DB query (single-flight), which prevents a
 * cache stampede when a popular link's entry expires.
 *
 * repo = { findByCode(code) => Promise<{ id, url, expiresAt, active } | null> }
 */
export function createLinkCache({ redis, repo, prefix, ttlSec = 3600, notFoundTtlSec = 60 }) {
  const inflight = new Map();
  const key = (code) => `${prefix}:link:${code}`;
  const stats = { hits: 0, misses: 0, dbReads: 0 };

  async function loadAndCache(code) {
    stats.dbReads += 1;
    const link = await repo.findByCode(code);
    const now = Date.now();
    const expMs = link?.expiresAt ? new Date(link.expiresAt).getTime() : null;

    if (!link || !link.active || (expMs && expMs <= now)) {
      await redis.set(key(code), NOT_FOUND, 'EX', notFoundTtlSec);
      return null;
    }
    const ttl = expMs ? Math.max(1, Math.min(ttlSec, Math.floor((expMs - now) / 1000))) : ttlSec;
    const value = { id: link.id, url: link.url, exp: expMs };
    await redis.set(key(code), JSON.stringify(value), 'EX', ttl);
    return value;
  }

  async function resolve(code) {
    const cached = await redis.get(key(code));
    if (cached === NOT_FOUND) {
      stats.hits += 1;
      return null;
    }
    if (cached) {
      stats.hits += 1;
      const value = JSON.parse(cached);
      if (value.exp && value.exp <= Date.now()) return null;
      return value;
    }

    stats.misses += 1;
    if (!inflight.has(code)) {
      inflight.set(
        code,
        loadAndCache(code).finally(() => inflight.delete(code)),
      );
    }
    return inflight.get(code);
  }

  async function invalidate(code) {
    await redis.del(key(code));
  }

  return { resolve, invalidate, stats };
}
