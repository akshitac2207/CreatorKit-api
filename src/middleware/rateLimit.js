import { env } from '../config/env.js';
import { withRedis } from '../config/redis.js';

// Fixed-window counters per user: INCR the key, and start the window's expiry on the first hit.
async function hit(redis, key, windowSeconds) {
  const [[, count], [, ttl]] = await redis.multi().incr(key).ttl(key).exec();
  let secondsLeft = ttl;
  if (ttl < 0) {
    await redis.expire(key, windowSeconds);
    secondsLeft = windowSeconds;
  }
  return { count, secondsLeft };
}

/** Limits POST /jobs per user. Does nothing without Redis, or if Redis fails. */
export async function limitJobCreation(req, res, next) {
  const limits = [
    { name: 'minute', max: env.rateLimitJobsPerMinute, windowSeconds: 60, label: 'a minute' },
    { name: 'day', max: env.rateLimitJobsPerDay, windowSeconds: 86_400, label: 'a day' },
  ];

  const blocked = await withRedis(async (redis) => {
    for (const limit of limits) {
      const { count, secondsLeft } = await hit(redis, `ratelimit:jobs:${limit.name}:${req.userId}`, limit.windowSeconds);
      if (count > limit.max) return { ...limit, secondsLeft };
    }
    return null;
  });

  if (!blocked) return next();
  res.set('Retry-After', String(blocked.secondsLeft));
  res.status(429).json({
    error: `Too many jobs: you can start at most ${blocked.max} per ${blocked.label}. Try again in ${blocked.secondsLeft} seconds.`,
  });
}
