import { describe, test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import { LocalStorage } from '../src/storage/local.js';
import { setStorageForTests } from '../src/storage/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { Types } from 'mongoose';
import { User, Video } from '../src/models/index.js';
import { S3Storage } from '../src/storage/s3.js';
import { FakeS3Client } from './helpers/fakeS3.js';
import { FakeRedis } from './helpers/fakeRedis.js';
import { countUserRecords, registerUser, seedUserData } from './helpers/seed.js';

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
  setRedisForTests(null);
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
});

describe('GET /me/export', () => {
  test('requires a token', async () => {
    await request(app).get('/me/export').expect(401);
  });

  test("returns the caller's own data and no password hash", async () => {
    const seeded = await seedUserData(alice.userId, 'alice');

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

    const text = JSON.stringify(body);
    assert.equal(text.includes('passwordHash'), false);
    assert.equal(text.includes('$2'), false); // no bcrypt hash anywhere
  });

  test("never includes another user's data", async () => {
    await seedUserData(alice.userId, 'alice');
    await seedUserData(bob.userId, 'bob');

    const res = await request(app).get('/me/export').set('Authorization', alice.auth).expect(200);
    const text = JSON.stringify(res.body);
    assert.equal(text.includes('bob'), false);
    assert.equal(res.body.jobs.length, 1);
  });

  test('makes no storage call, so it works without S3 access', async () => {
    await seedUserData(alice.userId, 'alice');
    const forbidden = new Proxy({}, {
      get(_, prop) {
        throw new Error(`export touched storage: ${String(prop)}`);
      },
    });
    setStorageForTests(forbidden);
    try {
      const res = await request(app).get('/me/export').set('Authorization', alice.auth).expect(200);
      assert.equal(res.body.jobs.length, 1);
      assert.equal('uploads' in res.body, false);
    } finally {
      setStorageForTests(storage);
    }
  });

  test('works for a user with no data yet', async () => {
    const res = await request(app).get('/me/export').set('Authorization', bob.auth).expect(200);
    assert.equal(res.body.brandVoice, null);
    assert.deepEqual(res.body.jobs, []);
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

const del = (user, body) => request(app).delete('/me').set('Authorization', user.auth).send(body);
const uploadKey = (user, n) => `uploads/${user.userId}/${String(n).repeat(8)}-1111-1111-1111-111111111111.txt`;

describe('DELETE /me', () => {
  test('requires a token', async () => {
    await request(app).delete('/me').send({ password: alice.password }).expect(401);
    assert.ok(await User.exists({ _id: alice.userId }));
  });

  test('needs the password in the body', async () => {
    for (const body of [undefined, {}, { password: '' }, { password: 123 }]) {
      assert.equal((await del(alice, body)).status, 400);
    }
    assert.ok(await User.exists({ _id: alice.userId }));
  });

  test('a wrong password deletes nothing', async () => {
    await seedUserData(alice.userId, 'alice');
    await storage.write(uploadKey(alice, 1), 'x');

    const res = await del(alice, { password: 'wrong-password' });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Incorrect password/);
    assert.ok(await User.exists({ _id: alice.userId }));
    assert.equal((await countUserRecords(alice.userId)).jobs, 1);
    assert.equal((await storage.list(`uploads/${alice.userId}/`)).length, 1);
  });

  test('deletes the user and every record, and returns 204 with no body', async () => {
    await seedUserData(alice.userId, 'alice');
    const res = await del(alice, { password: alice.password });

    assert.equal(res.status, 204);
    assert.equal(res.text, '');
    assert.equal(await User.exists({ _id: alice.userId }), null);
    assert.deepEqual(await countUserRecords(alice.userId), { voice: 0, jobs: 0, posts: 0, entries: 0, logs: 0 });
  });

  test('deletes their uploaded files', async () => {
    await storage.write(uploadKey(alice, 1), 'a');
    await storage.write(uploadKey(alice, 2), 'b');
    await storage.write(uploadKey(bob, 3), 'bob');

    await del(alice, { password: alice.password }).expect(204);

    assert.deepEqual(await storage.list(`uploads/${alice.userId}/`), []);
    assert.deepEqual(await storage.list(`uploads/${bob.userId}/`), [uploadKey(bob, 3)]);
  });

  test("deletes their Redis counters and queued job ids, not other users'", async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    const a = await seedUserData(alice.userId, 'alice');
    const b = await seedUserData(bob.userId, 'bob');
    await redis.lpush('jobs:plan', String(a.job._id));
    await redis.lpush('jobs:plan', String(b.job._id));
    for (const user of [alice, bob]) {
      await redis.incr(`ratelimit:jobs:minute:${user.userId}`);
      await redis.incr(`ratelimit:jobs:day:${user.userId}`);
    }

    await del(alice, { password: alice.password }).expect(204);

    assert.equal(redis.counters.has(`ratelimit:jobs:minute:${alice.userId}`), false);
    assert.equal(redis.counters.has(`ratelimit:jobs:day:${alice.userId}`), false);
    assert.equal(redis.counters.has(`ratelimit:jobs:minute:${bob.userId}`), true);
    assert.deepEqual(redis.lists.get('jobs:plan'), [String(b.job._id)]);
  });

  test("leaves other users' data alone", async () => {
    await seedUserData(alice.userId, 'alice');
    await seedUserData(bob.userId, 'bob');
    await del(alice, { password: alice.password }).expect(204);
    assert.ok(await User.exists({ _id: bob.userId }));
    assert.deepEqual(await countUserRecords(bob.userId), { voice: 1, jobs: 1, posts: 1, entries: 1, logs: 1 });
  });

  test('still deletes everything when Redis is down', async () => {
    setRedisForTests(new FakeRedis({ down: true }));
    await seedUserData(alice.userId, 'alice');
    await del(alice, { password: alice.password }).expect(204);
    assert.equal(await User.exists({ _id: alice.userId }), null);
  });

  test('the old token and the old login stop working', async () => {
    await del(alice, { password: alice.password }).expect(204);
    await request(app).get('/me/export').set('Authorization', alice.auth).expect(401);
    await request(app).post('/auth/login').send({ email: alice.email, password: alice.password }).expect(401);
  });

  test('never logs the password, on success or failure', async () => {
    const secret = 'correct-horse';
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((name) => mock.method(console, name, () => {}));
    try {
      await del(alice, { password: 'wrong-but-memorable' });
      await del(alice, { password: secret });
      await del(alice, { password: secret }); // token no longer valid
      const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.arguments)));
      assert.equal(logged.includes(secret), false);
      assert.equal(logged.includes('wrong-but-memorable'), false);
    } finally {
      mock.restoreAll();
    }
  });
});

async function addVideo(user, { thumb = true } = {}) {
  const _id = new Types.ObjectId();
  return Video.create({
    _id,
    userId: user.userId,
    key: `uploads/${user.userId}/videos/${_id}.mp4`,
    thumbKey: thumb ? `uploads/${user.userId}/videos/${_id}-thumb.jpg` : null,
    contentType: 'video/mp4',
    sizeBytes: 11,
    durationSeconds: 30,
    status: 'ready',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

describe('videos and DELETE /me', () => {
  test('local: deletes the user\'s video and thumbnail files and documents, not other users\'', async () => {
    const mine = await addVideo(alice);
    const pending = await addVideo(alice, { thumb: false });
    const theirs = await addVideo(bob);
    for (const v of [mine, pending, theirs]) {
      await storage.write(v.key, 'video');
      if (v.thumbKey) await storage.write(v.thumbKey, 'thumb');
    }

    await del(alice, { password: alice.password }).expect(204);

    assert.equal(await Video.countDocuments({ userId: alice.userId }), 0);
    for (const key of [mine.key, mine.thumbKey, pending.key]) assert.equal(await storage.stat(key), null, key);
    assert.equal(await Video.countDocuments({ userId: bob.userId }), 1);
    assert.deepEqual(await storage.stat(theirs.key), { size: 5 });
    assert.deepEqual(await storage.stat(theirs.thumbKey), { size: 5 });
  });

  test('S3: deletes the nested video and thumbnail objects, leaving other users\' objects', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'b', client }));
    const mine = await addVideo(alice);
    const theirs = await addVideo(bob);
    for (const v of [mine, theirs]) {
      client.objects.set(v.key, 10);
      client.objects.set(v.thumbKey, 10);
    }
    client.objects.set(`uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`, 10);

    await del(alice, { password: alice.password }).expect(204);

    assert.deepEqual([...client.objects.keys()].sort(), [theirs.key, theirs.thumbKey].sort());
    assert.ok(client.calls.includes('DeleteObjectsCommand'));
  });

  test('clears the video upload rate-limit counter too', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    for (const user of [alice, bob]) await redis.incr(`ratelimit:videos:hour:${user.userId}`);

    await del(alice, { password: alice.password }).expect(204);

    assert.equal(redis.counters.has(`ratelimit:videos:hour:${alice.userId}`), false);
    assert.equal(redis.counters.has(`ratelimit:videos:hour:${bob.userId}`), true);
  });

  test('a wrong password leaves the videos and files in place', async () => {
    const video = await addVideo(alice);
    await storage.write(video.key, 'video');
    await del(alice, { password: 'wrong-password' }).expect(403);
    assert.ok(await Video.findById(video._id));
    assert.deepEqual(await storage.stat(video.key), { size: 5 });
  });

  test('the export lists video metadata only, with no keys or URLs, and no storage call', async () => {
    await addVideo(alice);
    await addVideo(bob);
    setStorageForTests(new Proxy({}, { get(_, prop) { throw new Error(`export touched storage: ${String(prop)}`); } }));
    try {
      const res = await request(app).get('/me/export').set('Authorization', alice.auth).expect(200);
      assert.equal(res.body.videos.length, 1);
      assert.equal(res.body.videos[0].status, 'ready');
      assert.equal(res.body.videos[0].durationSeconds, 30);
      assert.equal(res.body.videos[0].key, undefined);
      assert.equal(JSON.stringify(res.body).includes(bob.userId), false);
    } finally {
      setStorageForTests(storage);
    }
  });
});

describe('voice clips and contentStyle in /me', () => {
  const clipKey = (user, n) => `uploads/${user.userId}/voice/${String(n).padStart(24, '0')}.webm`;
  const exportOf = (user) => request(app).get('/me/export').set('Authorization', user.auth).expect(200);

  async function sendClip(user, style = 'native') {
    const { audioBytes } = await import('./helpers/audio.js');
    const res = await request(app)
      .post('/voice/transcribe')
      .set('Authorization', user.auth)
      .field('style', style)
      .attach('audio', audioBytes('audio/webm'), { filename: 'a.webm', contentType: 'audio/webm' })
      .expect(201);
    return res.body.job;
  }

  test('the export includes contentStyle, and defaults it for a voice saved before it existed', async () => {
    await request(app).put('/profile/voice').set('Authorization', alice.auth).send({ contentStyle: 'tenglish' }).expect(200);
    assert.equal((await exportOf(alice)).body.brandVoice.contentStyle, 'tenglish');

    // bob's voice is stored without the field
    const { BrandVoice } = await import('../src/models/index.js');
    await BrandVoice.collection.insertOne({ userId: new Types.ObjectId(bob.userId), tone: 'old' });
    assert.equal((await exportOf(bob)).body.brandVoice.contentStyle, 'english');
  });

  test('the export lists the voice clips and the transcribe jobs, without storage keys or storage calls', async () => {
    const job = await sendClip(alice, 'roman');
    await sendClip(bob);

    const guard = new Proxy({}, { get: (_t, prop) => { throw new Error(`export touched storage: ${String(prop)}`); } });
    setStorageForTests(guard);
    let body;
    try {
      body = (await exportOf(alice)).body;
    } finally {
      setStorageForTests(storage);
    }

    assert.equal(body.voiceClips.length, 1);
    const [clip] = body.voiceClips;
    assert.equal(clip.jobId, job.id);
    assert.equal(clip.style, 'roman');
    assert.equal(clip.stored, true);
    assert.equal(clip.deletedAt, null);
    assert.ok(clip.uploadedAt);
    assert.equal(Object.keys(clip).includes('audioKey'), false);
    assert.equal(body.jobs.filter((j) => j.type === 'transcribe').length, 1);
  });

  test('the export says when a clip has already been deleted', async () => {
    const job = await sendClip(alice);
    const { cleanupVoiceAudio } = await import('../src/jobs/voiceCleanup.js');
    const { Job } = await import('../src/models/index.js');
    await Job.updateOne({ _id: job.id }, { $set: { status: 'done' } });
    await cleanupVoiceAudio();

    const [clip] = (await exportOf(alice)).body.voiceClips;
    assert.equal(clip.stored, false);
    assert.ok(clip.deletedAt);
  });

  test('the export has no voice clips for a user who sent none', async () => {
    assert.deepEqual((await exportOf(alice)).body.voiceClips, []);
  });

  test("DELETE /me removes the user's voice files, and the voice limit counter and queue entries, leaving other users'", async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    const mine = await sendClip(alice);
    const theirs = await sendClip(bob);
    await storage.write(clipKey(alice, 1), 'extra'); // a clip with no job, e.g. left by a crash
    assert.equal((await storage.list(`uploads/${alice.userId}/voice`)).length, 2);
    assert.deepEqual(redis.lists.get('jobs:transcribe').sort(), [mine.id, theirs.id].sort());
    assert.equal(redis.counters.get(`ratelimit:voice:hour:${alice.userId}`), 1);

    await request(app).delete('/me').set('Authorization', alice.auth).send({ password: alice.password }).expect(204);

    assert.deepEqual(await storage.listAll(`uploads/${alice.userId}`), []);
    assert.equal(await storage.stat(mine.input.audioKey), null);
    assert.deepEqual(await storage.stat(theirs.input.audioKey), { size: 1024 });
    assert.equal(redis.counters.has(`ratelimit:voice:hour:${alice.userId}`), false);
    assert.equal(redis.counters.has(`ratelimit:voice:hour:${bob.userId}`), true);
    assert.deepEqual(redis.lists.get('jobs:transcribe'), [theirs.id]);
  });

  test('S3: DELETE /me deletes the voice objects', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'b', client }));
    try {
      const mine = await sendClip(alice);
      const theirs = await sendClip(bob);
      assert.ok(client.objects.has(mine.input.audioKey));

      await request(app).delete('/me').set('Authorization', alice.auth).send({ password: alice.password }).expect(204);

      assert.equal(client.objects.has(mine.input.audioKey), false);
      assert.equal(client.objects.has(theirs.input.audioKey), true);
    } finally {
      setStorageForTests(storage);
    }
  });
});
