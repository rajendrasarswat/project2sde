import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { config } from '../config.js';
import { Link } from '../models/Link.js';
import { ClickDaily, ClickEvent } from '../models/Click.js';
import { HttpError, optionalAuth, requireAuth, validateBody } from '../middleware/index.js';
import { createLink, LinkError, normaliseUrl } from '../services/links.js';

const createSchema = z.object({
  url: z.string().min(1).max(2048),
  alias: z.string().trim().max(30).optional().or(z.literal('').transform(() => undefined)),
  title: z.string().trim().max(120).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

const updateSchema = z
  .object({
    url: z.string().min(1).max(2048).optional(),
    title: z.string().trim().max(120).optional(),
    disabled: z.boolean().optional(),
    expiresAt: z.coerce.date().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

const days = (n) => n * 24 * 3600 * 1000;
const isoDay = (d) => d.toISOString().slice(0, 10);

/** Every day in the range, oldest first, with 0 for days without clicks (so charts have no gaps). */
function fillDays(rows, from, to) {
  const byDay = new Map(rows.map((r) => [r.day, r.count]));
  const out = [];
  for (let t = from.getTime(); t <= to.getTime(); t += days(1)) {
    const day = isoDay(new Date(t));
    out.push({ day, count: byDay.get(day) ?? 0 });
  }
  return out;
}

const breakdown = (linkId, since, field) =>
  ClickEvent.aggregate([
    { $match: { link: linkId, at: { $gte: since } } },
    { $group: { _id: `$${field}`, count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 8 },
    { $project: { _id: 0, name: '$_id', count: 1 } },
  ]);

export function linksRouter({ redis, cache, limiter }) {
  const router = Router();
  const { prefix } = { prefix: config.redisPrefix };
  const publicUrl = config.publicUrl;

  async function loadOwned(req) {
    const link = await Link.findOne({ code: req.params.code });
    if (!link || link.owner?.toString() !== req.user.id) throw new HttpError(404, 'Link not found');
    return link;
  }

  router.post(
    '/',
    optionalAuth,
    limiter.middleware((req) =>
      req.user
        ? { key: `create:user:${req.user.id}`, ...config.rateLimits.createUser }
        : { key: `create:ip:${req.ip}`, ...config.rateLimits.createAnon },
    ),
    validateBody(createSchema),
    async (req, res) => {
      const { url, alias, title, expiresInDays } = req.body;
      if (alias && !req.user) throw new HttpError(401, 'Log in to choose a custom alias');
      const longUrl = normaliseUrl(url, publicUrl);
      // Anonymous links expire; signed-in users choose.
      const ttlDays = req.user ? expiresInDays : Math.min(expiresInDays ?? config.anonLinkTtlDays, config.anonLinkTtlDays);
      const link = await createLink({
        redis,
        prefix,
        longUrl,
        alias,
        title,
        owner: req.user?.id ?? null,
        expiresAt: ttlDays ? new Date(Date.now() + days(ttlDays)) : null,
      });
      res.status(201).json({ link: link.toPublic(publicUrl) });
    },
  );

  router.use(requireAuth);

  // Cursor pagination on _id: stable and index-backed, unlike skip/limit on a growing collection.
  router.get('/', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const filter = { owner: req.user.id };
    if (req.query.cursor) {
      if (!mongoose.isValidObjectId(req.query.cursor)) throw new HttpError(400, 'Invalid cursor');
      filter._id = { $lt: req.query.cursor };
    }
    if (req.query.q) {
      const q = String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 100);
      filter.$or = [{ code: new RegExp(q, 'i') }, { longUrl: new RegExp(q, 'i') }, { title: new RegExp(q, 'i') }];
    }
    const links = await Link.find(filter).sort({ _id: -1 }).limit(limit + 1);
    const hasMore = links.length > limit;
    const page = links.slice(0, limit);
    res.json({
      links: page.map((l) => l.toPublic(publicUrl)),
      nextCursor: hasMore ? page.at(-1)._id.toString() : null,
    });
  });

  router.get('/:code', async (req, res) => {
    res.json({ link: (await loadOwned(req)).toPublic(publicUrl) });
  });

  router.patch('/:code', validateBody(updateSchema), async (req, res) => {
    const link = await loadOwned(req);
    const { url, ...rest } = req.body;
    if (url !== undefined) link.longUrl = normaliseUrl(url, publicUrl);
    Object.assign(link, rest);
    await link.save();
    await cache.invalidate(link.code); // the next redirect reads the new target
    res.json({ link: link.toPublic(publicUrl) });
  });

  router.delete('/:code', async (req, res) => {
    const link = await loadOwned(req);
    await Promise.all([
      Link.deleteOne({ _id: link._id }),
      ClickDaily.deleteMany({ link: link._id }),
      ClickEvent.deleteMany({ link: link._id }),
    ]);
    await cache.invalidate(link.code);
    res.status(204).end();
  });

  // Analytics, cached briefly in Redis because dashboards poll it.
  router.get('/:code/stats', async (req, res) => {
    const link = await loadOwned(req);
    const range = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const cacheKey = `${prefix}:stats:${link._id}:${range}`;
    const cached = await redis.get(cacheKey);
    if (cached) return res.json({ ...JSON.parse(cached), cached: true });

    const to = new Date(`${isoDay(new Date())}T00:00:00Z`);
    const from = new Date(to.getTime() - days(range - 1));
    const [daily, referrers, devices, browsers, countInRange] = await Promise.all([
      ClickDaily.find({ link: link._id, day: { $gte: isoDay(from) } }, { _id: 0, day: 1, count: 1 }).lean(),
      breakdown(link._id, from, 'referrer'),
      breakdown(link._id, from, 'device'),
      breakdown(link._id, from, 'browser'),
      ClickDaily.aggregate([
        { $match: { link: link._id, day: { $gte: isoDay(from) } } },
        { $group: { _id: null, total: { $sum: '$count' } } },
      ]),
    ]);
    const body = {
      link: link.toPublic(publicUrl),
      range,
      totalClicks: link.clicks,
      clicksInRange: countInRange[0]?.total ?? 0,
      daily: fillDays(daily, from, to),
      referrers,
      devices,
      browsers,
    };
    await redis.set(cacheKey, JSON.stringify(body), 'EX', config.cache.statsTtlSec);
    res.json({ ...body, cached: false });
  });

  router.use((err, _req, _res, next) => next(err instanceof LinkError ? new HttpError(err.status, err.message) : err));
  return router;
}
