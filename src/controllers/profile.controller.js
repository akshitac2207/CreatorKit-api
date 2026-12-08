import { isValidObjectId } from 'mongoose';
import { User } from '../models/index.js';
import { publicUser } from '../utils/publicUser.js';
import { ValidationError, readText, readPlatforms } from '../utils/validate.js';

// Builds a Mongo update from the allowed fields only; anything else in the body is ignored.
function buildUpdate(body) {
  const $set = {};
  const $unset = {};

  for (const field of ['niche', 'goal']) {
    if (body?.[field] === undefined) continue;
    const text = readText(body[field], field);
    if (text) $set[field] = text;
    else $unset[field] = '';
  }
  if (body?.platforms !== undefined) $set.platforms = readPlatforms(body.platforms);

  if (!Object.keys($set).length && !Object.keys($unset).length) {
    throw new ValidationError('Send at least one of: niche, goal, platforms');
  }
  return { $set, $unset };
}

export async function updateProfile(req, res) {
  let update;
  try {
    update = buildUpdate(req.body);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    throw err;
  }

  const user = isValidObjectId(req.userId)
    ? await User.findByIdAndUpdate(req.userId, update, { returnDocument: 'after', runValidators: true })
    : null;

  if (!user) return res.status(404).json({ error: 'User not found' });

  res.json({ user: publicUser(user) });
}
