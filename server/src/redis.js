import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { config } from './config.js';

export const QUEUE_NAME = 'clicks';

export function createRedis(url = config.redisUrl) {
  const client = new Redis(url, { maxRetriesPerRequest: 3, enableReadyCheck: true });
  client.on('error', (err) => console.error('Redis error:', err.message));
  return client;
}

export function createClickQueue(redis) {
  // BullMQ needs a connection that retries forever (maxRetriesPerRequest: null).
  return new Queue(QUEUE_NAME, {
    connection: redis.duplicate({ maxRetriesPerRequest: null }),
    prefix: config.redisPrefix,
  });
}
