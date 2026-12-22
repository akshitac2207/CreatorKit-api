import { describe, test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Types } from 'mongoose';
import { Video } from '../src/models/index.js';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import { setStorageForTests } from '../src/storage/index.js';
import { cleanupExpiredVideos, startVideoCleanup, CLEANUP_INTERVAL_MS } from '../src/jobs/videoCleanup.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeS3Client } from './helpers/fakeS3.js';

const TMP_ROOT = path.resolve('node_modules/.cache');
const HOUR = 3_600_000;
let dir;
let local;

async function addVideo(userId, { expiresIn, storage = local, files = true, status = 'ready' }) {
  const _id = new Types.ObjectId();
  const key = `uploads/${userId}/videos/${_id}.mp4`;
  const thumbKey = `uploads/${userId}/videos/${_id}-thumb.jpg`;
  const video = await Video.create({
    _id, userId, key, thumbKey, contentType: 'video/mp4', sizeBytes: 5, status, expiresAt: new Date(Date.now() + expiresIn),
  });
  if (files && storage === local) {
    await local.write(key, 'v');
    await local.write(thumbKey, 't');
  }
  return video;
}

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'cleanup-test-'));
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
  setStorageForTests(local);
});

describe('cleanupExpiredVideos (local folder)', () => {
  const user = new Types.ObjectId();

  test('deletes the files and document of an expired video, and keeps a current one', async () => {
    const old = await addVideo(user, { expiresIn: -HOUR });
    const fresh = await addVideo(user, { expiresIn: 5 * HOUR });

    assert.equal(await cleanupExpiredVideos(), 1);
    assert.equal(await Video.findById(old._id), null);
    assert.equal(await local.stat(old.key), null);
    assert.equal(await local.stat(old.thumbKey), null);
    assert.ok(await Video.findById(fresh._id));
    assert.deepEqual(await local.stat(fresh.key), { size: 1 });
    assert.deepEqual(await local.stat(fresh.thumbKey), { size: 1 });
  });

  test('also removes expired pending uploads', async () => {
    const pending = await addVideo(user, { expiresIn: -HOUR, status: 'pending' });
    await cleanupExpiredVideos();
    assert.equal(await Video.findById(pending._id), null);
    assert.equal(await local.stat(pending.key), null);
  });

  test('removes video files whose document is already gone, but nothing else', async () => {
    const orphanId = new Types.ObjectId();
    const orphan = `uploads/${user}/videos/${orphanId}.mov`;
    const transcript = `uploads/${user}/11111111-1111-1111-1111-111111111111.txt`;
    const stray = `uploads/${user}/videos/notes.txt`;
    await local.write(orphan, 'x');
    await local.write(transcript, 'transcript');
    await local.write(stray, 'stray');
    const live = await addVideo(user, { expiresIn: HOUR });

    await cleanupExpiredVideos();
    assert.equal(await local.stat(orphan), null);
    assert.deepEqual(await local.stat(transcript), { size: 10 });
    assert.deepEqual(await local.stat(stray), { size: 5 });
    assert.deepEqual(await local.stat(live.key), { size: 1 });
  });

  test('a video that fails to delete stays for the next run, and the others still go', async () => {
    const stuck = await addVideo(user, { expiresIn: -HOUR });
    const other = await addVideo(user, { expiresIn: -HOUR });
    const realDelete = local.delete.bind(local);
    const warn = mock.method(console, 'warn', () => {});
    mock.method(local, 'delete', async (key) => {
      if (key === stuck.key) throw new Error('disk busy');
      return realDelete(key);
    });
    try {
      await cleanupExpiredVideos();
    } finally {
      mock.restoreAll();
    }
    assert.ok(await Video.findById(stuck._id));
    assert.equal(await Video.findById(other._id), null);
    assert.equal(warn.mock.calls.length, 1);

    await cleanupExpiredVideos();
    assert.equal(await Video.findById(stuck._id), null);
  });

  test('does nothing when there is nothing to clean', async () => {
    assert.equal(await cleanupExpiredVideos(), 0);
  });
});

describe('cleanupExpiredVideos (S3)', () => {
  test('deletes the expired objects and documents, never listing the bucket', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'b', client }));
    const user = new Types.ObjectId();
    const old = await addVideo(user, { expiresIn: -HOUR, storage: 's3' });
    const fresh = await addVideo(user, { expiresIn: HOUR, storage: 's3' });
    for (const v of [old, fresh]) {
      client.objects.set(v.key, 1);
      client.objects.set(v.thumbKey, 1);
    }

    await cleanupExpiredVideos();
    assert.deepEqual([...client.objects.keys()].sort(), [fresh.key, fresh.thumbKey].sort());
    assert.equal(await Video.findById(old._id), null);
    assert.ok(await Video.findById(fresh._id));
    assert.equal(client.calls.includes('ListObjectsV2Command'), false);
  });
});

describe('startVideoCleanup', () => {
  test('runs on start and again every 6 hours, and can be stopped', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const user = new Types.ObjectId();
    const first = await addVideo(user, { expiresIn: -HOUR });

    const stop = startVideoCleanup();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await Video.findById(first._id), null);

    const second = await addVideo(user, { expiresIn: -HOUR });
    t.mock.timers.tick(CLEANUP_INTERVAL_MS);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await Video.findById(second._id), null);

    stop();
    const third = await addVideo(user, { expiresIn: -HOUR });
    t.mock.timers.tick(CLEANUP_INTERVAL_MS * 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(await Video.findById(third._id));
    assert.equal(CLEANUP_INTERVAL_MS, 6 * 60 * 60 * 1000);
  });
});
