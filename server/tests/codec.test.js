import { describe, expect, it } from 'vitest';
import { codeForCounter, decodeBase62, encodeBase62, isValidAlias, permute, SPACE } from '../src/services/codec.js';

describe('short code generation', () => {
  it('produces 7-character base62 codes', () => {
    for (const n of [0, 1, 42, 1_000_000, SPACE - 1]) {
      expect(codeForCounter(n)).toMatch(/^[0-9a-zA-Z]{7}$/);
    }
  });

  it('never repeats a code (200k consecutive counters)', () => {
    const seen = new Set();
    for (let i = 0; i < 200_000; i += 1) seen.add(codeForCounter(i));
    expect(seen.size).toBe(200_000);
  });

  it('stays inside the 62^7 range, including at the very top', () => {
    for (const n of [SPACE - 1, SPACE - 2, SPACE - 1000]) {
      const v = permute(n);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(SPACE);
    }
    expect(() => permute(SPACE)).toThrow();
  });

  it('does not leak the counter: neighbouring counters give unrelated codes', () => {
    let positionsChanged = 0;
    const N = 1000;
    for (let i = 0; i < N; i += 1) {
      const a = codeForCounter(i);
      const b = codeForCounter(i + 1);
      for (let p = 0; p < 7; p += 1) if (a[p] !== b[p]) positionsChanged += 1;
    }
    // Sequential base62 would change ~1 character per step; a good permutation changes almost all.
    expect(positionsChanged / N).toBeGreaterThan(6);
  });

  it('round-trips base62', () => {
    for (const n of [0, 61, 62, 3843, 123_456_789, SPACE - 1]) {
      expect(decodeBase62(encodeBase62(n))).toBe(n);
    }
  });

  it('validates custom aliases and blocks reserved app paths', () => {
    expect(isValidAlias('my-resume_2026')).toBe(true);
    expect(isValidAlias('ab')).toBe(false);
    expect(isValidAlias('has space')).toBe(false);
    expect(isValidAlias('dashboard')).toBe(false);
    expect(isValidAlias('API')).toBe(false);
  });
});
