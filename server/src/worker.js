import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'bullmq';
import mongoose from 'mongoose';
import { config } from './config.js';
import { ClickDaily, ClickEvent } from './models/Click.js';
import { Link } from './models/Link.js';
import { persistClickBatch } from './services/clicks.js';
import { createRedis, QUEUE_NAME } from './redis.js';

/** Consumes click batches from BullMQ and writes them to MongoDB, then refreshes cached stats. */
export function startClickWorker({ redis, concurrency = 2 }) {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const result = await persistClickBatch(job.data.events, { ClickEvent, ClickDaily, Link });
      if (result.links.length) {
        const keys = result.links.flatMap((id) => [7, 30, 90].map((d) => `${config.redisPrefix}:stats:${id}:${d}`));
        await redis.del(...keys);
      }
      return result;
    },
    { connection: redis.duplicate({ maxRetriesPerRequest: null }), prefix: config.redisPrefix, concurrency },
  );
  worker.on('failed', (job, err) => console.error(`Click batch ${job?.id} failed (attempt ${job?.attemptsMade})`, err.message));
  return worker;
}

// `npm run worker` runs it as its own process (scale web and worker independently).
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await mongoose.connect(config.mongoUrl, { dbName: config.mongoDbName });
  const redis = createRedis();
  const worker = startClickWorker({ redis });
  console.log('Click worker started');
  const stop = async () => {
    await worker.close();
    await mongoose.disconnect();
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
