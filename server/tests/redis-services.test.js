import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from '../src/services/rateLimiter.js';
import { createLinkCache } from '../src/services/linkCache.js';
import { clearPrefix, redisOrNull, uniquePrefix } from './helpers.js';

let redis;
const prefixes = [];
const prefix = (name) => {
  const p = uniquePrefix(name);
  prefixes.push(p);
  return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  redis = await redisOrNull();
});
afterAll(async () => {
  if (redis) for (const p of prefixes) await clearPrefix(redis, p);
  redis?.disconnect();
});

describe('sliding-window rate limiter (Redis + Lua)', () => {
  it('allows exactly `limit` requests per window', async (ctx) => {
    if (!redis) return ctx.skip();
    const rl = createRateLimiter(redis, { prefix: prefix('rl') });
    const results = [];
    for (let i = 0; i < 7; i += 1) results.push(await rl.consume('ip1', { limit: 5, windowSec: 60 }));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false, false]);
    expect(results[4].remaining).toBe(0);
    expect((await rl.consume('ip2', { limit: 5, windowSec: 60 })).allowed).toBe(true);
  });

  it('is atomic under concurrency: 100 parallel requests, limit 10 -> exactly 10 allowed', async (ctx) => {
    if (!redis) return ctx.skip();
    const p = prefix('rl');
    // Two limiter instances = two app servers sharing one Redis.
    const a = createRateLimiter(redis, { prefix: p });
    const b = createRateLimiter(redis.duplicate(), { prefix: p });
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).consume('hot', { limit: 10, windowSec: 60 })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
  });

  it('frees capacity as old requests slide out of the window', async (ctx) => {
    if (!redis) return ctx.skip();
    const rl = createRateLimiter(redis, { prefix: prefix('rl') });
    expect((await rl.consume('k', { limit: 2, windowSec: 1 })).allowed).toBe(true);
    expect((await rl.consume('k', { limit: 2, windowSec: 1 })).allowed).toBe(true);
    expect((await rl.consume('k', { limit: 2, windowSec: 1 })).allowed).toBe(false);
    await sleep(1100);
    expect((await rl.consume('k', { limit: 2, windowSec: 1 })).allowed).toBe(true);
  });
});

describe('link cache (cache-aside)', () => {
  function fakeRepo(links) {
    const repo = {
      reads: 0,
      async findByCode(code) {
        repo.reads += 1;
        await sleep(10); // pretend to be a database
        return links[code] ?? null;
      },
    };
    return repo;
  }

  it('reads MongoDB once, then serves from Redis', async (ctx) => {
    if (!redis) return ctx.skip();
    const repo = fakeRepo({ abc1234: { id: 'L1', url: 'https://example.com', expiresAt: null, active: true } });
    const cache = createLinkCache({ redis, repo, prefix: prefix('cache') });
    for (let i = 0; i < 5; i += 1) {
      expect(await cache.resolve('abc1234')).toMatchObject({ id: 'L1', url: 'https://example.com' });
    }
    expect(repo.reads).toBe(1);
    expect(cache.stats).toMatchObject({ hits: 4, misses: 1 });
  });

  it('collapses a stampede of concurrent misses into one DB read', async (ctx) => {
    if (!redis) return ctx.skip();
    const repo = fakeRepo({ hot0001: { id: 'L2', url: 'https://hot.example', expiresAt: null, active: true } });
    const cache = createLinkCache({ redis, repo, prefix: prefix('cache') });
    const results = await Promise.all(Array.from({ length: 200 }, () => cache.resolve('hot0001')));
    expect(results.every((r) => r.url === 'https://hot.example')).toBe(true);
    expect(repo.reads).toBe(1);
  });

  it('caches unknown codes as not-found, so random scans do not reach the DB', async (ctx) => {
    if (!redis) return ctx.skip();
    const repo = fakeRepo({});
    const cache = createLinkCache({ redis, repo, prefix: prefix('cache') });
    expect(await cache.resolve('nope123')).toBeNull();
    expect(await cache.resolve('nope123')).toBeNull();
    expect(repo.reads).toBe(1);
  });

  it('treats disabled and expired links as not found and never caches past expiry', async (ctx) => {
    if (!redis) return ctx.skip();
    const p = prefix('cache');
    const soon = new Date(Date.now() + 1500);
    const repo = fakeRepo({
      off0001: { id: 'L3', url: 'https://x.dev', expiresAt: null, active: false },
      old0001: { id: 'L4', url: 'https://x.dev', expiresAt: new Date(Date.now() - 1000), active: true },
      soon001: { id: 'L5', url: 'https://x.dev', expiresAt: soon, active: true },
    });
    const cache = createLinkCache({ redis, repo, prefix: p, ttlSec: 3600 });
    expect(await cache.resolve('off0001')).toBeNull();
    expect(await cache.resolve('old0001')).toBeNull();
    expect(await cache.resolve('soon001')).not.toBeNull();
    expect(await redis.ttl(`${p}:link:soon001`)).toBeLessThanOrEqual(2);
  });

  it('serves the new target after invalidation', async (ctx) => {
    if (!redis) return ctx.skip();
    const links = { edit001: { id: 'L6', url: 'https://old.example', expiresAt: null, active: true } };
    const cache = createLinkCache({ redis, repo: fakeRepo(links), prefix: prefix('cache') });
    expect((await cache.resolve('edit001')).url).toBe('https://old.example');
    links.edit001 = { ...links.edit001, url: 'https://new.example' };
    expect((await cache.resolve('edit001')).url).toBe('https://old.example'); // still cached
    await cache.invalidate('edit001');
    expect((await cache.resolve('edit001')).url).toBe('https://new.example');
  });
});
