import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import { Job } from '../src/models/index.js';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import { setStorageForTests } from '../src/storage/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeRedis } from './helpers/fakeRedis.js';
import { FakeS3Client } from './helpers/fakeS3.js';
import { registerUser } from './helpers/seed.js';
import { audioBytes } from './helpers/audio.js';

process.env.JWT_SECRET = 'test-secret';

const TMP_ROOT = path.resolve('node_modules/.cache');
const MB = 1024 * 1024;
const KEY = /^uploads\/([0-9a-f]{24})\/voice\/[0-9a-f]{24}\.(webm|mp4|ogg|wav)$/;

let dir;
let local;
let alice;
let bob;

const send = ({ type = 'audio/webm', data = audioBytes(type), style = 'roman', filename = 'clip', user = alice, field = 'audio' } = {}) => {
  const req = request(app).post('/voice/transcribe').set('Authorization', user.auth);
  if (style !== null) req.field('style', style);
  if (data !== null) req.attach(field, data, { filename, contentType: type });
  return req;
};

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'voice-test-'));
  local = new LocalStorage({ dir });
});
after(async () => {
  setStorageForTests(null);
  await rm(dir, { recursive: true, force: true });
  await stopTestDB();
});
beforeEach(async () => {
  await clearTestDB();
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  setStorageForTests(local);
  setRedisForTests(null);
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
});

describe('POST /voice/transcribe', () => {
  test('requires a token', async () => {
    await request(app).post('/voice/transcribe').expect(401);
  });

  test('stores the clip and creates a transcribe job with {audioKey, style}', async () => {
    const data = audioBytes('audio/webm', 2000);
    const res = await send({ data, style: 'native' }).expect(201);

    const { job } = res.body;
    assert.equal(job.type, 'transcribe');
    assert.equal(job.status, 'queued');
    assert.deepEqual(Object.keys(job.input).sort(), ['audioKey', 'style']);
    assert.equal(job.input.style, 'native');
    assert.match(job.input.audioKey, KEY);
    assert.equal(job.input.audioKey.split('/')[1], alice.userId);
    assert.equal(res.headers.location, `/jobs/${job.id}`);

    assert.deepEqual(await local.stat(job.input.audioKey), { size: 2000 });
    assert.deepEqual(await readFile(local.pathFor(job.input.audioKey)), data);
    const stored = await Job.findById(job.id);
    assert.equal(String(stored.userId), alice.userId);
    assert.equal(stored.audioDeletedAt, null);

    // the owner can read it back like any job
    const got = await request(app).get(`/jobs/${job.id}`).set('Authorization', alice.auth).expect(200);
    assert.equal(got.body.job.input.audioKey, job.input.audioKey);
  });

  test('accepts the four audio types, with the extension chosen by the server', async () => {
    const ext = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/wav': 'wav' };
    for (const [type, extension] of Object.entries(ext)) {
      const res = await send({ type, filename: '../../evil.exe' }).expect(201);
      assert.ok(res.body.job.input.audioKey.endsWith(`.${extension}`), type);
      assert.match(res.body.job.input.audioKey, KEY);
    }
  });

  test('accepts a content type with parameters, such as codecs', async () => {
    await send({ type: 'audio/webm;codecs=opus', data: audioBytes('audio/webm') }).expect(201);
  });

  test('accepts every style and rejects others', async () => {
    for (const style of ['roman', 'native', 'english']) await send({ style }).expect(201);
    for (const style of ['Roman', 'hinglish', '', ' roman', 'native,english']) {
      const res = await send({ style }).expect(400);
      assert.match(res.body.error, /style must be one of: roman, native, english/);
    }
    const missing = await send({ style: null }).expect(400);
    assert.match(missing.body.error, /style must be one of/);
  });

  test('rejects other content types, a missing file and a wrong field name', async () => {
    for (const type of ['audio/mpeg', 'audio/x-wav', 'video/mp4', 'application/octet-stream', 'text/plain']) {
      const res = await send({ type, data: Buffer.from('hello') }).expect(400);
      assert.match(res.body.error, /Audio must be one of: audio\/webm, audio\/mp4, audio\/ogg, audio\/wav/, type);
    }
    await send({ data: null }).expect(400);
    await send({ field: 'file' }).expect(400);
    assert.equal(await Job.countDocuments(), 0);
  });

  test('rejects a file whose bytes do not match its type, and empty files', async () => {
    const res = await send({ type: 'audio/wav', data: audioBytes('audio/webm') }).expect(400);
    assert.match(res.body.error, /not valid audio\/wav/);
    await send({ type: 'audio/ogg', data: Buffer.from('<html>not audio</html>') }).expect(400);
    await send({ type: 'audio/webm', data: Buffer.alloc(0) }).expect(400);
    assert.equal(await Job.countDocuments(), 0);
    assert.deepEqual(await local.listAll('uploads/'), []);
  });

  test('rejects a body that is not multipart', async () => {
    await request(app).post('/voice/transcribe').set('Authorization', alice.auth).send({ style: 'roman' }).expect(400);
    await request(app)
      .post('/voice/transcribe')
      .set('Authorization', alice.auth)
      .set('Content-Type', 'audio/webm')
      .send(audioBytes('audio/webm'))
      .expect(400);
  });

  test('allows exactly 5 MB and rejects anything larger with 413, storing nothing', async () => {
    await send({ data: audioBytes('audio/webm', 5 * MB) }).expect(201);
    const before = await Job.countDocuments();

    const over = await send({ data: audioBytes('audio/webm', 5 * MB + 1) }).expect(413);
    assert.match(over.body.error, /at most 5 MB/);
    const big = await send({ data: audioBytes('audio/webm', 7 * MB) }).expect(413);
    assert.match(big.body.error, /at most 5 MB/);

    assert.equal(await Job.countDocuments(), before);
    assert.equal((await local.listAll('uploads/')).length, 1);
  });

  test('a second file field is refused', async () => {
    const res = await request(app)
      .post('/voice/transcribe')
      .set('Authorization', alice.auth)
      .field('style', 'roman')
      .attach('audio', audioBytes('audio/webm'), { filename: 'a', contentType: 'audio/webm' })
      .attach('audio', audioBytes('audio/webm'), { filename: 'b', contentType: 'audio/webm' })
      .expect(400);
    assert.match(res.body.error, /one audio file/);
    assert.equal(await Job.countDocuments(), 0);
  });

  test('works with S3: the clip is written to the bucket with its content type', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'bucket', client }));
    const res = await send({ type: 'audio/ogg', data: audioBytes('audio/ogg', 500) }).expect(201);
    const key = res.body.job.input.audioKey;
    assert.equal(client.objects.get(key), 500);
    assert.equal(client.contentTypes.get(key), 'audio/ogg');
  });

  test('another user cannot see the job', async () => {
    const res = await send().expect(201);
    await request(app).get(`/jobs/${res.body.job.id}`).set('Authorization', bob.auth).expect(404);
  });

  test('removes the stored clip if the job cannot be created', async (t) => {
    t.mock.method(Job, 'create', async () => {
      throw new Error('db down');
    });
    const originalError = console.error;
    console.error = () => {};
    try {
      await send().expect(500);
    } finally {
      console.error = originalError;
    }
    assert.deepEqual(await local.listAll('uploads/'), []);
  });
});

describe('POST /voice/transcribe: Redis', () => {
  test('pushes the job id onto jobs:transcribe', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    const res = await send().expect(201);
    assert.deepEqual(redis.lists.get('jobs:transcribe'), [res.body.job.id]);
    assert.equal(redis.lists.has('jobs:plan'), false);
  });

  test('is skipped without Redis, and when Redis is down', async () => {
    await send().expect(201);
    setRedisForTests(new FakeRedis({ down: true }));
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      await send().expect(201);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(await Job.countDocuments({ type: 'transcribe' }), 2);
  });

  test('limits each user to 20 an hour, and counts per user', async () => {
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 20; i += 1) await send().expect(201);
    const blocked = await send().expect(429);
    assert.match(blocked.body.error, /at most 20 an hour/);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
    assert.equal(await Job.countDocuments({ userId: alice.userId }), 20);
    assert.equal((await local.listAll('uploads/')).length, 20);

    await send({ user: bob }).expect(201);
  });

  test('the limit applies before the upload is read, and invalid requests count too', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    await send({ style: 'bogus' }).expect(400);
    assert.equal(redis.counters.get(`ratelimit:voice:hour:${alice.userId}`), 1);
  });

  test('does not use the job limits', async () => {
    const redis = new FakeRedis();
    setRedisForTests(redis);
    await send().expect(201);
    assert.deepEqual([...redis.counters.keys()], [`ratelimit:voice:hour:${alice.userId}`]);
  });
});
