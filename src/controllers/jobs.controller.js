import { isValidObjectId } from 'mongoose';
import { Job, User } from '../models/index.js';
import { ValidationError, readText, readPlatforms } from '../utils/validate.js';

// Types the API accepts today; 'review' arrives with Phase 4.
const CREATABLE_TYPES = ['plan', 'repurpose'];
const MAX_SOURCE_TEXT = 50_000;

class NotFoundError extends Error {}

function publicJob(job) {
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
  return input;
}

function buildRepurposeInput(body) {
  if (body.text === undefined) throw new ValidationError('text is required');
  const text = readText(body.text, 'text', MAX_SOURCE_TEXT);
  if (!text) throw new ValidationError('text must not be empty');
  return { text };
}

export async function createJob(req, res) {
  const body = req.body ?? {};
  const { type } = body;

  let input;
  try {
    if (!CREATABLE_TYPES.includes(type)) {
      throw new ValidationError(`type must be one of: ${CREATABLE_TYPES.join(', ')}`);
    }
    input = type === 'plan' ? await buildPlanInput(req.userId, body) : buildRepurposeInput(body);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof NotFoundError) return res.status(404).json({ error: err.message });
    throw err;
  }

  const job = await Job.create({ userId: req.userId, type, input });

  res.status(201).location(`/jobs/${job.id}`).json({ job: publicJob(job) });
}

export async function getJob(req, res) {
  const { id } = req.params;
  // Scoped to the caller, so another user's job looks the same as a missing one.
  const job = isValidObjectId(id) ? await Job.findOne({ _id: id, userId: req.userId }) : null;

  if (!job) return res.status(404).json({ error: 'Job not found' });

  res.json({ job: publicJob(job) });
}
