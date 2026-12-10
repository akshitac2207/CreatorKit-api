import { Types } from 'mongoose';
import { AnalyticsLog, CalendarEntry, Post } from '../models/index.js';

export const REVIEW_WINDOW_DAYS = 7;
export const REVIEW_LIMITS = { posts: 30, logsPerPost: 10, captionChars: 300 };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the Reviewer reads: the user's posts from the last 7 days with their analytics logs.
 * A post is in the week if it has a log, or a calendar entry, in the window. Posts with logs
 * come first; each post keeps its newest logs, listed oldest to newest.
 */
export async function buildReviewSnapshot(userId, now = new Date()) {
  const from = new Date(now.getTime() - REVIEW_WINDOW_DAYS * DAY_MS);
  const owner = new Types.ObjectId(userId);
  const inWindow = { $gte: from, $lte: now };

  const [logs, entries] = await Promise.all([
    AnalyticsLog.find({ userId: owner, loggedAt: inWindow }).sort({ loggedAt: -1, createdAt: -1 }).lean(),
    CalendarEntry.find({ userId: owner, scheduledAt: inWindow }).sort({ scheduledAt: 1 }).lean(),
  ]);

  const logsByPost = new Map();
  for (const log of logs) {
    const key = String(log.postId);
    if (!logsByPost.has(key)) logsByPost.set(key, []);
    const list = logsByPost.get(key);
    if (list.length < REVIEW_LIMITS.logsPerPost) list.push(log);
  }
  const scheduledByPost = new Map();
  for (const entry of entries) {
    const key = String(entry.postId);
    if (!scheduledByPost.has(key)) scheduledByPost.set(key, entry.scheduledAt);
  }

  // Logged posts first (most recently logged first), then scheduled-only posts by date.
  const ids = [...new Set([...logsByPost.keys(), ...scheduledByPost.keys()])];
  const posts = await Post.find({ _id: { $in: ids }, userId: owner }).lean();
  const byId = new Map(posts.map((p) => [String(p._id), p]));

  return {
    window: { from: from.toISOString(), to: now.toISOString() },
    posts: ids
      .filter((id) => byId.has(id))
      .slice(0, REVIEW_LIMITS.posts)
      .map((id) => {
        const post = byId.get(id);
        const scheduledAt = scheduledByPost.get(id);
        return {
          postId: id,
          idea: post.idea ?? '',
          hook: post.hook ?? '',
          caption: (post.caption ?? '').slice(0, REVIEW_LIMITS.captionChars),
          status: post.status,
          scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
          logs: (logsByPost.get(id) ?? []).reverse().map((log) => ({
            views: log.views,
            likes: log.likes,
            comments: log.comments,
            notes: log.notes || null,
            loggedAt: log.loggedAt.toISOString(),
          })),
        };
      }),
  };
}
