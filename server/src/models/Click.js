import mongoose from 'mongoose';
import { config } from '../config.js';

/** One row per click, kept for 90 days (TTL index) for referrer/device breakdowns. */
const clickEventSchema = new mongoose.Schema(
  {
    link: { type: mongoose.Schema.Types.ObjectId, ref: 'Link', required: true },
    at: { type: Date, required: true },
    referrer: { type: String, default: 'direct' },
    device: { type: String, default: 'desktop' },
    browser: { type: String, default: 'Other' },
    os: { type: String, default: 'Other' },
  },
  { versionKey: false },
);
clickEventSchema.index({ link: 1, at: -1 });
clickEventSchema.index({ at: 1 }, { expireAfterSeconds: config.clicks.rawRetentionDays * 24 * 3600 });

/** Pre-aggregated daily counts: the time-series chart reads ≤ 365 tiny docs instead of every click. */
const clickDailySchema = new mongoose.Schema(
  {
    link: { type: mongoose.Schema.Types.ObjectId, ref: 'Link', required: true },
    day: { type: String, required: true }, // YYYY-MM-DD (UTC)
    count: { type: Number, default: 0 },
  },
  { versionKey: false },
);
clickDailySchema.index({ link: 1, day: 1 }, { unique: true });

export const ClickEvent = mongoose.models.ClickEvent || mongoose.model('ClickEvent', clickEventSchema);
export const ClickDaily = mongoose.models.ClickDaily || mongoose.model('ClickDaily', clickDailySchema);
