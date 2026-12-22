import { once } from 'node:events';
import { Types } from 'mongoose';
import busboy from 'busboy';
import { withRedis } from '../config/redis.js';
import { Job } from '../models/index.js';
import { getStorage } from '../storage/index.js';
import { publicJob } from './jobs.controller.js';

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const TRANSCRIBE_STYLES = ['roman', 'native', 'english'];
// The extension is ours, chosen from the type, never taken from the client's file name.
export const AUDIO_TYPES = { 'audio/webm': '.webm', 'audio/mp4': '.mp4', 'audio/ogg': '.ogg', 'audio/wav': '.wav' };
// Room for the multipart framing and the style field around a 5 MB file.
const OVERHEAD_BYTES = 64 * 1024;

/** uploads/<userId>/voice/<24 hex>.<ext>: the id is an ObjectId, so the key also tells its age. */
export const VOICE_KEY = /^uploads\/[0-9a-f]{24}\/voice\/([0-9a-f]{24})\.(?:webm|mp4|ogg|wav)$/;

class BadRequest extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// The client names the type, so check the first bytes actually look like that container.
function looksLike(type, b) {
  const text = (from, to) => b.subarray(from, to).toString('latin1');
  switch (type) {
    case 'audio/webm': return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case 'audio/mp4': return text(4, 8) === 'ftyp';
    case 'audio/ogg': return text(0, 4) === 'OggS';
    case 'audio/wav': return text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE';
    default: return false;
  }
}

// Reads one file field named "audio" and the "style" field, keeping the file in memory (5 MB at most).
function parseUpload(req) {
  return new Promise((resolve, reject) => {
    let parser;
    try {
      parser = busboy({
        headers: req.headers,
        // One byte more than allowed, so exactly 5 MB passes and 5 MB + 1 is caught below.
        limits: { fileSize: MAX_AUDIO_BYTES + 1, files: 1, fields: 4, fieldSize: 100, parts: 6 },
      });
    } catch {
      return reject(new BadRequest('Send the audio as multipart/form-data'));
    }

    const out = { style: undefined, file: null };
    let failure = null;
    const fail = (err) => {
      failure ??= err;
    };

    parser.on('field', (name, value, info) => {
      if (info.valueTruncated) return fail(new BadRequest(`${name} is too long`));
      if (name === 'style') out.style = value;
    });
    parser.on('file', (name, stream, info) => {
      if (name !== 'audio') {
        fail(new BadRequest('Send the file in a field named audio'));
        return stream.resume();
      }
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        const data = Buffer.concat(chunks);
        if (data.length > MAX_AUDIO_BYTES) return fail(new BadRequest('Audio can be at most 5 MB', 413));
        out.file = { type: info.mimeType.toLowerCase(), data };
      });
    });
    parser.on('filesLimit', () => fail(new BadRequest('Send one audio file')));
    parser.on('partsLimit', () => fail(new BadRequest('Too many form fields')));
    parser.on('fieldsLimit', () => fail(new BadRequest('Too many form fields')));
    parser.on('error', (err) => reject(new BadRequest(`Could not read the upload: ${err.message}`)));
    parser.on('close', () => (failure ? reject(failure) : resolve(out)));

    req.on('error', reject);
    req.pipe(parser);
  });
}

// POST /voice/transcribe: stores the clip under uploads/<userId>/voice/ and queues a "transcribe"
// job for the agents service. The clip is deleted when the job is done or failed, or after an hour
// (jobs/voiceCleanup.js).
export async function transcribeVoice(req, res) {
  const declared = Number(req.get('content-length'));
  if (declared > MAX_AUDIO_BYTES + OVERHEAD_BYTES) {
    // Read and discard a modest oversize body first, so the client gets the 413 and not a reset.
    if (declared <= MAX_AUDIO_BYTES * 2) await once(req.resume(), 'end');
    return res.status(413).set('Connection', 'close').json({ error: 'Audio can be at most 5 MB' });
  }

  let upload;
  try {
    upload = await parseUpload(req);
  } catch (err) {
    if (err instanceof BadRequest) return res.status(err.status).json({ error: err.message });
    throw err;
  }

  const { style, file } = upload;
  if (!TRANSCRIBE_STYLES.includes(style)) {
    return res.status(400).json({ error: `style must be one of: ${TRANSCRIBE_STYLES.join(', ')}` });
  }
  if (!file) return res.status(400).json({ error: 'Send the audio in a field named audio' });
  if (!Object.hasOwn(AUDIO_TYPES, file.type)) {
    return res.status(400).json({ error: `Audio must be one of: ${Object.keys(AUDIO_TYPES).join(', ')}` });
  }
  if (!file.data.length) return res.status(400).json({ error: 'The audio file is empty' });
  if (!looksLike(file.type, file.data)) {
    return res.status(400).json({ error: `The file is not valid ${file.type} audio` });
  }

  const audioKey = `uploads/${req.userId}/voice/${new Types.ObjectId().toHexString()}${AUDIO_TYPES[file.type]}`;
  const storage = getStorage();
  await storage.write(audioKey, file.data, file.type);

  let job;
  try {
    job = await Job.create({ userId: req.userId, type: 'transcribe', input: { audioKey, style } });
  } catch (err) {
    await storage.delete(audioKey).catch(() => {}); // no job will ever clean this one up
    throw err;
  }
  await withRedis((redis) => redis.lpush('jobs:transcribe', job.id));

  res.status(201).location(`/jobs/${job.id}`).json({ job: publicJob(job) });
}
