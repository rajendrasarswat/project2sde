import { Link } from '../models/Link.js';
import { codeForCounter, isValidAlias, SPACE } from './codec.js';

export class LinkError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Only http(s) URLs, and never a link back to this service (avoids redirect loops). */
export function normaliseUrl(input, publicUrl) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new LinkError(400, 'Enter a valid URL, including http:// or https://');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new LinkError(400, 'Only http and https links can be shortened');
  if (url.host === new URL(publicUrl).host) throw new LinkError(400, 'That is already a short link');
  return url.toString();
}

/**
 * Creates a link with either a custom alias or a generated code.
 * Generated codes come from a Redis counter run through a permutation, so they never collide with
 * each other; the unique index still guards against a custom alias that happens to look the same.
 */
export async function createLink({ redis, prefix, longUrl, alias, title, owner, expiresAt }) {
  if (alias) {
    if (!isValidAlias(alias)) throw new LinkError(400, 'Alias must be 3–30 letters, numbers, - or _');
    try {
      return await Link.create({ code: alias, longUrl, title, owner, expiresAt, custom: true });
    } catch (err) {
      if (err.code === 11000) throw new LinkError(409, 'That alias is already taken');
      throw err;
    }
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const counter = await redis.incr(`${prefix}:counter`);
    if (counter >= SPACE) throw new Error('Short code space exhausted');
    try {
      return await Link.create({ code: codeForCounter(counter), longUrl, title, owner, expiresAt });
    } catch (err) {
      if (err.code !== 11000) throw err; // only a clash with a custom alias lands here; take the next counter
    }
  }
  throw new Error('Could not allocate a short code');
}

/** Repository used by the redirect cache. */
export const mongoLinkRepo = {
  async findByCode(code) {
    const link = await Link.findOne({ code }, { longUrl: 1, disabled: 1, expiresAt: 1 }).lean();
    if (!link) return null;
    return { id: link._id.toString(), url: link.longUrl, expiresAt: link.expiresAt, active: !link.disabled };
  },
};
