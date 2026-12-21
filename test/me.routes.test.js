import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import { LocalStorage } from '../src/storage/local.js';
import { setStorageForTests } from '../src/storage/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { User } from '../src/models/index.js';
import { registerUser, seedUserData } from './helpers/seed.js';

process.env.JWT_SECRET = 'test-secret';
setRedisForTests(null);

const TMP_ROOT = path.resolve('node_modules/.cache');
let dir;
let storage;
let alice;
let bob;

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'me-test-'));
  storage = new LocalStorage({ dir });
  setStorageForTests(storage);
});
after(async () => {
  setStorageForTests(null);
  await rm(dir, { recursive: true, force: true });
  await stopTestDB();
});
beforeEach(async () => {
  await clearTestDB();
  await rm(dir, { recursive: true, force: true });
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
});

describe('GET /me/export', () => {
  test('requires a token', async () => {
    await request(app).get('/me/export').expect(401);
  });

  test("returns the caller's own data and no password hash", async () => {
    const seeded = await seedUserData(alice.userId, 'alice');
    await storage.write(`uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`, 'hello');

    const res = await request(app).get('/me/export').set('Authorization', alice.auth).expect(200);
    const body = res.body;

    assert.equal(body.user.id, alice.userId);
    assert.equal(body.user.email, 'alice@example.com');
    assert.equal(body.user.consentVersion, '1');
    assert.ok(body.user.consentAt);
    assert.equal(body.brandVoice.tone, 'warm alice');
    assert.deepEqual(body.jobs.map((j) => j._id), [String(seeded.job._id)]);
    assert.deepEqual(body.posts.map((p) => p._id), [String(seeded.post._id)]);
    assert.equal(body.calendarEntries.length, 1);
    assert.equal(body.analyticsLogs[0].notes, 'notes alice');
    assert.deepEqual(body.uploads, [`uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`]);

    const text = JSON.stringify(body);
    assert.equal(text.includes('passwordHash'), false);
    assert.equal(text.includes('$2'), false); // no bcrypt hash anywhere
  });

  test("never includes another user's data", async () => {
    await seedUserData(alice.userId, 'alice');
    await seedUserData(bob.userId, 'bob');
    await storage.write(`uploads/${bob.userId}/22222222-2222-2222-2222-222222222222.txt`, 'bob');

    const res = await request(app).get('/me/export').set('Authorization', alice.auth).expect(200);
    const text = JSON.stringify(res.body);
    assert.equal(text.includes('bob'), false);
    assert.equal(res.body.uploads.length, 0);
    assert.equal(res.body.jobs.length, 1);
  });

  test('works for a user with no data yet', async () => {
    const res = await request(app).get('/me/export').set('Authorization', bob.auth).expect(200);
    assert.equal(res.body.brandVoice, null);
    assert.deepEqual(res.body.jobs, []);
    assert.deepEqual(res.body.uploads, []);
  });
});

describe('a token for a deleted account', () => {
  test('is rejected with 401 on every authenticated route', async () => {
    await User.deleteOne({ _id: alice.userId });
    for (const [method, url] of [
      ['get', '/me/export'],
      ['get', '/profile/voice'],
      ['put', '/profile/voice'],
      ['put', '/profile'],
      ['post', '/jobs'],
      ['post', '/uploads'],
      ['get', '/calendar'],
      ['get', '/analytics'],
    ]) {
      const res = await request(app)[method](url).set('Authorization', alice.auth).send({});
      assert.equal(res.status, 401, `${method} ${url}`);
    }
  });
});
