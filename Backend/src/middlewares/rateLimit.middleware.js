import { getRedisClient, isRedisReady } from '../services/redis.service.js';

/**
 * Sliding-window rate limiter backed by Redis Sorted Sets when Redis is ready,
 * with graceful fallback to an in-memory map if Redis is disconnected.
 */
export const createRateLimiter = ({
  windowMs = 60_000,
  max = 30,
  keyPrefix = 'rl',
  message = 'Too many requests. Please try again shortly.',
  keyGenerator = null,
} = {}) => {
  const hits = new Map();

  const pruneInterval = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) hits.delete(key);
      else hits.set(key, fresh);
    }
  }, Math.max(windowMs, 30_000));
  pruneInterval.unref?.();

  const middleware = async (req, res, next) => {
    if (process.env.DISABLE_RATE_LIMIT === 'true') {
      return next();
    }

    const identity =
      (typeof keyGenerator === 'function' ? keyGenerator(req) : null) ||
      req.user?._id?.toString() ||
      req.captain?._id?.toString() ||
      req.ip ||
      'unknown';

    const bucketKey = `${keyPrefix}:${identity}`;
    const now = Date.now();
    const cutoff = now - windowMs;

    if (isRedisReady()) {
      try {
        const redis = getRedisClient();
        const redisKey = `rl:${bucketKey}`;
        const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
        const ttlSec = Math.max(1, Math.ceil(windowMs / 1000) + 1);

        const pipe = redis.pipeline();
        pipe.zremrangebyscore(redisKey, '-inf', cutoff);
        pipe.zcard(redisKey);
        const resArr = await pipe.exec();
        const count = Number(resArr?.[1]?.[1] || 0);

        if (count >= max) {
          const retryAfterSec = Math.max(1, Math.ceil(windowMs / 1000));
          res.setHeader('Retry-After', String(retryAfterSec));
          return res.status(429).json({
            status: 'error',
            code: 'RATE_LIMIT_EXCEEDED',
            message,
            retryAfterSeconds: retryAfterSec,
            requestId: req.requestId,
          });
        }

        await redis.pipeline().zadd(redisKey, now, member).expire(redisKey, ttlSec).exec();
        return next();
      } catch {
        // Fallback to local sliding window
      }
    }

    const recent = (hits.get(bucketKey) || []).filter((t) => t > cutoff);
    if (recent.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        status: 'error',
        code: 'RATE_LIMIT_EXCEEDED',
        message,
        retryAfterSeconds: retryAfterSec,
        requestId: req.requestId,
      });
    }

    recent.push(now);
    hits.set(bucketKey, recent);
    return next();
  };

  middleware.reset = () => hits.clear();
  return middleware;
};
