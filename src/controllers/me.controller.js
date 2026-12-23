import bcrypt from 'bcryptjs';
import { isValidObjectId } from 'mongoose';
import { withRedis } from '../config/redis.js';
import { userLimitKeys } from '../middleware/rateLimit.js';
import { AnalyticsLog, BrandVoice, CalendarEntry, Job, Post, User, Video } from '../models/index.js';
import { DEFAULT_CONTENT_STYLE } from '../models/brandVoice.model.js';
import { getStorage } from '../storage/index.js';

const uploadPrefix = (userId) => `uploads/${userId}/`;

async function loadUser(userId) {
  return isValidObjectId(userId) ? User.findById(userId).lean() : null;
}

// GET /me/export: the caller's data in MongoDB, as JSON. It reads only MongoDB, never storage,
// so it works without S3 access. The password hash is never selected, and the user fields are
// listed explicitly.
export async function exportMe(req, res) {
  const user = await loadUser(req.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const where = { userId: user._id };
  const [brandVoice, jobs, posts, calendarEntries, analyticsLogs, videos] = await Promise.all([
    BrandVoice.findOne(where).lean(),
    Job.find(where).sort({ createdAt: 1 }).lean(),
    Post.find(where).sort({ createdAt: 1 }).lean(),
    CalendarEntry.find(where).sort({ scheduledAt: 1 }).lean(),
    AnalyticsLog.find(where).sort({ loggedAt: 1 }).lean(),
    // Metadata only: no storage keys or URLs, so the export never touches storage.
    Video.find(where).sort({ createdAt: 1 }).select('contentType sizeBytes durationSeconds status expiresAt createdAt').lean(),
  ]);

  res.json({
    exportedAt: new Date().toISOString(),
    user: {
      id: String(user._id),
      email: user.email,
      niche: user.niche ?? null,
      goal: user.goal ?? null,
      platforms: user.platforms ?? [],
      consentAt: user.consentAt ?? null,
      consentVersion: user.consentVersion ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    },
    // A voice saved before contentStyle existed reads as the default, like GET /profile/voice.
    brandVoice: brandVoice && { ...brandVoice, contentStyle: brandVoice.contentStyle ?? DEFAULT_CONTENT_STYLE },
    jobs,
    posts,
    calendarEntries,
    analyticsLogs,
    videos,
    voiceClips: voiceClips(jobs),
  });
}

// Metadata of the voice clips sent for transcription, from the transcribe jobs (MongoDB only).
// The audio itself is temporary: "stored" is false once it has been deleted.
function voiceClips(jobs) {
  return jobs
    .filter((job) => job.type === 'transcribe')
    .map((job) => ({
      jobId: String(job._id),
      style: job.input?.style ?? null,
      uploadedAt: job.createdAt,
      stored: !job.audioDeletedAt,
      deletedAt: job.audioDeletedAt ?? null,
    }));
}

// DELETE /me: removes the account and everything stored for it (uploads/<userId>/ holds the
// uploads, videos and voice clips). The password is only
// compared, never logged or echoed. The user record goes last, so a failure part-way leaves
// the account in place and the request can simply be repeated.
export async function deleteMe(req, res) {
  const password = req.body?.password;
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Send your password in the request body to delete your account' });
  }

  const user = isValidObjectId(req.userId) ? await User.findById(req.userId).select('+passwordHash') : null;
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(403).json({ error: 'Incorrect password' });
  }

  const where = { userId: user._id };
  const jobs = await Job.find(where).select('type').lean();

  await getStorage().deletePrefix(uploadPrefix(req.userId));
  await withRedis(async (redis) => {
    await redis.del(...userLimitKeys(req.userId));
    for (const job of jobs) await redis.lrem(`jobs:${job.type}`, 0, String(job._id));
  });

  await Promise.all([
    AnalyticsLog.deleteMany(where),
    CalendarEntry.deleteMany(where),
    Post.deleteMany(where),
    Job.deleteMany(where),
    BrandVoice.deleteMany(where),
    Video.deleteMany(where),
  ]);
  await User.deleteOne({ _id: user._id });

  res.status(204).end();
}
