import { isValidObjectId, Types } from 'mongoose';
import { AnalyticsLog, Post } from '../models/index.js';
import { ValidationError, readCount, readDate, readText } from '../utils/validate.js';

export const MAX_NOTES = 500;
export const MAX_LOGS = 500;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const COUNTS = ['views', 'likes', 'comments'];

class NotFoundError extends Error {}

function readLoggedAt(value) {
  const date = readDate(value, 'loggedAt');
  if (date.getTime() > Date.now() + FUTURE_TOLERANCE_MS) {
    throw new ValidationError('loggedAt cannot be in the future');
  }
  return date;
}

// '' or null means "no notes".
const readNotes = (value) => (value === null ? '' : readText(value, 'notes', MAX_NOTES));

function publicLog(log, post) {
  return {
    id: String(log._id),
    postId: String(log.postId),
    views: log.views,
    likes: log.likes,
    comments: log.comments,
    notes: log.notes || null,
    loggedAt: log.loggedAt,
    createdAt: log.createdAt,
    updatedAt: log.updatedAt,
    post: post ? { id: String(post._id), idea: post.idea, hook: post.hook, status: post.status } : null,
  };
}

// Joins each log's post summary (one query for the whole list).
async function withPosts(userId, logs) {
  const ids = [...new Set(logs.map((l) => String(l.postId)))];
  const posts = await Post.find({ _id: { $in: ids }, userId }).select('idea hook status').lean();
  const byId = new Map(posts.map((p) => [String(p._id), p]));
  return logs.map((log) => publicLog(log, byId.get(String(log.postId))));
}

function handle(res, err) {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
  if (err instanceof NotFoundError) return res.status(404).json({ error: err.message });
  throw err;
}

export async function createLog(req, res) {
  const body = req.body ?? {};
  try {
    if (!isValidObjectId(body.postId)) throw new ValidationError('postId must be a valid id');
    const log = { userId: req.userId, postId: body.postId };
    for (const field of COUNTS) log[field] = readCount(body[field], field);
    if (body.notes !== undefined) {
      const notes = readNotes(body.notes);
      if (notes) log.notes = notes;
    }
    if (body.loggedAt !== undefined) log.loggedAt = readLoggedAt(body.loggedAt);

    const post = await Post.findOne({ _id: body.postId, userId: req.userId }).lean();
    if (!post) throw new NotFoundError('Post not found');

    const created = await AnalyticsLog.create(log);
    res.status(201).json({ log: publicLog(created, post) });
  } catch (err) {
    handle(res, err);
  }
}

// GET /analytics?postId=&latest=true: newest first; latest=true keeps one log per post.
export async function listLogs(req, res) {
  const { postId, latest } = req.query;
  try {
    if (postId !== undefined && !isValidObjectId(postId)) {
      throw new ValidationError('postId must be a valid id');
    }
  } catch (err) {
    return handle(res, err);
  }

  if (!isValidObjectId(req.userId)) return res.json({ logs: [] });
  const match = { userId: new Types.ObjectId(req.userId) };
  if (postId !== undefined) match.postId = new Types.ObjectId(postId);
  const newestFirst = { loggedAt: -1, createdAt: -1 };

  const logs =
    latest === 'true'
      ? await AnalyticsLog.aggregate([
          { $match: match },
          { $sort: newestFirst },
          { $group: { _id: '$postId', log: { $first: '$$ROOT' } } },
          { $replaceRoot: { newRoot: '$log' } },
          { $sort: newestFirst },
          { $limit: MAX_LOGS },
        ])
      : await AnalyticsLog.find(match).sort(newestFirst).limit(MAX_LOGS).lean();

  res.json({ logs: await withPosts(req.userId, logs) });
}

// PUT /analytics/:id corrects a log: any of the counts, notes or loggedAt.
export async function updateLog(req, res) {
  const body = req.body ?? {};
  const $set = {};
  const $unset = {};
  try {
    for (const field of COUNTS) {
      if (body[field] !== undefined) $set[field] = readCount(body[field], field);
    }
    if (body.notes !== undefined) {
      const notes = readNotes(body.notes);
      if (notes) $set.notes = notes;
      else $unset.notes = '';
    }
    if (body.loggedAt !== undefined) $set.loggedAt = readLoggedAt(body.loggedAt);
    if (!Object.keys($set).length && !Object.keys($unset).length) {
      throw new ValidationError('Send at least one of: views, likes, comments, notes, loggedAt');
    }

    const log = isValidObjectId(req.params.id)
      ? await AnalyticsLog.findOneAndUpdate(
          { _id: req.params.id, userId: req.userId },
          { $set, $unset },
          { returnDocument: 'after', runValidators: true },
        ).lean()
      : null;
    if (!log) throw new NotFoundError('Log not found');

    const [result] = await withPosts(req.userId, [log]);
    res.json({ log: result });
  } catch (err) {
    handle(res, err);
  }
}
