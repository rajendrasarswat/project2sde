import { createHash } from 'node:crypto';

/**
 * Short-code generation.
 *
 * A global Redis counter (INCR) gives every link a unique integer. Encoding that integer straight
 * to base62 would produce sequential, guessable codes (0000001, 0000002, ...), letting anyone walk
 * through every link. So the counter is first passed through a keyed *permutation* of
 * [0, 62^7): a 4-round Feistel network over 42 bits, with "cycle walking" to stay inside 62^7.
 *
 * A permutation is one-to-one, so distinct counters always give distinct codes: generated codes
 * never collide with each other and no "is this code taken?" lookup is needed. Neighbouring
 * counters map to unrelated-looking codes. 62^7 ≈ 3.5 trillion codes before they need to grow.
 */
export const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const CODE_LENGTH = 7;
export const SPACE = 62 ** CODE_LENGTH; // 3,521,614,606,208 < 2^42, exact as a JS number
const HALF_BITS = 21;
const HALF = 2 ** HALF_BITS;
const MASK = HALF - 1;

function roundKeys(secret) {
  const digest = createHash('sha256').update(secret).digest();
  return [0, 4, 8, 12].map((i) => digest.readUInt32BE(i));
}

let KEYS = roundKeys(process.env.CODE_SECRET || 'snip-default-code-secret');
/** Changing the secret after links exist changes future codes, so set it once per deployment. */
export function setCodeSecret(secret) {
  KEYS = roundKeys(secret);
}

// Round function: any deterministic mix works; Feistel stays invertible regardless.
function mix(x, key) {
  let h = Math.imul(x ^ key, 0x5bd1e995) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2d) >>> 0;
  return (h ^ (h >>> 15)) & MASK;
}

function feistel(n) {
  let left = Math.floor(n / HALF);
  let right = n % HALF;
  for (const key of KEYS) {
    const next = left ^ mix(right, key);
    left = right;
    right = next;
  }
  return left * HALF + right;
}

/** Bijection on [0, 62^7). Cycle walking: re-apply until the value lands inside the range. */
export function permute(counter) {
  if (!Number.isSafeInteger(counter) || counter < 0 || counter >= SPACE) throw new Error('Counter out of range');
  let v = feistel(counter);
  while (v >= SPACE) v = feistel(v);
  return v;
}

export function encodeBase62(value, length = CODE_LENGTH) {
  let n = value;
  let out = '';
  while (n > 0) {
    out = ALPHABET[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out.padStart(length, ALPHABET[0]);
}

export function decodeBase62(code) {
  let n = 0;
  for (const ch of code) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error(`Invalid base62 character: ${ch}`);
    n = n * 62 + i;
  }
  return n;
}

export const codeForCounter = (counter) => encodeBase62(permute(counter));

// Custom aliases: letters, digits, '-' and '_'.
export const ALIAS_PATTERN = /^[A-Za-z0-9_-]{3,30}$/;
// Paths the app itself uses, which can never be aliases.
export const RESERVED = new Set(['api', 'login', 'register', 'dashboard', 'links', 'stats', 'assets', 'favicon.ico', 'robots.txt', 'health', 'about']);

export function isValidAlias(alias) {
  return ALIAS_PATTERN.test(alias) && !RESERVED.has(alias.toLowerCase());
}
