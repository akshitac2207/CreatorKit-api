import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Types } from 'mongoose';
import { Job } from '../src/models/index.js';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import { setStorageForTests } from '../src/storage/index.js';
import { cleanupVoiceAudio, startVoiceCleanup } from '../src/jobs/voiceCleanup.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { FakeS3Client } from './helpers/fakeS3.js';

const TMP_ROOT = path.resolve('node_modules/.cache');
const HOUR = 60 * 60 * 1000;
const user = new Types.ObjectId();
const other = new Types.ObjectId();

let dir;
let local;

// An id whose embedded creation time is `ageMs` ago, as the API generates them.
// The first 4 bytes are the time; the rest is random so two ids from the same second differ.
const idAged = (ageMs) =>
  Types.ObjectId.createFromTime(Math.floor((Date.now() - ageMs) / 1000)).toHexString().slice(0, 8) +
  new Types.ObjectId().toHexString().slice(8);
const voiceKey = (userId = user, id = idAged(0)) => `uploads/${userId}/voice/${id}.webm`;

async function makeJob({ status = 'queued', ageMs = 0, key, userId = user, type = 'transcribe' } = {}) {
  const audioKey = key ?? voiceKey(userId, idAged(ageMs));
  await local.write(audioKey, 'audio');
  const job = await Job.create({ userId, type, status, input: { audioKey, style: 'roman' } });
  await Job.collection.updateOne({ _id: job._id }, { $set: { createdAt: new Date(Date.now() - ageMs) } });
  return { job, audioKey };
}
const exists = async (key) => (await local.stat(key)) !== null;

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'voice-cleanup-'));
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
});

describe('cleanupVoiceAudio', () => {
  test('deletes the audio of done and failed jobs at once', async () => {
    const done = await makeJob({ status: 'done' });
    const failed = await makeJob({ status: 'failed' });

    assert.equal(await cleanupVoiceAudio(), 2);
    assert.equal(await exists(done.audioKey), false);
    assert.equal(await exists(failed.audioKey), false);
    for (const { job } of [done, failed]) {
      assert.ok((await Job.findById(job._id)).audioDeletedAt, 'marked as deleted');
    }
  });

  test('keeps the audio of queued and running jobs younger than an hour', async () => {
    const queued = await makeJob({ status: 'queued', ageMs: 59 * 60 * 1000 });
    const running = await makeJob({ status: 'running', ageMs: 10 * 60 * 1000 });

    assert.equal(await cleanupVoiceAudio(), 0);
    assert.equal(await exists(queued.audioKey), true);
    assert.equal(await exists(running.audioKey), true);
    assert.equal((await Job.findById(queued.job._id)).audioDeletedAt, null);
  });

  test('deletes the audio of any job older than an hour, even one still queued or running', async () => {
    const queued = await makeJob({ status: 'queued', ageMs: HOUR + 60_000 });
    const running = await makeJob({ status: 'running', ageMs: 3 * HOUR });
    assert.equal(await cleanupVoiceAudio(), 2);
    assert.equal(await exists(queued.audioKey), false);
    assert.equal(await exists(running.audioKey), false);
  });

  test('the job itself and its result stay; only the file goes', async () => {
    const { job } = await makeJob({ status: 'done' });
    await Job.updateOne({ _id: job._id }, { $set: { result: { text: 'hello' } } });
    await cleanupVoiceAudio();
    const after = await Job.findById(job._id);
    assert.deepEqual(after.result, { text: 'hello' });
    assert.equal(after.input.audioKey, job.input.audioKey);
  });

  test('is idempotent: finished jobs are not processed twice', async (t) => {
    const { job } = await makeJob({ status: 'done' });
    await cleanupVoiceAudio();
    const first = (await Job.findById(job._id)).audioDeletedAt;
    const del = t.mock.method(local, 'delete');
    assert.equal(await cleanupVoiceAudio(), 0);
    assert.equal(del.mock.callCount(), 0);
    assert.deepEqual((await Job.findById(job._id)).audioDeletedAt, first);
  });

  test('ignores other job types and jobs without audio', async () => {
    const plan = await makeJob({ status: 'done', type: 'plan' });
    assert.equal(await cleanupVoiceAudio(), 0);
    assert.equal(await exists(plan.audioKey), true);
    await Job.create({ userId: user, type: 'transcribe', status: 'done', input: {} });
    assert.equal(await cleanupVoiceAudio(), 0);
  });

  test("never deletes a file outside the job owner's voice folder", async () => {
    const stray = `uploads/${other}/voice/${idAged(0)}.webm`; // another user's clip
    const notVoice = `uploads/${user}/${'a'.repeat(8)}-0000-0000-0000-${'b'.repeat(12)}.txt`; // an upload
    const traversal = `uploads/${user}/voice/../../${other}/voice/${idAged(0)}.webm`;
    for (const key of [stray, notVoice, traversal]) {
      await local.write(key.includes('..') ? stray : key, 'keep me');
      await Job.create({ userId: user, type: 'transcribe', status: 'done', input: { audioKey: key } });
    }
    await cleanupVoiceAudio();
    assert.equal(await exists(stray), true);
    assert.equal(await exists(notVoice), true);
    assert.equal(await Job.countDocuments({ audioDeletedAt: null }), 0, 'jobs are still marked as handled');
  });

  test('a failed delete is retried on the next run and does not stop the others', async (t) => {
    const bad = await makeJob({ status: 'done' });
    const good = await makeJob({ status: 'done' });
    const warn = t.mock.method(console, 'warn', () => {});
    const real = local.delete.bind(local);
    const del = t.mock.method(local, 'delete', async (key) => {
      if (key === bad.audioKey) throw new Error('boom');
      return real(key);
    });

    assert.equal(await cleanupVoiceAudio(), 1);
    assert.equal(warn.mock.callCount(), 1, 'warned once, not retried within the run');
    assert.equal(await exists(good.audioKey), false);
    assert.equal(await exists(bad.audioKey), true);
    assert.equal((await Job.findById(bad.job._id)).audioDeletedAt, null);

    del.mock.restore();
    assert.equal(await cleanupVoiceAudio(), 1);
    assert.equal(await exists(bad.audioKey), false);
  });

  test('local folder: removes voice files older than an hour that no job points at', async () => {
    const stale = voiceKey(user, idAged(2 * HOUR));
    const fresh = voiceKey(user, idAged(5 * 60 * 1000));
    const video = `uploads/${user}/videos/${idAged(5 * HOUR)}.mp4`;
    for (const key of [stale, fresh, video]) await local.write(key, 'x');

    assert.equal(await cleanupVoiceAudio(), 1);
    assert.equal(await exists(stale), false);
    assert.equal(await exists(fresh), true);
    assert.equal(await exists(video), true, 'video files are the video cleanup\'s business');
  });

  test('S3: deletes by job and does not list the bucket', async () => {
    const client = new FakeS3Client();
    setStorageForTests(new S3Storage({ bucket: 'bucket', client }));
    const key = voiceKey();
    client.objects.set(key, 5);
    client.objects.set(voiceKey(user, idAged(3 * HOUR)), 5); // orphan: left alone on S3
    await Job.create({ userId: user, type: 'transcribe', status: 'failed', input: { audioKey: key } });

    assert.equal(await cleanupVoiceAudio(), 1);
    assert.equal(client.objects.has(key), false);
    assert.equal(client.objects.size, 1);
    assert.equal(client.calls.includes('ListObjectsV2Command'), false);
  });

  test('startVoiceCleanup runs at once and then on the interval, and can be stopped', async () => {
    const { audioKey } = await makeJob({ status: 'done' });
    const stop = startVoiceCleanup({ intervalMs: 20 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(await exists(audioKey), false);
      const later = await makeJob({ status: 'failed' });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(await exists(later.audioKey), false);
    } finally {
      stop();
    }
    const last = await makeJob({ status: 'failed' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await exists(last.audioKey), true, 'stopped');
  });
});
