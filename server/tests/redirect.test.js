import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createLinkCache } from '../src/services/linkCache.js';
import { createRateLimiter } from '../src/services/rateLimiter.js';
import { config } from '../src/config.js';
import { clearPrefix, redisOrNull, uniquePrefix } from './helpers.js';

// The redirect path end-to-end over HTTP, with a fake link store (no MongoDB needed).
let redis;
let app;
let recorded;
const prefix = uniquePrefix('redirect');

beforeAll(async () => {
  redis = await redisOrNull();
  if (!redis) return;
  recorded = [];
  const repo = {
    async findByCode(code) {
      return code === 'gh12345' ? { id: '0123456789abcdef01234567', url: 'https://github.com/rajendrasarswat', expiresAt: null, active: true } : null;
    },
  };
  const cache = createLinkCache({ redis, repo, prefix });
  app = createApp({
    redis,
    cache,
    batcher: { record: (c) => recorded.push(c) },
    limiter: createRateLimiter(redis, { prefix }),
  });
});

afterAll(async () => {
  if (redis) await clearPrefix(redis, prefix);
  redis?.disconnect();
});

describe('GET /:code', () => {
  it('302-redirects to the long URL and records the click', async (ctx) => {
    if (!redis) return ctx.skip();
    const res = await request(app).get('/gh12345').set('Referer', 'https://twitter.com/x').set('User-Agent', 'Mozilla/5.0 Firefox/130.0');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://github.com/rajendrasarswat');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(recorded.at(-1)).toMatchObject({ link: '0123456789abcdef01234567', referrer: 'twitter.com' });
  });

  it('returns 404 for unknown codes', async (ctx) => {
    if (!redis) return ctx.skip();
    expect((await request(app).get('/zzzzzzz')).status).toBe(404);
  });

  it('rate-limits a single IP that hammers redirects', async (ctx) => {
    if (!redis) return ctx.skip();
    const { limit } = config.rateLimits.redirect;
    const statuses = [];
    for (let i = 0; i < limit + 3; i += 1) {
      statuses.push((await request(app).get('/gh12345').set('X-Forwarded-For', '9.9.9.9')).status);
    }
    expect(statuses.filter((s) => s === 302).length).toBeLessThanOrEqual(limit);
    expect(statuses.at(-1)).toBe(429);
  });

  it('reports health with cache statistics', async (ctx) => {
    if (!redis) return ctx.skip();
    const res = await request(app).get('/api/health');
    expect(res.body.redis).toBe(true);
    expect(res.body.cache.hits).toBeGreaterThan(0);
  });
});
