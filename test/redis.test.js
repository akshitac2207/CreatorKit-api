import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { Job } from '../src/models/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeRedis } from './helpers/fakeRedis.js';

process.env.JWT_SECRET = 'test-secret';

const profile = { niche: 'Home fitness', goal: 'Grow to 10k followers', platforms: ['tiktok'] };
let alice;
let bob;

async function registerUser(email) {
  const res = await request(app).post('/auth/register').send({ email, password: 'correct-horse', consent: true }).expect(201);
  const auth = `Bearer ${res.body.token}`;
  await request(app).put('/profile').set('Authorization', auth).send(profile).expect(200);
  return { auth, userId: res.body.user.id };
}

const createJob = (user, body = { type: 'plan' }) =>
  request(app).post('/jobs').set('Authorization', user.auth).send(body);

let savedEnv;
before(async () => {
  await startTestDB();
  savedEnv = { ...process.env };
});
after(async () => {
  setRedisForTests(undefined);
  await stopTestDB();
});
beforeEach(async () => {
  process.env.RATE_LIMIT_JOBS_PER_MINUTE = '5';
  process.env.RATE_LIMIT_JOBS_PER_DAY = '30';
  await clearTestDB();
  setRedisForTests(null);
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
});
after(() => {
  for (const key of ['RATE_LIMIT_JOBS_PER_MINUTE', 'RATE_LIMIT_JOBS_PER_DAY']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('rate limit on POST /jobs', () => {
  test('allows 5 jobs a minute, then answers 429 with Retry-After and a message', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 5; i++) await createJob(alice).expect(201);

    const res = await createJob(alice);
    assert.equal(res.status, 429);
    assert.equal(res.headers['retry-after'], '60');
    assert.match(res.body.error, /at most 5 per a minute/);
    assert.match(res.body.error, /Try again in 60 seconds/);
    assert.equal(await Job.countDocuments({ userId: alice.userId }), 5);
  });

  test('counts each user separately', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 5; i++) await createJob(alice).expect(201);
    await createJob(alice).expect(429);
    await createJob(bob).expect(201);
  });

  test('applies the daily limit, with its own Retry-After', async () => {
    process.env.RATE_LIMIT_JOBS_PER_MINUTE = '100';
    process.env.RATE_LIMIT_JOBS_PER_DAY = '2';
    setRedisForTests(new FakeRedis());
    await createJob(alice).expect(201);
    await createJob(alice).expect(201);

    const res = await createJob(alice);
    assert.equal(res.status, 429);
    assert.equal(res.headers['retry-after'], '86400');
    assert.match(res.body.error, /at most 2 per a day/);
  });

  test('limits come from the environment', async () => {
    process.env.RATE_LIMIT_JOBS_PER_MINUTE = '1';
    setRedisForTests(new FakeRedis());
    await createJob(alice).expect(201);
    await createJob(alice).expect(429);
  });

  test('a limited request is not queued in Redis', async () => {
    process.env.RATE_LIMIT_JOBS_PER_MINUTE = '1';
    const redis = new FakeRedis();
    setRedisForTests(redis);
    await createJob(alice).expect(201);
    await createJob(alice).expect(429);
    assert.equal(redis.lists.get('jobs:plan').length, 1);
  });

  test('does not limit without Redis', async () => {
    for (let i = 0; i < 8; i++) await createJob(alice).expect(201);
  });

  test('does not limit, and still creates the job, when Redis fails', async () => {
    setRedisForTests(new FakeRedis({ down: true }));
    for (let i = 0; i < 7; i++) await createJob(alice).expect(201);
    assert.equal(await Job.countDocuments({ userId: alice.userId }), 7);
  });
});

describe('job list in Redis', () => {
  test('pushes the job id to jobs:<type> after saving it', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);

    const plan = await createJob(alice, { type: 'plan' }).expect(201);
    const review = await createJob(alice, { type: 'review' }).expect(201);

    assert.deepEqual(redis.lists.get('jobs:plan'), [plan.body.job.id]);
    assert.deepEqual(redis.lists.get('jobs:review'), [review.body.job.id]);
    assert.ok(await Job.findById(plan.body.job.id));
  });

  test('a Redis failure does not fail the request; MongoDB keeps the job', async () => {
    setRedisForTests(new FakeRedis({ down: true }));
    const res = await createJob(alice).expect(201);
    assert.equal(res.body.job.status, 'queued');
    assert.ok(await Job.findById(res.body.job.id));
  });
});

describe('GET /health redis status', () => {
  test('disabled when Redis is not configured', async () => {
    setRedisForTests(null);
    const res = await request(app).get('/health');
    assert.equal(res.body.redis, 'disabled');
    assert.equal(res.status, 200);
  });

  test('up when Redis answers', async () => {
    setRedisForTests(new FakeRedis());
    assert.equal((await request(app).get('/health')).body.redis, 'up');
  });

  test('down when Redis is unreachable, and /health still answers 200', async () => {
    setRedisForTests(new FakeRedis({ down: true }));
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.redis, 'down');
  });
});
