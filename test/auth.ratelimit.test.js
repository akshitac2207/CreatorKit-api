import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { User } from '../src/models/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { limitAuthByIp, AUTH_LIMIT } from '../src/middleware/rateLimit.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeRedis } from './helpers/fakeRedis.js';

process.env.JWT_SECRET = 'test-secret';

const login = () => request(app).post('/auth/login').send({ email: 'nobody@example.com', password: 'whatever-pass' });
const register = (n) =>
  request(app).post('/auth/register').send({ email: `u${n}@example.com`, password: 'correct-horse', consent: true });

before(startTestDB);
after(async () => {
  setRedisForTests(null);
  await stopTestDB();
});
beforeEach(async () => {
  await clearTestDB();
  setRedisForTests(null);
});

describe('IP rate limit on /auth', () => {
  test('is 10 per 15 minutes', () => {
    assert.deepEqual(AUTH_LIMIT, { max: 10, windowSeconds: 900 });
  });

  test('login: the 11th attempt gets 429 with Retry-After and a message', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 10; i++) assert.equal((await login()).status, 401);

    const res = await login();
    assert.equal(res.status, 429);
    assert.equal(res.headers['retry-after'], '900');
    assert.match(res.body.error, /Too many login attempts/);
    assert.match(res.body.error, /15 minutes/);
  });

  test('register: the 11th attempt gets 429 and creates no user', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 10; i++) await register(i).expect(201);

    const res = await register(10);
    assert.equal(res.status, 429);
    assert.equal(res.headers['retry-after'], '900');
    assert.match(res.body.error, /Too many register attempts/);
    assert.equal(await User.countDocuments(), 10);
  });

  test('login and register are counted separately', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 10; i++) await login();
    assert.equal((await login()).status, 429);
    await register(1).expect(201);
  });

  test('is skipped when Redis is off', async () => {
    for (let i = 0; i < 15; i++) assert.equal((await login()).status, 401);
  });

  test('is skipped when Redis fails', async () => {
    setRedisForTests(new FakeRedis({ down: true }));
    for (let i = 0; i < 15; i++) assert.equal((await login()).status, 401);
  });

  test('counts each client IP on its own', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    const run = async (ip) => {
      let status;
      const res = { set() {}, status(code) { status = code; return this; }, json() {} };
      let passed = false;
      await limitAuthByIp('login')({ ip }, res, () => { passed = true; });
      return passed ? 'next' : status;
    };

    for (let i = 0; i < 10; i++) assert.equal(await run('203.0.113.5'), 'next');
    assert.equal(await run('203.0.113.5'), 429);
    assert.equal(await run('198.51.100.7'), 'next');
    assert.ok(redis.counters.has('ratelimit:auth:login:203.0.113.5'));
    assert.ok(redis.counters.has('ratelimit:auth:login:198.51.100.7'));
  });
});
