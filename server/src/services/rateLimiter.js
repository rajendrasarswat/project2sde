/**
 * Sliding-window-log rate limiter in Redis.
 *
 * Each key is a sorted set of request timestamps. A Lua script runs atomically on the Redis
 * server: drop entries older than the window, count what is left, and add the new request only
 * if it is under the limit. Atomic + shared across instances, and unlike a fixed window it does
 * not allow a 2x burst at the window boundary.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
local allowed = 0
if count < limit then
  redis.call('ZADD', key, now, member)
  count = count + 1
  allowed = 1
end
redis.call('PEXPIRE', key, window)

local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local resetMs = window
if oldest[2] then resetMs = tonumber(oldest[2]) + window - now end
return { allowed, count, resetMs }
`;

let seq = 0;

export function createRateLimiter(redis, { prefix }) {
  if (!redis.slidingWindow) {
    redis.defineCommand('slidingWindow', { numberOfKeys: 1, lua: SLIDING_WINDOW_LUA });
  }

  async function consume(id, { limit, windowSec }) {
    const now = Date.now();
    seq = (seq + 1) % 1_000_000;
    const [allowed, count, resetMs] = await redis.slidingWindow(
      `${prefix}:rl:${id}`,
      now,
      windowSec * 1000,
      limit,
      `${now}-${process.pid}-${seq}`,
    );
    return {
      allowed: allowed === 1,
      limit,
      remaining: Math.max(0, limit - count),
      resetSec: Math.max(1, Math.ceil(resetMs / 1000)),
    };
  }

  /** Express middleware. `policy(req)` returns { key, limit, windowSec }. Fails open if Redis is down. */
  function middleware(policy) {
    return async (req, res, next) => {
      const { key, limit, windowSec } = policy(req);
      let result;
      try {
        result = await consume(key, { limit, windowSec });
      } catch (err) {
        console.error('Rate limiter unavailable, allowing request', err.message);
        return next();
      }
      res.set('RateLimit-Limit', String(result.limit));
      res.set('RateLimit-Remaining', String(result.remaining));
      res.set('RateLimit-Reset', String(result.resetSec));
      if (!result.allowed) {
        res.set('Retry-After', String(result.resetSec));
        return res.status(429).json({ error: `Too many requests. Try again in ${result.resetSec}s.` });
      }
      return next();
    };
  }

  return { consume, middleware };
}
