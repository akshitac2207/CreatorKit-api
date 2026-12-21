import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../src/app.js';
import { AnalyticsLog, Post } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

async function registerUser(email) {
  const res = await request(app).post('/auth/register').send({ email, password: 'correct-horse', consent: true }).expect(201);
  return { auth: `Bearer ${res.body.token}`, userId: res.body.user.id };
}

const makePost = (userId, idea) =>
  Post.create({ userId, idea, hook: `Hook for ${idea}`, status: 'published' });

let alice;
let post;
let other;

const as = (user) => ({
  log: (body) => request(app).post('/analytics').set('Authorization', user.auth).send(body),
  list: (query = {}) => request(app).get('/analytics').query(query).set('Authorization', user.auth),
  fix: (id, body) => request(app).put(`/analytics/${id}`).set('Authorization', user.auth).send(body),
});

const results = (overrides = {}) => ({ postId: post.id, views: 1200, likes: 85, comments: 9, ...overrides });
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  alice = await registerUser('alice@example.com');
  post = await makePost(alice.userId, 'Warm-up myths');
  other = await makePost(alice.userId, 'Five-minute routine');
});

describe('auth', () => {
  test('every analytics route requires a token', async () => {
    await request(app).post('/analytics').send(results()).expect(401);
    await request(app).get('/analytics').expect(401);
    await request(app).put(`/analytics/${new Types.ObjectId()}`).send({ views: 1 }).expect(401);
  });
});

describe('POST /analytics', () => {
  test('logs results for a post and returns them with the post summary', async () => {
    const before = Date.now();
    const res = await as(alice).log(results({ notes: '  Shared by a big account ' })).expect(201);
    const { log } = res.body;

    assert.equal(log.postId, post.id);
    assert.deepEqual([log.views, log.likes, log.comments], [1200, 85, 9]);
    assert.equal(log.notes, 'Shared by a big account');
    assert.ok(new Date(log.loggedAt).getTime() >= before - 1000);
    assert.deepEqual(log.post, { id: post.id, idea: 'Warm-up myths', hook: 'Hook for Warm-up myths', status: 'published' });
    assert.equal(await AnalyticsLog.countDocuments({ userId: alice.userId }), 1);
  });

  test('accepts zeros, large numbers, empty notes and a past loggedAt', async () => {
    const loggedAt = minutesAgo(60 * 24);
    const res = await as(alice)
      .log(results({ views: 0, likes: 0, comments: 0, notes: '   ', loggedAt }))
      .expect(201);
    assert.equal(res.body.log.notes, null);
    assert.equal(res.body.log.loggedAt, loggedAt);

    await as(alice).log(results({ views: 2_000_000_000 })).expect(201);
    await as(alice).log(results({ notes: 'x'.repeat(500) })).expect(201);
  });

  for (const [name, body] of [
    ['missing views', { views: undefined }],
    ['views as a string', { views: '1200' }],
    ['negative likes', { likes: -1 }],
    ['fractional comments', { comments: 2.5 }],
    ['null comments', { comments: null }],
    ['an unsafe integer', { views: 2 ** 53 }],
    ['notes as a number', { notes: 42 }],
    ['notes over 500 characters', { notes: 'x'.repeat(501) }],
    ['a missing postId', { postId: undefined }],
    ['a malformed postId', { postId: 'nope' }],
    ['an invalid loggedAt', { loggedAt: 'yesterday-ish' }],
    ['a loggedAt in the future', { loggedAt: new Date(Date.now() + 60 * 60_000).toISOString() }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await as(alice).log(results(body));
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
      assert.equal(await AnalyticsLog.countDocuments(), 0);
    });
  }

  test("returns 404 for another user's post or a missing one", async () => {
    const bob = await registerUser('bob@example.com');
    await as(bob).log(results()).expect(404);
    await as(alice).log(results({ postId: new Types.ObjectId().toString() })).expect(404);
    assert.equal(await AnalyticsLog.countDocuments(), 0);
  });
});

describe('GET /analytics', () => {
  async function seed() {
    await as(alice).log(results({ views: 100, loggedAt: minutesAgo(300) })).expect(201);
    await as(alice).log(results({ views: 900, loggedAt: minutesAgo(10) })).expect(201);
    await as(alice).log(results({ postId: other.id, views: 50, loggedAt: minutesAgo(60) })).expect(201);
  }

  test('lists the user’s logs newest first, with post summaries', async () => {
    await seed();
    const { logs } = (await as(alice).list().expect(200)).body;

    assert.deepEqual(logs.map((l) => l.views), [900, 50, 100]);
    assert.equal(logs[1].post.idea, 'Five-minute routine');
  });

  test('filters by postId', async () => {
    await seed();
    const { logs } = (await as(alice).list({ postId: post.id }).expect(200)).body;
    assert.deepEqual(logs.map((l) => l.views), [900, 100]);
    await as(alice).list({ postId: 'nope' }).expect(400);
  });

  test('latest=true returns the newest log for each post', async () => {
    await seed();
    const { logs } = (await as(alice).list({ latest: 'true' }).expect(200)).body;

    assert.deepEqual(
      logs.map((l) => [l.post.idea, l.views]),
      [
        ['Warm-up myths', 900],
        ['Five-minute routine', 50],
      ],
    );
  });

  test("users only see their own logs", async () => {
    await seed();
    const bob = await registerUser('bob@example.com');
    const bobPost = await makePost(bob.userId, 'Bob post');
    await as(bob).log(results({ postId: bobPost.id })).expect(201);

    assert.equal((await as(bob).list().expect(200)).body.logs.length, 1);
    assert.equal((await as(bob).list({ postId: post.id }).expect(200)).body.logs.length, 0);
    assert.equal((await as(alice).list({ latest: 'true' }).expect(200)).body.logs.length, 2);
  });
});

describe('PUT /analytics/:id', () => {
  test('corrects counts and keeps the other fields', async () => {
    const { log } = (await as(alice).log(results({ notes: 'First count' })).expect(201)).body;
    const res = await as(alice).fix(log.id, { views: 1500, comments: 12 }).expect(200);

    assert.deepEqual([res.body.log.views, res.body.log.likes, res.body.log.comments], [1500, 85, 12]);
    assert.equal(res.body.log.notes, 'First count');
    assert.equal(res.body.log.post.idea, 'Warm-up myths');
  });

  test('clears notes with null or an empty string, and moves loggedAt', async () => {
    const { log } = (await as(alice).log(results({ notes: 'Typo' })).expect(201)).body;
    assert.equal((await as(alice).fix(log.id, { notes: null }).expect(200)).body.log.notes, null);
    await as(alice).fix(log.id, { notes: 'Again' }).expect(200);
    assert.equal((await as(alice).fix(log.id, { notes: '' }).expect(200)).body.log.notes, null);

    const loggedAt = minutesAgo(120);
    assert.equal((await as(alice).fix(log.id, { loggedAt }).expect(200)).body.log.loggedAt, loggedAt);
  });

  for (const [name, body] of [
    ['an empty body', {}],
    ['only unknown fields', { postId: new Types.ObjectId().toString() }],
    ['negative views', { views: -5 }],
    ['fractional likes', { likes: 0.5 }],
    ['notes over 500 characters', { notes: 'x'.repeat(501) }],
    ['a future loggedAt', { loggedAt: new Date(Date.now() + 60 * 60_000).toISOString() }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const { log } = (await as(alice).log(results()).expect(201)).body;
      await as(alice).fix(log.id, body).expect(400);
      assert.equal((await AnalyticsLog.findById(log.id)).views, 1200);
    });
  }

  test("returns 404 for another user's log or a bad id", async () => {
    const { log } = (await as(alice).log(results()).expect(201)).body;
    const bob = await registerUser('bob@example.com');
    await as(bob).fix(log.id, { views: 1 }).expect(404);
    await as(alice).fix('nope', { views: 1 }).expect(404);
    await as(alice).fix(new Types.ObjectId().toString(), { views: 1 }).expect(404);
    assert.equal((await AnalyticsLog.findById(log.id)).views, 1200);
  });
});
