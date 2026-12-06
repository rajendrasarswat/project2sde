/**
 * Benchmarks the redirect hot path (Express + Redis cache + rate limiter + click batching).
 *
 * Boots the real app with a real Redis, but with a link store that simulates a MongoDB lookup
 * (DB_LATENCY_MS, default 5 ms), then fires requests with autocannon:
 *   1. cold: every request uses a new code  -> cache miss -> "DB" read
 *   2. hot:  requests rotate over 100 codes -> served from Redis
 *
 *   REDIS_URL=redis://127.0.0.1:6379 node scripts/bench-redirect.js
 *
 * To benchmark a deployed instance instead:  npx autocannon -c 50 -d 20 https://<host>/<code>
 */
import http from 'node:http';
import autocannon from 'autocannon';
import { config } from '../src/config.js';
import { createApp } from '../src/app.js';
import { createRedis } from '../src/redis.js';
import { createLinkCache } from '../src/services/linkCache.js';
import { createRateLimiter } from '../src/services/rateLimiter.js';

const DB_LATENCY_MS = Number(process.env.DB_LATENCY_MS ?? 5);
const DURATION = Number(process.env.DURATION ?? 10);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 50);

config.redisPrefix = `bench-${Date.now()}`;
config.rateLimits.redirect.limit = 1e9; // the benchmark is one IP; don't let the limiter cap it

const redis = createRedis();
let dbReads = 0;
const repo = {
  async findByCode(code) {
    dbReads += 1;
    await new Promise((r) => setTimeout(r, DB_LATENCY_MS));
    return { id: '0123456789abcdef01234567', url: `https://example.com/${code}`, expiresAt: null, active: true };
  },
};
let clicks = 0;
const app = createApp({
  redis,
  cache: createLinkCache({ redis, repo, prefix: config.redisPrefix }),
  batcher: { record: () => (clicks += 1) },
  limiter: createRateLimiter(redis, { prefix: config.redisPrefix }),
});
const server = http.createServer(app).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

function run(title, pathFor) {
  let i = 0;
  return new Promise((resolve, reject) => {
    autocannon(
      {
        url: base,
        connections: CONNECTIONS,
        duration: DURATION,
        requests: [{ method: 'GET', setupRequest: (req) => ({ ...req, path: pathFor(i++) }) }],
      },
      (err, res) => (err ? reject(err) : resolve({ title, res })),
    );
  });
}

const fmt = ({ title, res }) =>
  `${title.padEnd(30)} ${String(Math.round(res.requests.average)).padStart(7)} req/s   ` +
  `p50 ${res.latency.p50} ms   p99 ${res.latency.p99} ms   errors ${res.errors + res.timeouts}`;

console.log(`Simulated DB latency ${DB_LATENCY_MS} ms · ${CONNECTIONS} connections · ${DURATION}s per run\n`);
const cold = await run('cold (every code new)', (n) => `/c${String(n).padStart(6, '0')}`);
const readsCold = dbReads;
const hot = await run('hot (100 popular codes)', (n) => `/h${String(n % 100).padStart(6, '0')}`);
console.log(fmt(cold));
console.log(fmt(hot));
console.log(`\nDB reads: ${readsCold} for ${cold.res.requests.total} cold requests, ${dbReads - readsCold} for ${hot.res.requests.total} hot requests`);
console.log(`Clicks handed to the batcher: ${clicks}`);

const keys = await redis.keys(`${config.redisPrefix}*`);
for (let i = 0; i < keys.length; i += 500) await redis.del(...keys.slice(i, i + 500));
server.close();
redis.disconnect();
