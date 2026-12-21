import Redis from 'ioredis';
import { env } from './env.js';

// Redis is optional. With REDIS_URL unset, or Redis unreachable, the API keeps working
// without the job lists and rate limits. One warning is logged when it first goes missing.
let client;
let created = false;
let warned = false;
let override; // undefined: use REDIS_URL; otherwise a fake client, or null for "no Redis"

function warnOnce(reason) {
  if (warned) return;
  warned = true;
  console.warn(`Redis unavailable (${reason}); continuing without it`);
}

function createClient(url) {
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false, // fail fast while disconnected instead of queueing
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    retryStrategy: (attempt) => Math.min(attempt * 500, 10_000), // keep trying in the background
  });
  redis.on('error', (err) => warnOnce(err.message || err.code || 'connection error'));
  redis.on('ready', () => {
    warned = false; // warn again if it drops later
  });
  redis.connect().catch(() => {}); // the error handler above logs it
  return redis;
}

/** The shared client, or null when REDIS_URL is not set. */
export function getRedis() {
  if (override !== undefined) return override;
  if (!env.redisUrl) return null;
  if (!created) {
    created = true;
    client = createClient(env.redisUrl);
  }
  return client;
}

/** Runs fn(redis); returns null when Redis is off or the call fails. Never throws. */
export async function withRedis(fn) {
  const redis = getRedis();
  if (!redis) return null;
  try {
    return await fn(redis);
  } catch (err) {
    warnOnce(err.message);
    return null;
  }
}

/** "up", "down" or "disabled", for /health. */
export async function redisStatus() {
  const redis = getRedis();
  if (!redis) return 'disabled';
  try {
    return (await redis.ping()) === 'PONG' ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

export async function closeRedis() {
  if (client) await client.quit().catch(() => client.disconnect());
  client = undefined;
  created = false;
}

/** Tests pass a fake client, or null for no Redis; undefined goes back to REDIS_URL. */
export function setRedisForTests(fake) {
  override = fake;
  warned = false;
}
