import { isValidObjectId } from 'mongoose';
import { BrandVoice } from '../models/index.js';
import { CONTENT_STYLES, DEFAULT_CONTENT_STYLE } from '../models/brandVoice.model.js';
import { ValidationError, readStringList, readText } from '../utils/validate.js';

export const VOICE_LIMITS = {
  tone: 200,
  samplePhrases: { maxItems: 10, maxLength: 200 },
  wordsToAvoid: { maxItems: 30, maxLength: 50 },
};

const EMPTY = { tone: '', samplePhrases: [], wordsToAvoid: [], contentStyle: DEFAULT_CONTENT_STYLE };

function publicVoice(doc) {
  if (!doc) return { ...EMPTY, updatedAt: null };
  return {
    tone: doc.tone ?? '',
    samplePhrases: doc.samplePhrases ?? [],
    wordsToAvoid: doc.wordsToAvoid ?? [],
    contentStyle: doc.contentStyle ?? DEFAULT_CONTENT_STYLE,
    updatedAt: doc.updatedAt ?? null,
  };
}

// PUT replaces the whole voice: omitted fields become empty.
function readVoice(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Send a JSON object with tone, samplePhrases, wordsToAvoid and contentStyle');
  }
  return {
    tone: body.tone === undefined ? '' : readText(body.tone, 'tone', VOICE_LIMITS.tone),
    samplePhrases:
      body.samplePhrases === undefined
        ? []
        : readStringList(body.samplePhrases, 'samplePhrases', VOICE_LIMITS.samplePhrases),
    wordsToAvoid:
      body.wordsToAvoid === undefined
        ? []
        : readStringList(body.wordsToAvoid, 'wordsToAvoid', VOICE_LIMITS.wordsToAvoid),
    contentStyle: readContentStyle(body.contentStyle),
  };
}

function readContentStyle(value) {
  if (value === undefined) return DEFAULT_CONTENT_STYLE;
  if (!CONTENT_STYLES.includes(value)) {
    throw new ValidationError(`contentStyle must be one of: ${CONTENT_STYLES.join(', ')}`);
  }
  return value;
}

const findVoice = (userId) => (isValidObjectId(userId) ? BrandVoice.findOne({ userId }).lean() : null);

export async function getVoice(req, res) {
  res.json({ voice: publicVoice(await findVoice(req.userId)) });
}

export async function putVoice(req, res) {
  let voice;
  try {
    voice = readVoice(req.body);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    throw err;
  }

  const doc = await BrandVoice.findOneAndUpdate(
    { userId: req.userId },
    { $set: voice },
    { upsert: true, returnDocument: 'after', runValidators: true },
  );
  res.json({ voice: publicVoice(doc) });
}

/** The voice to snapshot into a job's input, or null if the user hasn't set one. */
export async function loadVoiceInput(userId) {
  const { tone, samplePhrases, wordsToAvoid, contentStyle } = publicVoice(await findVoice(userId));
  const isDefault = !tone && !samplePhrases.length && !wordsToAvoid.length && contentStyle === DEFAULT_CONTENT_STYLE;
  if (isDefault) return null;
  return { tone, samplePhrases, wordsToAvoid, contentStyle };
}
