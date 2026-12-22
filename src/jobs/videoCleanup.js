import { Video } from '../models/index.js';
import { getStorage } from '../storage/index.js';

export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BATCH = 200;
// uploads/<userId>/videos/<videoId>.mp4|.mov|-thumb.jpg
const VIDEO_FILE = /^uploads\/[0-9a-f]{24}\/videos\/([0-9a-f]{24})(?:-thumb\.jpg|\.mp4|\.mov)$/;

/**
 * Deletes the stored files and the document of every expired video. With the local folder it
 * also removes video files that have no document at all (for example after the TTL index
 * removed it). Files go first, so a failed delete is retried on the next run.
 */
export async function cleanupExpiredVideos({ now = new Date() } = {}) {
  const storage = getStorage();
  let removed = 0;
  const failed = []; // not retried until the next run

  for (;;) {
    const expired = await Video.find({ expiresAt: { $lte: now }, _id: { $nin: failed } }).limit(BATCH);
    if (!expired.length) break;
    for (const video of expired) {
      try {
        await storage.delete(video.key);
        if (video.thumbKey) await storage.delete(video.thumbKey);
        await Video.deleteOne({ _id: video._id });
        removed += 1;
      } catch (err) {
        failed.push(video._id);
        console.warn(`Could not delete expired video ${video.id}: ${err.message}`);
      }
    }
  }

  if (storage.kind === 'local') removed += await removeOrphanFiles(storage);
  return removed;
}

async function removeOrphanFiles(storage) {
  const files = (await storage.listAll('uploads/'))
    .map((key) => ({ key, match: VIDEO_FILE.exec(key) }))
    .filter((f) => f.match);
  if (!files.length) return 0;

  const known = new Set(
    (await Video.find({ _id: { $in: [...new Set(files.map((f) => f.match[1]))] } }).select('_id').lean()).map((v) => String(v._id)),
  );
  let removed = 0;
  for (const { key, match } of files) {
    if (known.has(match[1])) continue;
    try {
      await storage.delete(key);
      removed += 1;
    } catch (err) {
      console.warn(`Could not delete orphan file ${key}: ${err.message}`);
    }
  }
  return removed;
}

async function runOnce() {
  try {
    const removed = await cleanupExpiredVideos();
    if (removed) console.log(`Video cleanup removed ${removed} expired item(s)`);
  } catch (err) {
    console.warn(`Video cleanup failed: ${err.message}`);
  }
}

/** Runs the cleanup now and then every 6 hours. Returns a function that stops it. */
export function startVideoCleanup({ intervalMs = CLEANUP_INTERVAL_MS } = {}) {
  runOnce();
  const timer = setInterval(runOnce, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
