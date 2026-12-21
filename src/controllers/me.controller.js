import { isValidObjectId } from 'mongoose';
import { AnalyticsLog, BrandVoice, CalendarEntry, Job, Post, User } from '../models/index.js';
import { getStorage } from '../storage/index.js';

const uploadPrefix = (userId) => `uploads/${userId}/`;

async function loadUser(userId) {
  return isValidObjectId(userId) ? User.findById(userId).lean() : null;
}

// GET /me/export: everything stored about the caller, as JSON. The password hash is never
// selected, and the user fields are listed explicitly.
export async function exportMe(req, res) {
  const user = await loadUser(req.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const where = { userId: user._id };
  const [brandVoice, jobs, posts, calendarEntries, analyticsLogs, uploads] = await Promise.all([
    BrandVoice.findOne(where).lean(),
    Job.find(where).sort({ createdAt: 1 }).lean(),
    Post.find(where).sort({ createdAt: 1 }).lean(),
    CalendarEntry.find(where).sort({ scheduledAt: 1 }).lean(),
    AnalyticsLog.find(where).sort({ loggedAt: 1 }).lean(),
    getStorage().list(uploadPrefix(req.userId)),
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
    brandVoice,
    jobs,
    posts,
    calendarEntries,
    analyticsLogs,
    uploads,
  });
}
