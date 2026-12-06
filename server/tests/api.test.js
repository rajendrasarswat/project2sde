import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { createLinkCache } from '../src/services/linkCache.js';
import { createRateLimiter } from '../src/services/rateLimiter.js';
import { ClickBatcher, persistClickBatch } from '../src/services/clicks.js';
import { mongoLinkRepo } from '../src/services/links.js';
import { createClickQueue } from '../src/redis.js';
import { startClickWorker } from '../src/worker.js';
import { Link } from '../src/models/Link.js';
import { ClickDaily, ClickEvent } from '../src/models/Click.js';
import { clearPrefix, mongoAvailable, redisOrNull } from './helpers.js';

// Full stack against real MongoDB + Redis (CI provides both as service containers).
const hasMongo = await mongoAvailable();
const redis = hasMongo ? await redisOrNull() : null;
const ready = Boolean(hasMongo && redis);

describe.skipIf(!ready)('Snip API (MongoDB + Redis)', () => {
  let app;
  let batcher;
  let queue;
  let worker;

  beforeAll(async () => {
    config.redisPrefix = `test-api-${Date.now()}`;
    queue = createClickQueue(redis);
    batcher = new ClickBatcher({ queue, batchSize: 50, flushMs: 50 });
    worker = startClickWorker({ redis });
    app = createApp({
      redis,
      cache: createLinkCache({ redis, repo: mongoLinkRepo, prefix: config.redisPrefix }),
      batcher,
      limiter: createRateLimiter(redis, { prefix: config.redisPrefix }),
    });
  });

  beforeEach(async () => {
    await mongoose.connection.db.dropDatabase();
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  });

  afterAll(async () => {
    await batcher.close();
    await worker.close();
    await queue.close();
    await clearPrefix(redis, config.redisPrefix);
    redis.disconnect();
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  });

  async function signup(email = 'raj@test.dev') {
    const res = await request(app).post('/api/auth/register').send({ name: 'Raj', email, password: 'password123' });
    return res.body.accessToken;
  }
  const auth = (token) => ({ Authorization: `Bearer ${token}` });

  it('shortens a URL anonymously with a 30-day expiry', async () => {
    const res = await request(app).post('/api/links').send({ url: 'https://example.com/some/long/path?x=1' });
    expect(res.status).toBe(201);
    expect(res.body.link.code).toMatch(/^[0-9a-zA-Z]{7}$/);
    const days = (new Date(res.body.link.expiresAt) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);

    const go = await request(app).get(`/${res.body.link.code}`);
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://example.com/some/long/path?x=1');
  });

  it('rejects bad URLs and links back to itself', async () => {
    expect((await request(app).post('/api/links').send({ url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await request(app).post('/api/links').send({ url: 'not a url' })).status).toBe(400);
    expect((await request(app).post('/api/links').send({ url: `${config.publicUrl}/abc1234` })).status).toBe(400);
  });

  it('lets signed-in users pick an alias, and refuses duplicates', async () => {
    expect((await request(app).post('/api/links').send({ url: 'https://a.dev', alias: 'my-cv' })).status).toBe(401);
    const token = await signup();
    const first = await request(app).post('/api/links').set(auth(token)).send({ url: 'https://a.dev', alias: 'my-cv' });
    expect(first.status).toBe(201);
    expect(first.body.link.shortUrl).toBe(`${config.publicUrl}/my-cv`);
    const dup = await request(app).post('/api/links').set(auth(token)).send({ url: 'https://b.dev', alias: 'my-cv' });
    expect(dup.status).toBe(409);
  });

  it('paginates my links with a cursor and never shows other users links', async () => {
    const me = await signup();
    const other = await signup('other@test.dev');
    for (let i = 0; i < 5; i += 1) await request(app).post('/api/links').set(auth(me)).send({ url: `https://site${i}.dev` });
    await request(app).post('/api/links').set(auth(other)).send({ url: 'https://theirs.dev' });

    const page1 = await request(app).get('/api/links?limit=3').set(auth(me));
    expect(page1.body.links).toHaveLength(3);
    expect(page1.body.links[0].longUrl).toBe('https://site4.dev/');
    const page2 = await request(app).get(`/api/links?limit=3&cursor=${page1.body.nextCursor}`).set(auth(me));
    expect(page2.body.links).toHaveLength(2);
    expect(page2.body.nextCursor).toBeNull();
    const all = [...page1.body.links, ...page2.body.links].map((l) => l.longUrl);
    expect(all).not.toContain('https://theirs.dev/');
  });

  it('applies edits immediately by invalidating the cache', async () => {
    const token = await signup();
    const { body } = await request(app).post('/api/links').set(auth(token)).send({ url: 'https://old.dev' });
    const code = body.link.code;
    expect((await request(app).get(`/${code}`)).headers.location).toBe('https://old.dev/');

    await request(app).patch(`/api/links/${code}`).set(auth(token)).send({ url: 'https://new.dev' }).expect(200);
    expect((await request(app).get(`/${code}`)).headers.location).toBe('https://new.dev/');

    await request(app).patch(`/api/links/${code}`).set(auth(token)).send({ disabled: true }).expect(200);
    expect((await request(app).get(`/${code}`)).status).toBe(404);
  });

  it('counts clicks through the queue and worker, and reports stats', async () => {
    const token = await signup();
    const { body } = await request(app).post('/api/links').set(auth(token)).send({ url: 'https://stats.dev' });
    const code = body.link.code;

    for (let i = 0; i < 3; i += 1) await request(app).get(`/${code}`).set('Referer', 'https://www.linkedin.com/');
    for (let i = 0; i < 2; i += 1) {
      await request(app).get(`/${code}`).set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148');
    }
    await batcher.close();

    // Wait for the BullMQ worker to persist the batch.
    let link;
    for (let i = 0; i < 50; i += 1) {
      link = await Link.findOne({ code });
      if (link.clicks === 5) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(link.clicks).toBe(5);

    const stats = await request(app).get(`/api/links/${code}/stats?days=7`).set(auth(token));
    expect(stats.body.totalClicks).toBe(5);
    expect(stats.body.clicksInRange).toBe(5);
    expect(stats.body.daily).toHaveLength(7);
    expect(stats.body.daily.at(-1).count).toBe(5);
    expect(stats.body.referrers).toContainEqual({ name: 'linkedin.com', count: 3 });
    expect(stats.body.devices).toContainEqual({ name: 'mobile', count: 2 });

    const again = await request(app).get(`/api/links/${code}/stats?days=7`).set(auth(token));
    expect(again.body.cached).toBe(true);
  });

  it('processes a retried batch only once (idempotent consumer)', async () => {
    const link = await Link.create({ code: 'retry01', longUrl: 'https://r.dev' });
    const events = Array.from({ length: 4 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId().toString(),
      link: link._id.toString(),
      at: new Date(Date.now() - i * 1000).toISOString(),
      referrer: 'direct',
      device: 'desktop',
      browser: 'Chrome',
      os: 'Linux',
    }));
    const models = { ClickEvent, ClickDaily, Link };
    expect((await persistClickBatch(events, models)).inserted).toBe(4);
    expect((await persistClickBatch(events, models)).inserted).toBe(0); // same job delivered again
    expect((await Link.findById(link._id)).clicks).toBe(4);
    expect(await ClickEvent.countDocuments({ link: link._id })).toBe(4);
  });

  it('only the owner can see, edit or delete a link', async () => {
    const owner = await signup();
    const stranger = await signup('s@test.dev');
    const { body } = await request(app).post('/api/links').set(auth(owner)).send({ url: 'https://mine.dev' });
    const code = body.link.code;
    expect((await request(app).get(`/api/links/${code}/stats`).set(auth(stranger))).status).toBe(404);
    expect((await request(app).delete(`/api/links/${code}`).set(auth(stranger))).status).toBe(404);
    await request(app).delete(`/api/links/${code}`).set(auth(owner)).expect(204);
    expect((await request(app).get(`/${code}`)).status).toBe(404);
  });
});
