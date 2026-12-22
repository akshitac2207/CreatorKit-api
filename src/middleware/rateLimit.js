import { env } from '../config/env.js';
import { withRedis } from '../config/redis.js';

/** The Redis keys that count one user's POST /jobs calls (minute and day windows). */
const jobLimitKey = (name, userId) => `ratelimit:jobs:${name}:${userId}`;
export const videoLimitKey = (userId) => `ratelimit:videos:hour:${userId}`;
export const voiceLimitKey = (userId) => `ratelimit:voice:hour:${userId}`;
/** Every per-user rate limit counter, so DELETE /me can clear them. */
export const userLimitKeys = (userId) => [
  ...['minute', 'day'].map((name) => jobLimitKey(name, userId)),
  videoLimitKey(userId),
  voiceLimitKey(userId),
];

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
      const { count, secondsLeft } = await hit(redis, jobLimitKey(limit.name, req.userId), limit.windowSeconds);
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

export const VIDEO_URL_LIMIT = { max: 10, windowSeconds: 60 * 60 };

/** Limits POST /videos/upload-url to 10 an hour per user. Does nothing without Redis. */
export async function limitVideoUploadUrls(req, res, next) {
  const blocked = await withRedis(async (redis) => {
    const { count, secondsLeft } = await hit(redis, videoLimitKey(req.userId), VIDEO_URL_LIMIT.windowSeconds);
    return count > VIDEO_URL_LIMIT.max ? secondsLeft : null;
  });

  if (!blocked) return next();
  res.set('Retry-After', String(blocked));
  res.status(429).json({
    error: `Too many video uploads: you can start at most ${VIDEO_URL_LIMIT.max} an hour. Try again in ${Math.ceil(blocked / 60)} minutes.`,
  });
}

export const VOICE_LIMIT = { max: 20, windowSeconds: 60 * 60 };

/** Limits POST /voice/transcribe to 20 an hour per user. Does nothing without Redis. */
export async function limitVoiceTranscribe(req, res, next) {
  const blocked = await withRedis(async (redis) => {
    const { count, secondsLeft } = await hit(redis, voiceLimitKey(req.userId), VOICE_LIMIT.windowSeconds);
    return count > VOICE_LIMIT.max ? secondsLeft : null;
  });

  if (!blocked) return next();
  res.set('Retry-After', String(blocked));
  res.status(429).json({
    error: `Too many voice uploads: you can send at most ${VOICE_LIMIT.max} an hour. Try again in ${Math.ceil(blocked / 60)} minutes.`,
  });
}

export const AUTH_LIMIT = { max: 10, windowSeconds: 15 * 60 };

/**
 * Limits one auth endpoint ("register" or "login") per client IP: 10 requests per 15 minutes
 * for each endpoint. Skipped without Redis. Behind a proxy, set Express "trust proxy" so
 * req.ip is the client and not the proxy.
 */
export const limitAuthByIp = (name) => async (req, res, next) => {
  const blocked = await withRedis(async (redis) => {
    const { count, secondsLeft } = await hit(redis, `ratelimit:auth:${name}:${req.ip}`, AUTH_LIMIT.windowSeconds);
    return count > AUTH_LIMIT.max ? secondsLeft : null;
  });

  if (!blocked) return next();
  res.set('Retry-After', String(blocked));
  res.status(429).json({
    error: `Too many ${name} attempts from this address. Try again in ${Math.ceil(blocked / 60)} minutes.`,
  });
};
