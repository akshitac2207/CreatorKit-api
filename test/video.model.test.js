import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { Video } from '../src/models/index.js';
import { VIDEO_TTL_GRACE_SECONDS } from '../src/models/video.model.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

before(startTestDB);
after(stopTestDB);
beforeEach(clearTestDB);

describe('Video model', () => {
  test('defaults to a pending video with no thumbnail or duration', async () => {
    const video = await Video.create({
      userId: new Types.ObjectId(),
      key: 'uploads/u/videos/v.mp4',
      contentType: 'video/mp4',
      sizeBytes: 10,
      expiresAt: new Date(),
    });
    assert.equal(video.status, 'pending');
    assert.equal(video.thumbKey, null);
    assert.equal(video.durationSeconds, null);
  });

  test('has a TTL index on expiresAt', async () => {
    const indexes = await Video.collection.indexes();
    const ttl = indexes.find((i) => i.key.expiresAt === 1);
    assert.equal(ttl.expireAfterSeconds, VIDEO_TTL_GRACE_SECONDS);
  });

  test('rejects an unknown status', async () => {
    await assert.rejects(
      Video.create({ userId: new Types.ObjectId(), key: 'k', contentType: 'video/mp4', sizeBytes: 1, expiresAt: new Date(), status: 'weird' }),
      /status/,
    );
  });
});
