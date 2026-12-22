import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import { Video } from '../src/models/index.js';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import { setStorageForTests } from '../src/storage/index.js';
import { setRedisForTests } from '../src/config/redis.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeRedis } from './helpers/fakeRedis.js';
import { FakeS3Client } from './helpers/fakeS3.js';
import { registerUser } from './helpers/seed.js';

process.env.JWT_SECRET = 'test-secret';

const TMP_ROOT = path.resolve('node_modules/.cache');
const MB = 1024 * 1024;
const valid = { contentType: 'video/mp4', sizeBytes: 5 * MB, durationSeconds: 42.5, thumbnailType: 'image/jpeg' };

let dir;
let local;
let alice;
let bob;

const uploadUrl = (body = valid, user = alice) =>
  request(app).post('/videos/upload-url').set('Authorization', user.auth).send(body);

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'videos-test-'));
  local = new LocalStorage({ dir });
});
after(async () => {
  setStorageForTests(null);
  await rm(dir, { recursive: true, force: true });
  await stopTestDB();
});
beforeEach(async () => {
  await clearTestDB();
  setStorageForTests(local);
  setRedisForTests(null);
  for (const key of ['MAX_VIDEO_MB', 'MAX_VIDEO_SECONDS', 'VIDEO_TTL_DAYS', 'MAX_VIDEOS_PER_USER']) delete process.env[key];
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
});

describe('POST /videos/upload-url: validation', () => {
  test('requires a token', async () => {
    await request(app).post('/videos/upload-url').send(valid).expect(401);
  });

  test('accepts video/mp4 and video/quicktime', async () => {
    const mp4 = await uploadUrl(valid).expect(201);
    const mov = await uploadUrl({ ...valid, contentType: 'video/quicktime' }).expect(201);
    assert.match((await Video.findById(mp4.body.video.id)).key, /\.mp4$/);
    assert.match((await Video.findById(mov.body.video.id)).key, /\.mov$/);
  });

  test('rejects any other content type with a clear message', async () => {
    for (const contentType of ['video/webm', 'image/jpeg', 'video/MP4', '', undefined, 5]) {
      const res = await uploadUrl({ ...valid, contentType });
      assert.equal(res.status, 400, String(contentType));
      assert.match(res.body.error, /contentType must be one of: video\/mp4, video\/quicktime/);
    }
  });

  test('rejects a size over MAX_VIDEO_MB (default 100) and accepts exactly the limit', async () => {
    const over = await uploadUrl({ ...valid, sizeBytes: 100 * MB + 1 });
    assert.equal(over.status, 400);
    assert.match(over.body.error, /at most 100 MB/);
    await uploadUrl({ ...valid, sizeBytes: 100 * MB }).expect(201);
  });

  test('MAX_VIDEO_MB comes from the environment', async () => {
    process.env.MAX_VIDEO_MB = '10';
    const res = await uploadUrl({ ...valid, sizeBytes: 11 * MB });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /at most 10 MB/);
  });

  test('rejects a missing, zero, negative or fractional size', async () => {
    for (const sizeBytes of [undefined, 0, -1, 1.5, '100']) {
      const res = await uploadUrl({ ...valid, sizeBytes });
      assert.equal(res.status, 400, String(sizeBytes));
      assert.match(res.body.error, /sizeBytes must be a positive whole number/);
    }
  });

  test('rejects a duration over MAX_VIDEO_SECONDS (default 90) and accepts exactly the limit', async () => {
    const over = await uploadUrl({ ...valid, durationSeconds: 90.5 });
    assert.equal(over.status, 400);
    assert.match(over.body.error, /at most 90 seconds/);
    await uploadUrl({ ...valid, durationSeconds: 90 }).expect(201);
  });

  test('MAX_VIDEO_SECONDS comes from the environment', async () => {
    process.env.MAX_VIDEO_SECONDS = '30';
    assert.equal((await uploadUrl({ ...valid, durationSeconds: 31 })).status, 400);
  });

  test('allows a null duration, but not a missing or invalid one', async () => {
    const res = await uploadUrl({ ...valid, durationSeconds: null }).expect(201);
    assert.equal(res.body.video.durationSeconds, null);
    for (const durationSeconds of [undefined, 0, -3, '30']) {
      const bad = await uploadUrl({ ...valid, durationSeconds });
      assert.equal(bad.status, 400, String(durationSeconds));
      assert.match(bad.body.error, /durationSeconds must be a positive number, or null/);
    }
  });

  test('thumbnailType must be image/jpeg', async () => {
    for (const thumbnailType of ['image/png', undefined, 'IMAGE/JPEG']) {
      const res = await uploadUrl({ ...valid, thumbnailType });
      assert.equal(res.status, 400);
      assert.match(res.body.error, /thumbnailType must be image\/jpeg/);
    }
  });

  test('a rejected request creates no video', async () => {
    await uploadUrl({ ...valid, contentType: 'video/webm' }).expect(400);
    assert.equal(await Video.countDocuments(), 0);
  });
});

describe('POST /videos/upload-url: the video record', () => {
  test('creates a pending video that expires after VIDEO_TTL_DAYS', async () => {
    const before = Date.now();
    const res = await uploadUrl().expect(201);
    const video = await Video.findById(res.body.video.id).lean();

    assert.equal(String(video.userId), alice.userId);
    assert.equal(video.status, 'pending');
    assert.equal(video.contentType, 'video/mp4');
    assert.equal(video.sizeBytes, 5 * MB);
    assert.equal(video.durationSeconds, 42.5);
    assert.equal(video.key, `uploads/${alice.userId}/videos/${res.body.video.id}.mp4`);
    assert.equal(video.thumbKey, `uploads/${alice.userId}/videos/${res.body.video.id}-thumb.jpg`);
    const days = (video.expiresAt.getTime() - before) / 86_400_000;
    assert.ok(days > 6.99 && days < 7.01, `expires in ${days} days`);
    assert.equal(res.headers.location, `/videos/${res.body.video.id}`);
    assert.equal(res.body.video.status, 'pending');
  });

  test('VIDEO_TTL_DAYS comes from the environment', async () => {
    process.env.VIDEO_TTL_DAYS = '2';
    const res = await uploadUrl().expect(201);
    const days = ((await Video.findById(res.body.video.id)).expiresAt.getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 1.99 && days < 2.01);
  });
});

describe('POST /videos/upload-url: the cap', () => {
  test('answers 409 once the user holds MAX_VIDEOS_PER_USER videos (default 5)', async () => {
    for (let i = 0; i < 5; i++) await uploadUrl().expect(201);
    const res = await uploadUrl();
    assert.equal(res.status, 409);
    assert.match(res.body.error, /already have 5 videos/);
    assert.equal(await Video.countDocuments({ userId: alice.userId }), 5);
  });

  test('MAX_VIDEOS_PER_USER comes from the environment', async () => {
    process.env.MAX_VIDEOS_PER_USER = '1';
    await uploadUrl().expect(201);
    await uploadUrl().expect(409);
  });

  test('the cap is per user', async () => {
    process.env.MAX_VIDEOS_PER_USER = '1';
    await uploadUrl(valid, alice).expect(201);
    await uploadUrl(valid, bob).expect(201);
  });

  test('expired videos do not count', async () => {
    process.env.MAX_VIDEOS_PER_USER = '1';
    const res = await uploadUrl().expect(201);
    await Video.updateOne({ _id: res.body.video.id }, { expiresAt: new Date(Date.now() - 1000) });
    await uploadUrl().expect(201);
  });

  test('parallel requests never leave a user over the cap', async () => {
    process.env.MAX_VIDEOS_PER_USER = '2';
    const results = await Promise.all(Array.from({ length: 8 }, () => uploadUrl()));
    assert.ok(results.every((r) => [201, 409].includes(r.status)));
    assert.ok((await Video.countDocuments({ userId: alice.userId })) <= 2);
  });
});

describe('POST /videos/upload-url: where to upload', () => {
  test('local fallback: same shape, pointing at the API with the same limits', async () => {
    const res = await uploadUrl().expect(201);
    const id = res.body.video.id;

    assert.deepEqual(res.body.upload, {
      target: 'api', method: 'PUT', url: `/videos/${id}/file`, fields: {}, headers: { 'Content-Type': 'video/mp4' }, maxBytes: 100 * MB,
    });
    assert.deepEqual(res.body.thumbnail, {
      target: 'api', method: 'PUT', url: `/videos/${id}/thumbnail`, fields: {}, headers: { 'Content-Type': 'image/jpeg' }, maxBytes: 500 * 1024,
    });
  });

  test('S3: presigned POST fields for the video key, limit, exact type and 5 minutes', async () => {
    setStorageForTests(new S3Storage({ bucket: 'my-bucket', client: new FakeS3Client() }));
    const res = await uploadUrl({ ...valid, contentType: 'video/quicktime' }).expect(201);
    const id = res.body.video.id;
    const { upload } = res.body;

    assert.equal(upload.method, 'POST');
    assert.equal(upload.target, 'direct');
    assert.equal(upload.fields.key, `uploads/${alice.userId}/videos/${id}.mov`);
    assert.equal(upload.fields['Content-Type'], 'video/quicktime');
    const policy = JSON.parse(Buffer.from(upload.fields.Policy, 'base64').toString());
    const conditions = JSON.stringify(policy.conditions);
    assert.ok(conditions.includes(`["content-length-range",1,${100 * MB}]`));
    assert.ok(conditions.includes('["eq","$Content-Type","video/quicktime"]'));
    const seconds = (Date.parse(policy.expiration) - Date.now()) / 1000;
    assert.ok(seconds > 280 && seconds <= 301);
  });

  test('S3: a second presigned POST for the thumbnail, image/jpeg up to 500 KB', async () => {
    setStorageForTests(new S3Storage({ bucket: 'my-bucket', client: new FakeS3Client() }));
    const res = await uploadUrl().expect(201);
    const { thumbnail } = res.body;

    assert.equal(thumbnail.method, 'POST');
    assert.equal(thumbnail.fields.key, `uploads/${alice.userId}/videos/${res.body.video.id}-thumb.jpg`);
    assert.equal(thumbnail.fields['Content-Type'], 'image/jpeg');
    const conditions = JSON.stringify(JSON.parse(Buffer.from(thumbnail.fields.Policy, 'base64').toString()).conditions);
    assert.ok(conditions.includes(`["content-length-range",1,${500 * 1024}]`));
    assert.ok(conditions.includes('["eq","$Content-Type","image/jpeg"]'));
  });

  test('S3: honours MAX_VIDEO_MB in the policy', async () => {
    process.env.MAX_VIDEO_MB = '20';
    setStorageForTests(new S3Storage({ bucket: 'b', client: new FakeS3Client() }));
    const res = await uploadUrl().expect(201);
    const conditions = JSON.stringify(JSON.parse(Buffer.from(res.body.upload.fields.Policy, 'base64').toString()).conditions);
    assert.ok(conditions.includes(`["content-length-range",1,${20 * MB}]`));
  });
});

describe('POST /videos/upload-url: rate limit', () => {
  test('allows 10 an hour per user, then 429 with Retry-After', async () => {
    process.env.MAX_VIDEOS_PER_USER = '100';
    setRedisForTests(new FakeRedis());
    for (let i = 0; i < 10; i++) await uploadUrl().expect(201);

    const res = await uploadUrl();
    assert.equal(res.status, 429);
    assert.equal(res.headers['retry-after'], '3600');
    assert.match(res.body.error, /at most 10 an hour/);
    await uploadUrl(valid, bob).expect(201);
  });

  test('is skipped without Redis, and when Redis fails', async () => {
    process.env.MAX_VIDEOS_PER_USER = '100';
    for (let i = 0; i < 12; i++) await uploadUrl().expect(201);
    setRedisForTests(new FakeRedis({ down: true }));
    await uploadUrl().expect(201);
  });
});

const put = (url, type, body, user = alice) =>
  request(app).put(url).set('Authorization', user.auth).set('Content-Type', type).send(body);

describe('local fallback: PUT /videos/:id/file and /thumbnail', () => {
  let id;
  beforeEach(async () => {
    id = (await uploadUrl().expect(201)).body.video.id;
  });

  test('stores the video and the thumbnail under their keys', async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(2048, 1)).expect(204);
    await put(`/videos/${id}/thumbnail`, 'image/jpeg', Buffer.alloc(100, 2)).expect(204);
    const video = await Video.findById(id);
    assert.deepEqual(await local.stat(video.key), { size: 2048 });
    assert.deepEqual(await local.stat(video.thumbKey), { size: 100 });
  });

  test('requires a token', async () => {
    await request(app).put(`/videos/${id}/file`).set('Content-Type', 'video/mp4').send(Buffer.alloc(10)).expect(401);
  });

  test("another user cannot upload to someone else's video", async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10), bob).expect(404);
    assert.equal(await local.stat((await Video.findById(id)).key), null);
  });

  test('unknown and malformed ids are 404', async () => {
    await put('/videos/not-an-id/file', 'video/mp4', Buffer.alloc(10)).expect(404);
    await put('/videos/aaaaaaaaaaaaaaaaaaaaaaaa/file', 'video/mp4', Buffer.alloc(10)).expect(404);
  });

  test('the Content-Type must match the one reserved', async () => {
    const res = await put(`/videos/${id}/file`, 'video/quicktime', Buffer.alloc(10));
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Content-Type must be video\/mp4/);
    await put(`/videos/${id}/thumbnail`, 'image/png', Buffer.alloc(10)).expect(400);
    assert.equal(await local.stat((await Video.findById(id)).key), null);
  });

  test('a video over MAX_VIDEO_MB is refused with 413 and not stored', async () => {
    process.env.MAX_VIDEO_MB = '1';
    const res = await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(MB + 1));
    assert.equal(res.status, 413);
    assert.match(res.body.error, /at most 1 MB/);
    assert.equal(await local.stat((await Video.findById(id)).key), null);
  });

  test('a thumbnail over 500 KB is refused with 413 and not stored', async () => {
    const res = await put(`/videos/${id}/thumbnail`, 'image/jpeg', Buffer.alloc(500 * 1024 + 1));
    assert.equal(res.status, 413);
    assert.match(res.body.error, /at most 500 KB/);
    assert.equal(await local.stat((await Video.findById(id)).thumbKey), null);
  });

  test('accepts a video of exactly the limit and a thumbnail of exactly 500 KB', async () => {
    process.env.MAX_VIDEO_MB = '1';
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(MB)).expect(204);
    await put(`/videos/${id}/thumbnail`, 'image/jpeg', Buffer.alloc(500 * 1024)).expect(204);
  });

  test('an empty body is refused', async () => {
    const res = await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(0));
    assert.equal(res.status, 400);
    assert.equal(await local.stat((await Video.findById(id)).key), null);
  });

  test('is 404 when uploads go to S3, and refused once the video is ready', async () => {
    await Video.updateOne({ _id: id }, { status: 'ready' });
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(409);
    setStorageForTests(new S3Storage({ bucket: 'b', client: new FakeS3Client() }));
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(404);
  });

  test('an expired video cannot be uploaded to', async () => {
    await Video.updateOne({ _id: id }, { expiresAt: new Date(Date.now() - 1000) });
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(404);
  });
});

describe('local fallback: GET /videos/media', () => {
  test('serves a file for a valid signed URL, without a token', async () => {
    await local.write(`uploads/${alice.userId}/videos/${'a'.repeat(24)}.mp4`, 'video-bytes');
    const url = await local.createDownloadUrl(`uploads/${alice.userId}/videos/${'a'.repeat(24)}.mp4`, { seconds: 60 });
    const res = await request(app).get(url).expect(200);
    assert.equal(res.headers['content-type'], 'video/mp4');
    assert.equal(res.body.toString(), 'video-bytes');
  });

  test('supports range requests for playback', async () => {
    const key = `uploads/${alice.userId}/videos/${'b'.repeat(24)}.mp4`;
    await local.write(key, '0123456789');
    const url = await local.createDownloadUrl(key, { seconds: 60 });
    const res = await request(app).get(url).set('Range', 'bytes=2-4').expect(206);
    assert.equal(res.body.toString(), '234');
  });

  test('refuses an expired, tampered or unsigned URL', async () => {
    const key = `uploads/${alice.userId}/videos/${'c'.repeat(24)}.mp4`;
    await local.write(key, 'x');
    const expired = await local.createDownloadUrl(key, { seconds: -10 });
    await request(app).get(expired).expect(404);

    const good = await local.createDownloadUrl(key, { seconds: 60 });
    await request(app).get(good.replace(/sig=.{4}/, 'sig=0000')).expect(404);
    await request(app).get(`/videos/media?key=${encodeURIComponent(key)}`).expect(404);
    await request(app).get('/videos/media').expect(404);
  });

  test('a signature for one key does not open another', async () => {
    const mine = `uploads/${alice.userId}/videos/${'d'.repeat(24)}.mp4`;
    const theirs = `uploads/${bob.userId}/videos/${'e'.repeat(24)}.mp4`;
    await local.write(mine, 'mine');
    await local.write(theirs, 'theirs');
    const url = new URL(await local.createDownloadUrl(mine, { seconds: 60 }), 'http://x');
    url.searchParams.set('key', theirs);
    await request(app).get(url.pathname + url.search).expect(404);
  });

  test('only serves video and thumbnail keys, never other uploads', async () => {
    const key = `uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`;
    await local.write(key, 'transcript');
    await request(app).get(await local.createDownloadUrl(key, { seconds: 60 })).expect(404);
    const escape = '../../package.json';
    await request(app).get(await local.createDownloadUrl(escape, { seconds: 60 })).expect(404);
  });

  test('is 404 when uploads go to S3', async () => {
    const key = `uploads/${alice.userId}/videos/${'f'.repeat(24)}.mp4`;
    await local.write(key, 'x');
    const url = await local.createDownloadUrl(key, { seconds: 60 });
    setStorageForTests(new S3Storage({ bucket: 'b', client: new FakeS3Client() }));
    await request(app).get(url).expect(404);
  });
});

const complete = (id, user = alice) => request(app).post(`/videos/${id}/complete`).set('Authorization', user.auth);

describe('POST /videos/:id/complete', () => {
  let id;
  beforeEach(async () => {
    id = (await uploadUrl().expect(201)).body.video.id;
  });

  test('requires a token', async () => {
    await request(app).post(`/videos/${id}/complete`).expect(401);
  });

  test('local: marks a stored video ready, records its real size, and keeps the thumbnail', async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(3000)).expect(204);
    await put(`/videos/${id}/thumbnail`, 'image/jpeg', Buffer.alloc(100)).expect(204);

    const res = await complete(id).expect(200);
    assert.equal(res.body.video.status, 'ready');
    assert.equal(res.body.video.sizeBytes, 3000);
    const stored = await Video.findById(id).lean();
    assert.equal(stored.status, 'ready');
    assert.ok(stored.thumbKey);
  });

  test('the video file is missing: 400, nothing is marked ready', async () => {
    const res = await complete(id);
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not found/);
    assert.equal((await Video.findById(id)).status, 'pending');
  });

  test('a missing thumbnail still completes, with no thumbnail', async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(204);
    await complete(id).expect(200);
    assert.equal((await Video.findById(id)).thumbKey, null);
  });

  test('completing twice is harmless', async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(204);
    await complete(id).expect(200);
    const again = await complete(id).expect(200);
    assert.equal(again.body.video.status, 'ready');
  });

  test("another user cannot complete someone else's video", async () => {
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(10)).expect(204);
    await complete(id, bob).expect(404);
    assert.equal((await Video.findById(id)).status, 'pending');
    await complete('not-an-id').expect(404);
  });

  describe('on S3 (HEAD on the object)', () => {
    let s3;
    let client;
    let video;
    beforeEach(async () => {
      client = new FakeS3Client();
      s3 = new S3Storage({ bucket: 'b', client });
      setStorageForTests(s3);
      id = (await uploadUrl().expect(201)).body.video.id;
      video = await Video.findById(id);
    });

    test('marks the video ready when the object exists within the limits', async () => {
      client.objects.set(video.key, 4 * MB);
      client.objects.set(video.thumbKey, 20_000);
      const res = await complete(id).expect(200);
      assert.equal(res.body.video.status, 'ready');
      assert.equal(res.body.video.sizeBytes, 4 * MB);
      assert.ok(client.calls.includes('HeadObjectCommand'));
    });

    test('a missing object is an error and stays pending', async () => {
      const res = await complete(id);
      assert.equal(res.status, 400);
      assert.equal((await Video.findById(id)).status, 'pending');
    });

    test('an oversize object is deleted, with its thumbnail and record, and an error returned', async () => {
      client.objects.set(video.key, 100 * MB + 1);
      client.objects.set(video.thumbKey, 1000);
      const res = await complete(id);

      assert.equal(res.status, 413);
      assert.match(res.body.error, /too large/);
      assert.equal(client.objects.has(video.key), false);
      assert.equal(client.objects.has(video.thumbKey), false);
      assert.equal(await Video.findById(id), null);
    });

    test('an oversize thumbnail is deleted and the video is ready without one', async () => {
      client.objects.set(video.key, MB);
      client.objects.set(video.thumbKey, 500 * 1024 + 1);
      await complete(id).expect(200);
      assert.equal(client.objects.has(video.thumbKey), false);
      assert.equal((await Video.findById(id)).thumbKey, null);
    });

    test('uses the current MAX_VIDEO_MB', async () => {
      process.env.MAX_VIDEO_MB = '2';
      client.objects.set(video.key, 3 * MB);
      await complete(id).expect(413);
      assert.equal(client.objects.has(video.key), false);
    });
  });
});

const list = (user = alice) => request(app).get('/videos').set('Authorization', user.auth);
const remove = (id, user = alice) => request(app).delete(`/videos/${id}`).set('Authorization', user.auth);

async function uploadReady(user = alice, storage = local, withThumb = true) {
  const res = await uploadUrl(valid, user).expect(201);
  const id = res.body.video.id;
  const video = await Video.findById(id);
  if (storage === local) {
    await local.write(video.key, 'video-bytes');
    if (withThumb) await local.write(video.thumbKey, 'thumb-bytes');
  }
  await Video.updateOne({ _id: id }, { status: 'ready', thumbKey: withThumb ? video.thumbKey : null });
  return Video.findById(id);
}

describe('GET /videos', () => {
  test('requires a token', async () => {
    await request(app).get('/videos').expect(401);
  });

  test('is empty for a user with no videos', async () => {
    const res = await list().expect(200);
    assert.deepEqual(res.body.videos, []);
  });

  test('returns only the caller\'s own videos, newest first', async () => {
    const first = await uploadReady(alice);
    const second = await uploadReady(alice);
    await uploadReady(bob);

    const res = await list().expect(200);
    assert.deepEqual(res.body.videos.map((v) => v.id), [String(second._id), String(first._id)]);
    assert.equal(JSON.stringify(res.body).includes(bob.userId), false);
    assert.deepEqual((await list(bob).expect(200)).body.videos.length, 1);
  });

  test('local: ready videos have signed GET URLs for playback and thumbnail that work', async () => {
    const video = await uploadReady(alice);
    const [item] = (await list().expect(200)).body.videos;

    assert.match(item.playbackUrl, /^\/videos\/media\?key=/);
    assert.match(item.thumbnailUrl, /^\/videos\/media\?key=/);
    assert.equal((await request(app).get(item.playbackUrl).expect(200)).body.toString(), 'video-bytes');
    assert.equal((await request(app).get(item.thumbnailUrl).expect(200)).body.toString(), 'thumb-bytes');
    assert.equal(item.status, 'ready');
    assert.equal(item.id, String(video._id));
    assert.equal(item.key, undefined);
    assert.equal(item.userId, undefined);
  });

  test('S3: ready videos have presigned GET URLs that expire', async () => {
    setStorageForTests(new S3Storage({ bucket: 'my-bucket', client: new FakeS3Client() }));
    const video = await uploadReady(alice, 'S3');
    const res = await list().expect(200);
    const url = new URL(res.body.videos[0].playbackUrl);

    assert.ok(url.pathname.endsWith(video.key));
    assert.ok(url.searchParams.get('X-Amz-Signature'));
    assert.equal(url.searchParams.get('X-Amz-Expires'), String(res.body.urlsExpireInSeconds));
    assert.ok(new URL(res.body.videos[0].thumbnailUrl).pathname.endsWith(video.thumbKey));
  });

  test('a ready video without a thumbnail has no thumbnailUrl', async () => {
    await uploadReady(alice, local, false);
    const [item] = (await list().expect(200)).body.videos;
    assert.equal(item.thumbnailUrl, null);
    assert.ok(item.playbackUrl);
  });

  test('pending videos are listed without URLs', async () => {
    await uploadUrl().expect(201);
    const [item] = (await list().expect(200)).body.videos;
    assert.equal(item.status, 'pending');
    assert.equal(item.playbackUrl, null);
    assert.equal(item.thumbnailUrl, null);
  });

  test('expired videos are not listed', async () => {
    const video = await uploadReady(alice);
    await Video.updateOne({ _id: video._id }, { expiresAt: new Date(Date.now() - 1000) });
    assert.deepEqual((await list().expect(200)).body.videos, []);
  });
});

describe('DELETE /videos/:id', () => {
  test('requires a token', async () => {
    const video = await uploadReady(alice);
    await request(app).delete(`/videos/${video._id}`).expect(401);
  });

  test('local: removes both files and the document', async () => {
    const video = await uploadReady(alice);
    await remove(video._id).expect(204);

    assert.equal(await Video.findById(video._id), null);
    assert.equal(await local.stat(video.key), null);
    assert.equal(await local.stat(video.thumbKey), null);
  });

  test('S3: removes the video and the thumbnail objects', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'b', client }));
    const video = await uploadReady(alice, 'S3');
    client.objects.set(video.key, 10);
    client.objects.set(video.thumbKey, 10);

    await remove(video._id).expect(204);
    assert.equal(client.objects.size, 0);
    assert.equal(await Video.findById(video._id), null);
  });

  test("another user cannot delete someone else's video or see that it exists", async () => {
    const video = await uploadReady(alice);
    await remove(video._id, bob).expect(404);
    assert.ok(await Video.findById(video._id));
    assert.deepEqual(await local.stat(video.key), { size: 11 });
  });

  test('unknown and malformed ids are 404', async () => {
    await remove('not-an-id').expect(404);
    await remove('aaaaaaaaaaaaaaaaaaaaaaaa').expect(404);
  });

  test('deleting frees a slot under the cap', async () => {
    process.env.MAX_VIDEOS_PER_USER = '1';
    const video = await uploadReady(alice);
    await uploadUrl().expect(409);
    await remove(video._id).expect(204);
    await uploadUrl().expect(201);
  });

  test('deleting an unfinished upload works too', async () => {
    const res = await uploadUrl().expect(201);
    await remove(res.body.video.id).expect(204);
    assert.equal(await Video.countDocuments(), 0);
  });
});

describe('every /videos route checks ownership', () => {
  test("bob gets 404 on alice's video for file, thumbnail, complete and delete", async () => {
    const res = await uploadUrl().expect(201);
    const id = res.body.video.id;
    await put(`/videos/${id}/file`, 'video/mp4', Buffer.alloc(5), bob).expect(404);
    await put(`/videos/${id}/thumbnail`, 'image/jpeg', Buffer.alloc(5), bob).expect(404);
    await complete(id, bob).expect(404);
    await remove(id, bob).expect(404);
    assert.ok(await Video.findById(id));
  });
});
