import { isValidObjectId } from 'mongoose';
import { CalendarEntry, Post } from '../models/index.js';
import { ValidationError, readDate, readHashtags, readText } from '../utils/validate.js';

const MAX_ENTRIES_PER_REQUEST = 14;
const MAX_RANGE_DAYS = 62;
const MAX_DUE = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

// Post text limits. Caption matches Instagram's 2,200-character cap.
const TEXT_LIMITS = { hook: 300, script: 5000, caption: 2200 };
// A post on the calendar is scheduled until the user marks it published.
const ENTRY_POST_STATUSES = ['scheduled', 'published'];

class NotFoundError extends Error {}
class ConflictError extends Error {}

function publicPost(post) {
  return {
    id: post.id,
    jobId: post.jobId ? String(post.jobId) : null,
    idea: post.idea,
    hook: post.hook,
    script: post.script,
    caption: post.caption,
    hashtags: post.hashtags,
    thumbnailIdeas: post.thumbnailIdeas ?? [],
    status: post.status,
  };
}

function publicEntry(entry, post) {
  return {
    id: entry.id,
    scheduledAt: entry.scheduledAt,
    reminderAt: entry.reminderAt ?? null,
    post: publicPost(post),
  };
}

// Entries with their posts attached; entries whose post was deleted are skipped.
async function withPosts(entries) {
  const posts = await Post.find({ _id: { $in: entries.map((e) => e.postId) } });
  const byId = new Map(posts.map((p) => [p.id, p]));
  return entries
    .filter((e) => byId.has(String(e.postId)))
    .map((e) => publicEntry(e, byId.get(String(e.postId))));
}

function readReminder(value, scheduledAt) {
  if (value === null) return null;
  const reminderAt = readDate(value, 'reminderAt');
  if (reminderAt > scheduledAt) throw new ValidationError('reminderAt must not be after scheduledAt');
  return reminderAt;
}

function sendError(res, err) {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
  if (err instanceof NotFoundError) return res.status(404).json({ error: err.message });
  if (err instanceof ConflictError) return res.status(409).json({ error: err.message });
  throw err;
}

// POST /calendar { entries: [{ postId, scheduledAt, reminderAt? }] }
// The client sends exact times, so the user's time zone is applied in the browser.
export async function scheduleEntries(req, res) {
  try {
    const items = req.body?.entries;
    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('entries must be a non-empty array');
    }
    if (items.length > MAX_ENTRIES_PER_REQUEST) {
      throw new ValidationError(`entries can have at most ${MAX_ENTRIES_PER_REQUEST} items`);
    }

    const parsed = items.map((item, i) => {
      if (!isValidObjectId(item?.postId)) throw new ValidationError(`entries[${i}].postId is invalid`);
      const scheduledAt = readDate(item.scheduledAt, `entries[${i}].scheduledAt`);
      const reminderAt =
        item.reminderAt === undefined ? null : readReminder(item.reminderAt, scheduledAt);
      return { postId: String(item.postId), scheduledAt, reminderAt };
    });

    const ids = parsed.map((p) => p.postId);
    if (new Set(ids).size !== ids.length) throw new ValidationError('Each post can be scheduled once');

    const posts = await Post.find({ _id: { $in: ids }, userId: req.userId });
    if (posts.length !== ids.length) throw new NotFoundError('Post not found');
    if (await CalendarEntry.exists({ userId: req.userId, postId: { $in: ids } })) {
      throw new ConflictError('Some of these posts are already on your calendar');
    }

    const entries = await CalendarEntry.insertMany(
      parsed.map((p) => ({ ...p, userId: req.userId, reminderAt: p.reminderAt ?? undefined })),
    );
    await Post.updateMany(
      { _id: { $in: ids }, status: 'draft' },
      { $set: { status: 'scheduled' } },
    );

    const sorted = entries.sort((a, b) => a.scheduledAt - b.scheduledAt);
    res.status(201).json({ entries: await withPosts(sorted) });
  } catch (err) {
    return sendError(res, err);
  }
}

// GET /calendar?from=ISO&to=ISO  (from inclusive, to exclusive)
export async function listEntries(req, res) {
  try {
    const from = readDate(req.query.from, 'from');
    const to = readDate(req.query.to, 'to');
    if (to <= from) throw new ValidationError('to must be after from');
    if (to - from > MAX_RANGE_DAYS * DAY_MS) {
      throw new ValidationError(`The range can be at most ${MAX_RANGE_DAYS} days`);
    }

    const entries = await CalendarEntry.find({
      userId: req.userId,
      scheduledAt: { $gte: from, $lt: to },
    }).sort({ scheduledAt: 1 });

    res.json({ entries: await withPosts(entries) });
  } catch (err) {
    return sendError(res, err);
  }
}

// GET /calendar/due: reminders whose time has come, for posts not yet published.
export async function listDue(req, res) {
  const entries = await CalendarEntry.find({
    userId: req.userId,
    reminderAt: { $ne: null, $lte: new Date() },
  })
    .sort({ reminderAt: 1 })
    .limit(MAX_DUE * 2);

  const due = (await withPosts(entries)).filter((e) => e.post.status !== 'published');
  res.json({ entries: due.slice(0, MAX_DUE) });
}

async function findOwnEntry(req) {
  const { id } = req.params;
  const entry = isValidObjectId(id)
    ? await CalendarEntry.findOne({ _id: id, userId: req.userId })
    : null;
  if (!entry) throw new NotFoundError('Calendar entry not found');
  return entry;
}

function readPostUpdate(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError('post must be an object');
  }
  const update = {};
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    if (value[field] !== undefined) update[field] = readText(value[field], field, max);
  }
  if (value.hashtags !== undefined) update.hashtags = readHashtags(value.hashtags);
  if (value.status !== undefined) {
    if (!ENTRY_POST_STATUSES.includes(value.status)) {
      throw new ValidationError(`post.status must be one of: ${ENTRY_POST_STATUSES.join(', ')}`);
    }
    update.status = value.status;
  }
  return update;
}

// PATCH /calendar/:id { scheduledAt?, reminderAt? (null clears), post?: { hook, script,
// caption, hashtags, status } }
export async function updateEntry(req, res) {
  try {
    const body = req.body ?? {};
    const entry = await findOwnEntry(req);

    const scheduledAt =
      body.scheduledAt === undefined ? entry.scheduledAt : readDate(body.scheduledAt, 'scheduledAt');
    let reminderAt = entry.reminderAt ?? null;
    if (body.reminderAt !== undefined) reminderAt = readReminder(body.reminderAt, scheduledAt);
    else if (reminderAt && reminderAt > scheduledAt) {
      throw new ValidationError('Moving the post would put its reminder after it; update reminderAt too');
    }
    const postUpdate = body.post === undefined ? {} : readPostUpdate(body.post);

    const changesEntry = body.scheduledAt !== undefined || body.reminderAt !== undefined;
    if (!changesEntry && Object.keys(postUpdate).length === 0) {
      throw new ValidationError('Send at least one of: scheduledAt, reminderAt, post');
    }

    const post = await Post.findOne({ _id: entry.postId, userId: req.userId });
    if (!post) throw new NotFoundError('Post not found');

    if (changesEntry) {
      entry.scheduledAt = scheduledAt;
      entry.reminderAt = reminderAt ?? undefined;
      await entry.save();
    }
    if (Object.keys(postUpdate).length) {
      post.set(postUpdate);
      await post.save();
    }

    res.json({ entry: publicEntry(entry, post) });
  } catch (err) {
    return sendError(res, err);
  }
}

// DELETE /calendar/:id: unschedules the post (back to draft unless already published).
export async function deleteEntry(req, res) {
  try {
    const entry = await findOwnEntry(req);
    await entry.deleteOne();
    await Post.updateOne(
      { _id: entry.postId, userId: req.userId, status: 'scheduled' },
      { $set: { status: 'draft' } },
    );
    res.status(204).end();
  } catch (err) {
    return sendError(res, err);
  }
}
