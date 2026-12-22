import { isValidObjectId } from 'mongoose';
import { withRedis } from '../config/redis.js';
import { Job, User } from '../models/index.js';
import { ValidationError, readText, readPlatforms } from '../utils/validate.js';
import { getStorage, isOwnKey, MAX_UPLOAD_BYTES } from '../storage/index.js';
import { loadVoiceInput } from './voice.controller.js';
import { buildReviewSnapshot } from './reviewInput.js';

// Adds the user's brand voice, when set, so every agent prompt can use it.
async function withVoice(userId, input) {
  const voice = await loadVoiceInput(userId);
  return voice ? { ...input, voice } : input;
}

const CREATABLE_TYPES = ['plan', 'repurpose', 'review'];
const MAX_SOURCE_TEXT = 50_000;
export const REPURPOSE_COUNT = { min: 3, max: 10, default: 5 };

class NotFoundError extends Error {}

export function publicJob(job) {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    input: job.input,
    result: job.result,
    progress: job.progress ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

// A plan job snapshots the profile; body values override it for this job only.
async function buildPlanInput(userId, body) {
  const user = isValidObjectId(userId) ? await User.findById(userId).lean() : null;
  if (!user) throw new NotFoundError('User not found');

  const input = { niche: user.niche, goal: user.goal, platforms: user.platforms ?? [] };
  for (const field of ['niche', 'goal']) {
    if (body[field] === undefined) continue;
    const text = readText(body[field], field);
    if (text) input[field] = text;
  }
  if (body.platforms !== undefined) input.platforms = readPlatforms(body.platforms);

  if (!input.niche || !input.goal) {
    throw new ValidationError('Set a niche and goal in your profile first');
  }
  return withVoice(userId, input);
}

function readCount(value) {
  if (value === undefined) return REPURPOSE_COUNT.default;
  if (!Number.isInteger(value) || value < REPURPOSE_COUNT.min || value > REPURPOSE_COUNT.max) {
    throw new ValidationError(`count must be a whole number from ${REPURPOSE_COUNT.min} to ${REPURPOSE_COUNT.max}`);
  }
  return value;
}

// A repurpose job takes pasted text or a file from POST /uploads, and snapshots the
// profile so captions fit the creator's niche and platforms.
async function buildRepurposeInput(userId, body) {
  const count = readCount(body.count);
  const hasText = body.text !== undefined;
  const hasSource = body.sourceKey !== undefined;
  if (hasText === hasSource) throw new ValidationError('Send either text or sourceKey');

  let source;
  if (hasText) {
    const text = readText(body.text, 'text', MAX_SOURCE_TEXT);
    if (!text) throw new ValidationError('text must not be empty');
    source = { text };
  } else {
    if (!isOwnKey(userId, body.sourceKey)) throw new ValidationError('sourceKey is not a valid upload');
    const fileName = body.fileName === undefined ? '' : readText(body.fileName, 'fileName', 200);
    const stored = await getStorage().stat(body.sourceKey);
    if (!stored) throw new ValidationError('The uploaded file was not found. Upload it again.');
    if (stored.size > MAX_UPLOAD_BYTES) throw new ValidationError('Files can be at most 2 MB');
    source = { source: { key: body.sourceKey, fileName, size: stored.size } };
  }

  const user = isValidObjectId(userId) ? await User.findById(userId).lean() : null;
  if (!user) throw new NotFoundError('User not found');

  return withVoice(userId, {
    count,
    niche: user.niche ?? '',
    goal: user.goal ?? '',
    platforms: user.platforms ?? [],
    ...source,
  });
}

// A review job snapshots the last 7 days of posts and logs. It is created even with no
// logs: the agents service then answers "log some results first".
async function buildReviewInput(userId) {
  const user = isValidObjectId(userId) ? await User.findById(userId).lean() : null;
  if (!user) throw new NotFoundError('User not found');

  const snapshot = await buildReviewSnapshot(userId);
  return withVoice(userId, {
    window: snapshot.window,
    niche: user.niche ?? '',
    goal: user.goal ?? '',
    platforms: user.platforms ?? [],
    posts: snapshot.posts,
  });
}

const BUILD_INPUT = { plan: buildPlanInput, repurpose: buildRepurposeInput, review: buildReviewInput };

export async function createJob(req, res) {
  const body = req.body ?? {};
  const { type } = body;

  let input;
  try {
    if (!CREATABLE_TYPES.includes(type)) {
      throw new ValidationError(`type must be one of: ${CREATABLE_TYPES.join(', ')}`);
    }
    input = await BUILD_INPUT[type](req.userId, body);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof NotFoundError) return res.status(404).json({ error: err.message });
    throw err;
  }

  const job = await Job.create({ userId: req.userId, type, input });
  // Best effort: MongoDB is the source of truth, so a Redis failure never fails the request.
  await withRedis((redis) => redis.lpush(`jobs:${type}`, job.id));

  res.status(201).location(`/jobs/${job.id}`).json({ job: publicJob(job) });
}

export async function getJob(req, res) {
  const { id } = req.params;
  // Scoped to the caller, so another user's job looks the same as a missing one.
  const job = isValidObjectId(id) ? await Job.findOne({ _id: id, userId: req.userId }) : null;

  if (!job) return res.status(404).json({ error: 'Job not found' });

  res.json({ job: publicJob(job) });
}
