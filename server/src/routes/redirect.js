import { ALIAS_PATTERN, RESERVED } from '../services/codec.js';
import { clickFromRequest } from '../services/clicks.js';

/**
 * GET /:code — the hot path. Redis lookup -> 302 -> analytics recorded asynchronously.
 *
 * 302 (not 301) on purpose: browsers cache 301s forever, which would hide repeat clicks from the
 * analytics and stop a changed or disabled link from taking effect.
 */
export function redirectHandler({ cache, batcher, limiter, rateLimit, sendNotFound }) {
  return async (req, res, next) => {
    const { code } = req.params;
    if (!ALIAS_PATTERN.test(code) || RESERVED.has(code.toLowerCase())) return next();

    // Per-IP limit on redirects stops one client from scanning codes. Fails open if Redis hiccups.
    const rate = await limiter.consume(`redirect:${req.ip}`, rateLimit).catch(() => ({ allowed: true }));
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.resetSec));
      return res.status(429).send('Too many requests');
    }

    const link = await cache.resolve(code);
    if (!link) return sendNotFound(req, res, code);

    batcher.record(clickFromRequest(req, link.id));
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'unsafe-url');
    return res.redirect(302, link.url);
  };
}
