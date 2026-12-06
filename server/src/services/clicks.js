import { randomBytes } from 'node:crypto';
import UAParser from 'ua-parser-js';
import mongoose from 'mongoose';

const toObjectId = (id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id)));

// 24-hex-char id (same shape as a MongoDB ObjectId) assigned when the click happens, so a batch
// that is retried after a partial failure can't insert the same click twice.
const eventId = () => randomBytes(12).toString('hex');

/** Turns an HTTP request into a small, anonymous click record (no IP address is stored). */
export function clickFromRequest(req, linkId, now = new Date()) {
  const ua = new UAParser(req.headers['user-agent'] || '').getResult();
  let referrer = 'direct';
  const ref = req.headers.referer || req.headers.referrer;
  if (ref) {
    try {
      referrer = new URL(ref).hostname.replace(/^www\./, '') || 'direct';
    } catch {
      referrer = 'unknown';
    }
  }
  const type = ua.device.type;
  return {
    _id: eventId(),
    link: linkId,
    at: now.toISOString(),
    referrer,
    device: type === 'mobile' || type === 'tablet' ? type : /bot|crawl|spider/i.test(ua.ua) ? 'bot' : 'desktop',
    browser: ua.browser.name || 'Other',
    os: ua.os.name || 'Other',
  };
}

/**
 * Buffers clicks in memory and hands them to the queue in batches, so a burst of 1,000 redirects
 * becomes ~5 queue jobs instead of 1,000. The redirect response never waits for this.
 *
 * queue = { add(name, data) => Promise }   (a BullMQ Queue in production)
 */
export class ClickBatcher {
  constructor({ queue, batchSize = 200, flushMs = 1000, onError = (err) => console.error(err) }) {
    this.queue = queue;
    this.batchSize = batchSize;
    this.flushMs = flushMs;
    this.onError = onError;
    this.buffer = [];
    this.timer = null;
    this.pending = new Set();
  }

  record(click) {
    this.buffer.push(click);
    if (this.buffer.length >= this.batchSize) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), this.flushMs);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.buffer.length === 0) return Promise.resolve();
    const events = this.buffer;
    this.buffer = [];
    const job = this.queue
      .add('clicks', { events }, { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 100, removeOnFail: 500 })
      .catch(this.onError)
      .finally(() => this.pending.delete(job));
    this.pending.add(job);
    return job;
  }

  /** Flush everything and wait for it — called on shutdown. */
  async close() {
    this.flush();
    await Promise.all(this.pending);
  }
}

/**
 * Worker step: persists one batch with three bulk writes, whatever the batch size.
 *
 * Jobs are delivered at least once, so this step is idempotent: events carry their own _id, a
 * retried batch skips events that were already inserted, and the counters are only incremented
 * for events inserted by *this* attempt.
 *
 * models = { ClickEvent, ClickDaily, Link }
 */
export async function persistClickBatch(events, models) {
  if (!events?.length) return { inserted: 0, links: [] };
  const { ClickEvent, ClickDaily, Link } = models;

  const docs = events.map((e) => ({ ...e, _id: toObjectId(e._id), link: toObjectId(e.link), at: new Date(e.at) }));
  let fresh = docs;
  try {
    await ClickEvent.collection.insertMany(docs, { ordered: false });
  } catch (err) {
    const writeErrors = err.writeErrors ? [].concat(err.writeErrors) : [];
    if (!writeErrors.length || writeErrors.some((w) => w.code !== 11000)) throw err;
    const duplicates = new Set(writeErrors.map((w) => w.index));
    fresh = docs.filter((_, i) => !duplicates.has(i));
  }
  if (!fresh.length) return { inserted: 0, links: [] };

  const daily = new Map(); // `${link}|${day}` -> count
  const perLink = new Map(); // link -> { count, last }
  for (const e of fresh) {
    const link = e.link.toString();
    const k = `${link}|${e.at.toISOString().slice(0, 10)}`;
    daily.set(k, (daily.get(k) ?? 0) + 1);
    const agg = perLink.get(link) ?? { count: 0, last: e.at };
    agg.count += 1;
    if (e.at > agg.last) agg.last = e.at;
    perLink.set(link, agg);
  }

  await ClickDaily.bulkWrite(
    [...daily].map(([k, count]) => {
      const [link, day] = k.split('|');
      return { updateOne: { filter: { link, day }, update: { $inc: { count } }, upsert: true } };
    }),
    { ordered: false },
  );
  await Link.bulkWrite(
    [...perLink].map(([link, { count, last }]) => ({
      updateOne: { filter: { _id: link }, update: { $inc: { clicks: count }, $max: { lastClickedAt: last } } },
    })),
    { ordered: false },
  );
  return { inserted: fresh.length, links: [...perLink.keys()] };
}
