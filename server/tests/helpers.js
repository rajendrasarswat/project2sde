import mongoose from 'mongoose';
import Redis from 'ioredis';

/** True when MongoDB is reachable at MONGO_URL (CI runs it as a service container). */
export async function mongoAvailable() {
  if (!process.env.MONGO_URL) return false;
  try {
    await mongoose.connect(process.env.MONGO_URL, { serverSelectionTimeoutMS: 2000 });
    return true;
  } catch {
    return false;
  }
}

export async function redisOrNull() {
  const client = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    await client.ping();
    return client;
  } catch {
    client.disconnect();
    return null;
  }
}

export const uniquePrefix = (name) => `test:${name}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

export async function clearPrefix(redis, prefix) {
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
}
