# Snip — URL Shortener with Real-time Click Analytics

A production-style URL shortener. Short links redirect from a Redis cache. Every click is counted by a background worker, and owners see daily clicks, referrers, devices and browsers.

**Stack:** Node.js · Express 5 · MongoDB · Redis · BullMQ · React 19 · Tailwind CSS · Vitest · Docker · GitHub Actions

**Live demo:** https://snip-cudi.onrender.com (free tier: the first request after ~15 idle minutes takes about 50 s while the server wakes up)

## Features

- **Short, unguessable codes.** 7-character base62 codes come from a Redis counter passed through a keyed Feistel permutation. Codes are collision-free by construction and can't be enumerated.
- **Custom aliases** (`/my-resume`) for signed-in users. Anonymous links expire after 30 days.
- **Redis cache-aside redirects.** Includes negative caching for unknown codes and single-flight protection against cache stampedes.
- **Async click analytics.** Clicks are batched in memory, queued in BullMQ and written to MongoDB by a worker with bulk writes.
- **Analytics dashboard.** Clicks per day (7/30/90 days), top referrers, devices and browsers, plus a QR code for every link.
- **Rate limiting.** A sliding-window log in Redis, run as one atomic Lua script, protects link creation and redirects.
- **Edits take effect immediately.** Changing, pausing or deleting a link invalidates its cache entry.
- **Privacy.** IP addresses are never stored, and raw click rows expire after 90 days (MongoDB TTL index).

## Architecture

```mermaid
flowchart LR
    U[Visitor] -- "GET /aZ3k9Qx" --> W[Express]
    W -- "1. rate limit (Lua)" --> R[(Redis)]
    W -- "2. GET link:aZ3k9Qx" --> R
    W -. "miss only" .-> M[(MongoDB)]
    W -- "302 Location" --> U
    W -- "3. click -> in-memory batch" --> B[ClickBatcher]
    B -- "1 job per ≤200 clicks" --> Q[[BullMQ queue in Redis]]
    Q --> K[Worker]
    K -- "insertMany + bulkWrite" --> M
    D[Dashboard] -- "/api/links/:code/stats" --> W
```

The redirect never waits on MongoDB writes. It does at most two Redis round trips (rate-limit check and cache lookup), then responds. Analytics happen after the response.

## Design decisions

| Problem | Approach | Trade-off |
| --- | --- | --- |
| Unique short codes without "is it taken?" lookups | `INCR` a global counter, then map it through a **bijection** on [0, 62⁷): a 4-round Feistel network over 42 bits with cycle-walking | Codes depend on `CODE_SECRET`. Changing the secret later could produce codes that already exist, so the unique index and a retry loop stay as a backstop |
| Sequential codes are guessable | The Feistel permutation scatters neighbouring counters (tests check that ~all 7 characters change between consecutive links) | Not cryptographically strong, but enough to stop people walking through every link |
| Redirect latency and DB load | **Cache-aside** in Redis with a TTL capped at the link's expiry | Cached entries can be stale until their TTL ends, so every write path calls `invalidate()` |
| Bots scanning random codes | **Negative caching**: unknown codes are cached as "not found" for 60 s | A link created at that exact code shows up after at most 60 s |
| Cache stampede when a hot key expires | **Single-flight**: concurrent misses for the same code share one DB query | Per-instance only. Across instances, at most one query per instance |
| Click writes on the hot path | **Batch then queue.** 1,000 clicks become about 5 BullMQ jobs, and each job is 3 bulk writes | Up to 1 s (`CLICK_FLUSH_MS`) of clicks sit in memory. They are flushed on graceful shutdown, but a hard crash can lose them |
| Retried jobs double-counting clicks | **Idempotent consumer.** Every click gets its `_id` at redirect time, a retried batch skips rows that already exist, and counters only count newly inserted rows | If a job fails *between* the insert and the counter update, a later retry finds the rows already inserted and under-counts by that batch (never over-counts) |
| Analytics queries over millions of clicks | Pre-aggregated `ClickDaily` documents (one per link per day) for the chart, plus indexed raw events for breakdowns | Two writes per batch instead of one |
| Fixed-window limits allow 2× bursts at the boundary | **Sliding-window log** (sorted set + Lua, atomic) | Memory grows with the limit (one entry per request in the window) |
| 301 vs 302 | **302**, so browsers don't cache the redirect and every click is counted | One extra request for repeat visitors |

## Performance

`npm run bench` boots the real Express app and a real Redis, with a link store that simulates a 5 ms MongoDB lookup. It then uses autocannon with 50 connections for 10 s per run. Measured on a 2-vCPU machine, with the load generator on the same machine:

| Scenario | Throughput | p50 | p99 | MongoDB reads |
| --- | --- | --- | --- | --- |
| Cold: every request a new code (cache miss) | 2,068 req/s | 21 ms | 50 ms | 20,724 for 20,674 requests |
| Hot: 100 popular codes (cache hit) | **3,676 req/s** | **12 ms** | **23 ms** | **100 for 36,747 requests** |

On the hot path, 99.7% of redirects were answered from Redis. Throughput rose 1.8× and p99 latency fell by more than half compared with going to the database. To benchmark a deployed instance: `npx autocannon -c 50 -d 20 https://<your-app>/<code>` (raise the redirect rate limit first).

## Running locally

Requires Node 20+, MongoDB and Redis.

```bash
npm run install:all
cp server/.env.example server/.env
npm run dev:server     # API + redirects + inline worker on :4000
npm run dev:client     # React on :5173
```

Or with Docker, which runs the web server and the worker as separate containers:

```bash
docker compose up --build    # http://localhost:4000
```

## Tests

```bash
npm test
```

| Suite | What it proves |
| --- | --- |
| `codec.test.js` | 200k counters give 200k distinct codes, codes stay in range at the top of the space, neighbours look unrelated, aliases are validated |
| `redis-services.test.js` | The rate limiter allows exactly N; **100 concurrent requests across 2 instances give exactly 10 allowed**; the window slides; the cache reads the DB once; **200 concurrent misses make 1 DB read**; negative caching works; TTL is capped at expiry; invalidation works |
| `clicks.test.js` | User-agent and referrer parsing (no IP stored), batching by size and time, nothing lost on shutdown, redirects keep working if the queue is down |
| `redirect.test.js` | 302 with no-store, 404 for unknown codes, per-IP 429, health endpoint |
| `api.test.js` (MongoDB) | Anonymous expiry, URL validation, aliases and conflicts, cursor pagination, ownership checks, cache invalidation on edit and pause, **the full click pipeline (redirect → BullMQ → worker → stats)**, idempotent retries |

CI runs every suite against MongoDB and Redis containers on each push.

## API

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| GET | `/:code` | – | 302 redirect (rate-limited per IP) |
| POST | `/api/links` | optional | `{ url, alias?, title?, expiresInDays? }` (aliases need login) |
| GET | `/api/links?cursor=&q=` | ✓ | My links, newest first, cursor-paginated, searchable |
| GET / PATCH / DELETE | `/api/links/:code` | ✓ owner | View, edit `{ url, title, disabled, expiresAt }` or delete |
| GET | `/api/links/:code/stats?days=7\|30\|90` | ✓ owner | Daily series and breakdowns (cached 30 s) |
| POST | `/api/auth/register` · `/login` · `/refresh` · `/logout` | | JWT access token and rotating httpOnly refresh cookie |
| GET | `/api/health` | | MongoDB/Redis status and cache hit/miss counters |

## Deploying (Render + MongoDB Atlas)

1. Create a free MongoDB Atlas cluster and copy its connection string.
2. Create a Redis (Render Key Value or Upstash). BullMQ needs the `noeviction` memory policy.
3. On Render choose **New → Blueprint**, pick this repo, and paste `MONGO_URL` and `REDIS_URL`. The worker runs inside the web service (`INLINE_WORKER=true`), so it fits the free tier.

## Project structure

```
server/src/
  index.js               Boot, wiring, graceful shutdown (flushes click buffer)
  worker.js              BullMQ consumer (inline or `npm run worker`)
  app.js                 Express app: API, redirect route, static client
  routes/redirect.js     The hot path
  routes/links.js        CRUD, pagination, analytics
  services/codec.js      Feistel permutation + base62
  services/linkCache.js  Cache-aside, negative caching, single-flight
  services/rateLimiter.js  Sliding-window Lua script
  services/clicks.js     UA parsing, ClickBatcher, idempotent persistence
server/scripts/bench-redirect.js
client/src/pages/        Home (shorten + QR), Dashboard, Stats (SVG chart), NotFound
```
