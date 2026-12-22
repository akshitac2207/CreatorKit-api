import { Types } from 'mongoose';
import { Job } from '../models/index.js';
import { getStorage } from '../storage/index.js';
import { VOICE_KEY } from '../controllers/transcribe.controller.js';

export const VOICE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
export const VOICE_AUDIO_MAX_AGE_MS = 60 * 60 * 1000;
const BATCH = 200;

/**
 * Deletes the temporary audio of transcribe jobs that are done or failed, or older than 1 hour.
 * The agents service changes a job's status, not this API, so a periodic sweep is how the
 * API finds out. With the local folder it also removes voice files older than 1 hour that no
 * job points at (a crash between storing the file and creating the job). With S3 that
 * second pass is skipped: it would list every user's objects.
 * Files go first, so a failed delete is retried on the next run.
 */
export async function cleanupVoiceAudio({ now = new Date() } = {}) {
  const storage = getStorage();
  const cutoff = new Date(now.getTime() - VOICE_AUDIO_MAX_AGE_MS);
  let removed = 0;
  const failed = [];

  for (;;) {
    const jobs = await Job.find({
      type: 'transcribe',
      audioDeletedAt: null,
      _id: { $nin: failed },
      $or: [{ status: { $in: ['done', 'failed'] } }, { createdAt: { $lte: cutoff } }],
    }).limit(BATCH);
    if (!jobs.length) break;

    for (const job of jobs) {
      const key = job.input?.audioKey;
      // Only ever delete a voice file of the job's own user, whatever the job input says.
      const ours = typeof key === 'string' && VOICE_KEY.test(key) && key.startsWith(`uploads/${job.userId}/voice/`);
      try {
        if (ours) await storage.delete(key);
        await Job.updateOne({ _id: job._id }, { $set: { audioDeletedAt: now } });
        if (ours) removed += 1;
      } catch (err) {
        failed.push(job._id);
        console.warn(`Could not delete audio of job ${job.id}: ${err.message}`);
      }
    }
  }

  if (storage.kind === 'local') removed += await removeStaleFiles(storage, cutoff);
  return removed;
}

async function removeStaleFiles(storage, cutoff) {
  let removed = 0;
  for (const key of await storage.listAll('uploads/')) {
    const match = VOICE_KEY.exec(key);
    if (!match || new Types.ObjectId(match[1]).getTimestamp() > cutoff) continue;
    try {
      await storage.delete(key);
      removed += 1;
    } catch (err) {
      console.warn(`Could not delete stale audio ${key}: ${err.message}`);
    }
  }
  return removed;
}

async function runOnce() {
  try {
    const removed = await cleanupVoiceAudio();
    if (removed) console.log(`Voice cleanup removed ${removed} audio file(s)`);
  } catch (err) {
    console.warn(`Voice cleanup failed: ${err.message}`);
  }
}

/** Runs the cleanup now and then every 5 minutes. Returns a function that stops it. */
export function startVoiceCleanup({ intervalMs = VOICE_CLEANUP_INTERVAL_MS } = {}) {
  runOnce();
  const timer = setInterval(runOnce, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
