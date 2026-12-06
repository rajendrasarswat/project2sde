import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { linksRouter } from './routes/links.js';
import { redirectHandler } from './routes/redirect.js';
import { errorHandler, notFound } from './middleware/index.js';

/**
 * deps = { redis, cache, batcher, limiter, clientDist? }
 * Everything stateful is injected, so tests can build the app around real or fake services.
 */
export function createApp({ redis, cache, batcher, limiter, clientDist }) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  if (!config.isProd) app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    const redisOk = await redis.ping().then(() => true, () => false);
    const dbOk = mongoose.connection.readyState === 1;
    res.status(redisOk && dbOk ? 200 : 503).json({ status: redisOk && dbOk ? 'ok' : 'degraded', redis: redisOk, db: dbOk, cache: cache.stats });
  });

  app.use('/api/auth', authRouter());
  app.use('/api/links', linksRouter({ redis, cache, limiter }));
  app.use('/api', notFound);

  const hasClient = clientDist && fs.existsSync(path.join(clientDist, 'index.html'));
  const indexHtml = hasClient ? path.join(clientDist, 'index.html') : null;
  if (hasClient) app.use(express.static(clientDist, { index: false, maxAge: '1h' }));

  app.get(
    '/:code',
    redirectHandler({
      cache,
      batcher,
      limiter,
      rateLimit: config.rateLimits.redirect,
      sendNotFound: (_req, res, code) =>
        indexHtml ? res.status(404).sendFile(indexHtml) : res.status(404).json({ error: `No link for "${code}"` }),
    }),
  );

  if (hasClient) app.get('/{*splat}', (_req, res) => res.sendFile(indexHtml));
  app.use(errorHandler);
  return app;
}
