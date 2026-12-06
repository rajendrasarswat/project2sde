import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { config } from './config.js';
import { createApp } from './app.js';
import { createClickQueue, createRedis } from './redis.js';
import { createLinkCache } from './services/linkCache.js';
import { ClickBatcher } from './services/clicks.js';
import { createRateLimiter } from './services/rateLimiter.js';
import { mongoLinkRepo } from './services/links.js';
import { startClickWorker } from './worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  await mongoose.connect(config.mongoUrl, { dbName: config.mongoDbName });
  const redis = createRedis();
  await redis.ping();
  console.log('MongoDB and Redis connected');

  const queue = createClickQueue(redis);
  const batcher = new ClickBatcher({ queue, batchSize: config.clicks.batchSize, flushMs: config.clicks.flushMs });
  const cache = createLinkCache({
    redis,
    repo: mongoLinkRepo,
    prefix: config.redisPrefix,
    ttlSec: config.cache.linkTtlSec,
    notFoundTtlSec: config.cache.notFoundTtlSec,
  });
  const limiter = createRateLimiter(redis, { prefix: config.redisPrefix });
  const worker = config.clicks.inlineWorker ? startClickWorker({ redis }) : null;

  const app = createApp({ redis, cache, batcher, limiter, clientDist: path.resolve(__dirname, '../../client/dist') });
  const server = http.createServer(app);
  server.listen(config.port, () => console.log(`Snip listening on :${config.port} (${config.publicUrl})`));

  const shutdown = async (signal) => {
    console.log(`${signal}: flushing click buffer and shutting down`);
    server.close();
    await batcher.close();
    await worker?.close();
    await queue.close();
    await mongoose.disconnect();
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start', err);
  process.exit(1);
});
