import 'dotenv/config';

const isTest = process.env.NODE_ENV === 'test';
const isProd = process.env.NODE_ENV === 'production';

function required(name, devFallback) {
  const value = process.env[name] || (isProd ? undefined : devFallback);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProd,
  isTest,
  port: Number(process.env.PORT) || 4000,
  mongoUrl: required('MONGO_URL', isTest ? 'mongodb://127.0.0.1:27017/snip_test' : 'mongodb://127.0.0.1:27017/snip'),
  // Database name, so one Atlas cluster (one connection string) can serve several apps.
  mongoDbName: process.env.MONGO_DB_NAME || undefined,
  redisUrl: required('REDIS_URL', 'redis://127.0.0.1:6379'),
  // Public origin used to build short links. Render sets RENDER_EXTERNAL_URL automatically.
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${Number(process.env.PORT) || 4000}`).replace(/\/$/, ''),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Every Redis key and BullMQ queue is namespaced, so several apps can share one Redis.
  redisPrefix: process.env.REDIS_PREFIX || 'snip',
  jwt: {
    accessSecret: required('JWT_ACCESS_SECRET', 'dev-access-secret'),
    refreshSecret: required('JWT_REFRESH_SECRET', 'dev-refresh-secret'),
    accessTtl: '15m',
    refreshTtlDays: 7,
  },
  cache: {
    linkTtlSec: Number(process.env.LINK_CACHE_TTL_SEC) || 3600,
    notFoundTtlSec: 60,
    statsTtlSec: 30,
  },
  rateLimits: {
    createAnon: { limit: 10, windowSec: 60 },
    createUser: { limit: 60, windowSec: 60 },
    redirect: { limit: 300, windowSec: 60 },
  },
  anonLinkTtlDays: 30,
  clicks: {
    batchSize: Number(process.env.CLICK_BATCH_SIZE) || 200,
    flushMs: Number(process.env.CLICK_FLUSH_MS) || 1000,
    // Run the analytics worker inside the web process (one free-tier service) unless disabled.
    inlineWorker: process.env.INLINE_WORKER !== 'false',
    rawRetentionDays: 90,
  },
};
