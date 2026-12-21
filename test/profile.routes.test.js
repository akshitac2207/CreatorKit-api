import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { User } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

const creds = { email: 'creator@example.com', password: 'correct-horse', consent: true };
let token;
let userId;

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  const res = await request(app).post('/auth/register').send(creds).expect(201);
  token = res.body.token;
  userId = res.body.user.id;
});

const put = (body, auth = `Bearer ${token}`) =>
  request(app).put('/profile').set('Authorization', auth).send(body);

describe('PUT /profile', () => {
  test('requires a valid token', async () => {
    await request(app).put('/profile').send({ niche: 'fitness' }).expect(401);
    await put({ niche: 'fitness' }, 'Bearer nope').expect(401);
  });

  test('saves niche, goal and normalised platforms', async () => {
    const res = await put({
      niche: '  Home fitness ',
      goal: 'Grow to 10k followers',
      platforms: [' TikTok ', 'tiktok', 'YouTube', ''],
    });

    assert.equal(res.status, 200);
    assert.deepEqual(
      { niche: res.body.user.niche, goal: res.body.user.goal, platforms: res.body.user.platforms },
      { niche: 'Home fitness', goal: 'Grow to 10k followers', platforms: ['tiktok', 'youtube'] },
    );
    assert.equal(res.body.user.passwordHash, undefined);

    const stored = await User.findById(userId).lean();
    assert.equal(stored.niche, 'Home fitness');
    assert.deepEqual(stored.platforms, ['tiktok', 'youtube']);
  });

  test('a partial update leaves other fields unchanged', async () => {
    await put({ niche: 'cooking', platforms: ['instagram'] }).expect(200);
    const res = await put({ goal: 'Post daily' }).expect(200);

    assert.equal(res.body.user.niche, 'cooking');
    assert.equal(res.body.user.goal, 'Post daily');
    assert.deepEqual(res.body.user.platforms, ['instagram']);
  });

  test('an empty string clears a text field', async () => {
    await put({ niche: 'cooking' }).expect(200);
    const res = await put({ niche: '' }).expect(200);
    assert.equal(res.body.user.niche, undefined);
  });

  test('ignores email and passwordHash in the body', async () => {
    const res = await put({ niche: 'travel', email: 'hacker@example.com', passwordHash: 'x' }).expect(200);
    assert.equal(res.body.user.email, creds.email);

    await request(app).post('/auth/login').send(creds).expect(200);
  });

  for (const [name, body] of [
    ['empty body', {}],
    ['only unknown fields', { email: 'x@example.com' }],
    ['non-string niche', { niche: 42 }],
    ['non-array platforms', { platforms: 'tiktok' }],
    ['non-string platform item', { platforms: ['tiktok', 1] }],
    ['too many platforms', { platforms: Array.from({ length: 11 }, (_, i) => `p${i}`) }],
    ['too-long niche', { niche: 'x'.repeat(101) }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await put(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }

  test('returns 401 when the user no longer exists', async () => {
    await User.findByIdAndDelete(userId);
    await put({ niche: 'fitness' }).expect(401);
  });
});
