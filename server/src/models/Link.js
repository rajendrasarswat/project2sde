import mongoose from 'mongoose';

const linkSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    longUrl: { type: String, required: true, maxlength: 2048 },
    title: { type: String, trim: true, maxlength: 120 },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    custom: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    expiresAt: { type: Date, default: null },
    // Denormalised total, incremented in batches by the analytics worker.
    clicks: { type: Number, default: 0 },
    lastClickedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Dashboard: my links, newest first, paginated by _id.
linkSchema.index({ owner: 1, _id: -1 });

linkSchema.methods.isActive = function isActive(now = new Date()) {
  return !this.disabled && (!this.expiresAt || this.expiresAt > now);
};

linkSchema.methods.toPublic = function toPublic(publicUrl) {
  return {
    id: this._id.toString(),
    code: this.code,
    shortUrl: `${publicUrl}/${this.code}`,
    longUrl: this.longUrl,
    title: this.title ?? null,
    custom: this.custom,
    disabled: this.disabled,
    expiresAt: this.expiresAt,
    clicks: this.clicks,
    lastClickedAt: this.lastClickedAt,
    createdAt: this.createdAt,
  };
};

export const Link = mongoose.models.Link || mongoose.model('Link', linkSchema);
