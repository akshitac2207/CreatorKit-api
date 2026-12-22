import { once } from 'node:events';
import { Types, isValidObjectId } from 'mongoose';
import { env } from '../config/env.js';
import { Video } from '../models/index.js';
import { getStorage } from '../storage/index.js';
import { UploadTooLargeError, verifyLocalDownload } from '../storage/local.js';

export const VIDEO_TYPES = { 'video/mp4': '.mp4', 'video/quicktime': '.mov' };
export const THUMB_TYPE = 'image/jpeg';
export const MAX_THUMB_BYTES = 500 * 1024;
// How long the GET URLs for the thumbnail and playback stay valid.
export const DOWNLOAD_SECONDS = 15 * 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const mb = (bytes) => Math.round(bytes / (1024 * 1024));

export const videoKey = (userId, videoId, contentType) => `uploads/${userId}/videos/${videoId}${VIDEO_TYPES[contentType]}`;
export const thumbKeyFor = (userId, videoId) => `uploads/${userId}/videos/${videoId}-thumb.jpg`;

class BadRequest extends Error {}

function readUploadRequest(body) {
  const { contentType, sizeBytes, durationSeconds, thumbnailType } = body ?? {};

  if (!Object.hasOwn(VIDEO_TYPES, contentType)) {
    throw new BadRequest(`contentType must be one of: ${Object.keys(VIDEO_TYPES).join(', ')}`);
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1) {
    throw new BadRequest('sizeBytes must be a positive whole number of bytes');
  }
  if (sizeBytes > env.maxVideoBytes) {
    throw new BadRequest(`Videos can be at most ${mb(env.maxVideoBytes)} MB`);
  }
  // null means the browser could not read the length; the other limits still apply.
  if (durationSeconds !== null && !(typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0)) {
    throw new BadRequest('durationSeconds must be a positive number, or null if the browser could not read it');
  }
  if (durationSeconds !== null && durationSeconds > env.maxVideoSeconds) {
    throw new BadRequest(`Videos can be at most ${env.maxVideoSeconds} seconds long`);
  }
  if (thumbnailType !== THUMB_TYPE) {
    throw new BadRequest(`thumbnailType must be ${THUMB_TYPE}`);
  }
  return { contentType, sizeBytes, durationSeconds };
}

const activeVideos = (userId) => Video.countDocuments({ userId, expiresAt: { $gt: new Date() } });

const capMessage = () =>
  `You already have ${env.maxVideosPerUser} videos. Delete one before uploading another.`;

export function publicVideo(video, urls = {}) {
  return {
    id: video.id,
    contentType: video.contentType,
    sizeBytes: video.sizeBytes,
    durationSeconds: video.durationSeconds,
    status: video.status,
    expiresAt: video.expiresAt,
    createdAt: video.createdAt,
    thumbnailUrl: urls.thumbnailUrl ?? null,
    playbackUrl: urls.playbackUrl ?? null,
  };
}

// POST /videos/upload-url: checks the limits, reserves a pending video and says where the
// browser should send the video and its thumbnail.
export async function createUploadUrl(req, res) {
  let request;
  try {
    request = readUploadRequest(req.body);
  } catch (err) {
    if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
    throw err;
  }

  if ((await activeVideos(req.userId)) >= env.maxVideosPerUser) {
    return res.status(409).json({ error: capMessage() });
  }

  const _id = new Types.ObjectId();
  const id = String(_id);
  const video = await Video.create({
    _id,
    userId: req.userId,
    key: videoKey(req.userId, id, request.contentType),
    thumbKey: thumbKeyFor(req.userId, id),
    contentType: request.contentType,
    sizeBytes: request.sizeBytes,
    durationSeconds: request.durationSeconds,
    expiresAt: new Date(Date.now() + env.videoTtlDays * DAY_MS),
  });

  // Two parallel requests can both pass the check above; the one that ends up over the cap
  // gives its reservation back.
  if ((await activeVideos(req.userId)) > env.maxVideosPerUser) {
    await Video.deleteOne({ _id });
    return res.status(409).json({ error: capMessage() });
  }

  const storage = getStorage();
  const [upload, thumbnail] = await Promise.all([
    storage.createLimitedUpload({
      key: video.key,
      contentType: video.contentType,
      maxBytes: env.maxVideoBytes,
      localUrl: `/videos/${id}/file`,
    }),
    storage.createLimitedUpload({
      key: video.thumbKey,
      contentType: THUMB_TYPE,
      maxBytes: MAX_THUMB_BYTES,
      localUrl: `/videos/${id}/thumbnail`,
    }),
  ]);

  res.status(201).location(`/videos/${id}`).json({ video: publicVideo(video), upload, thumbnail });
}

// The caller's own, unexpired video. Another user's video looks the same as a missing one.
async function findOwnVideo(req) {
  const { id } = req.params;
  if (!isValidObjectId(id)) return null;
  return Video.findOne({ _id: id, userId: req.userId, expiresAt: { $gt: new Date() } });
}

const mediaType = (req) => (req.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();

// Receives a body for the local fallback and streams it to disk within the same limits the
// presigned POST would enforce on S3.
async function receiveLocal(req, res, { pickKey, contentType, maxBytes, tooLarge }) {
  const storage = getStorage();
  if (storage.kind !== 'local') return res.status(404).json({ error: 'Not found' });

  const video = await findOwnVideo(req);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  if (video.status !== 'pending') return res.status(409).json({ error: 'This video has already been uploaded' });

  const type = contentType(video);
  if (mediaType(req) !== type) return res.status(400).json({ error: `Content-Type must be ${type}` });
  const declared = Number(req.get('Content-Length'));
  if (declared > maxBytes) {
    // Read and discard a modest oversize body first, so the client gets the 413 and not a
    // connection reset. A far larger one is not worth the bandwidth.
    if (declared <= maxBytes * 2) await once(req.resume(), 'end');
    return res.status(413).json({ error: tooLarge });
  }

  const key = pickKey(video);
  let size;
  try {
    size = await storage.writeStream(key, req, { maxBytes });
  } catch (err) {
    if (err instanceof UploadTooLargeError) return res.status(413).set('Connection', 'close').json({ error: tooLarge });
    throw err;
  }
  if (size === 0) {
    await storage.delete(key);
    return res.status(400).json({ error: 'The file is empty' });
  }
  res.status(204).end();
}

// PUT /videos/:id/file and PUT /videos/:id/thumbnail: the local stand-in for the S3 POSTs.
export const receiveVideoFile = (req, res) =>
  receiveLocal(req, res, {
    pickKey: (video) => video.key,
    contentType: (video) => video.contentType,
    maxBytes: env.maxVideoBytes,
    tooLarge: `Videos can be at most ${mb(env.maxVideoBytes)} MB`,
  });

export const receiveThumbnail = (req, res) =>
  receiveLocal(req, res, {
    pickKey: (video) => video.thumbKey,
    contentType: () => THUMB_TYPE,
    maxBytes: MAX_THUMB_BYTES,
    tooLarge: 'Thumbnails can be at most 500 KB',
  });

const MEDIA_KEY = /^uploads\/[0-9a-f]{24}\/videos\/[0-9a-f]{24}(-thumb\.jpg|\.mp4|\.mov)$/;

// GET /videos/media?key&exp&sig: serves a local file for a signed, short-lived URL. There is
// no token on this route because <video> and <img> tags cannot send one; the signature is
// the permission, and it names one key.
export async function serveLocalMedia(req, res) {
  const storage = getStorage();
  const { key, exp, sig } = req.query;
  if (storage.kind !== 'local') return res.status(404).json({ error: 'Not found' });
  // Signature first: a missing, altered or expired one is a 403 whatever the key is, so
  // nobody can probe which keys or paths exist.
  if (!verifyLocalDownload(key, exp, sig)) {
    return res.status(403).json({ error: 'This link is invalid or has expired' });
  }
  // Only keys this API signs for videos and thumbnails; the pattern leaves no room for
  // '..', slashes beyond the fixed layout, backslashes or absolute paths.
  if (!MEDIA_KEY.test(key)) return res.status(404).json({ error: 'Not found' });
  if (!(await storage.stat(key))) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'private, max-age=60');
  // The key is validated above, so a dot-folder in the configured upload dir is fine.
  res.sendFile(storage.pathFor(key), { dotfiles: 'allow' });
}

// POST /videos/:id/complete: the browser says the upload finished. Checks the stored object
// (a HEAD on S3) against the limits, then marks the video ready.
export async function completeUpload(req, res) {
  const video = await findOwnVideo(req);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  if (video.status === 'ready') return res.json({ video: publicVideo(video) });

  const storage = getStorage();
  const stored = await storage.stat(video.key);
  if (!stored) {
    return res.status(400).json({ error: 'The video file was not found. Upload it, then complete again.' });
  }
  if (stored.size < 1 || stored.size > env.maxVideoBytes) {
    // Too big (or empty) despite the upload limits: remove it and free the slot.
    await storage.delete(video.key);
    if (video.thumbKey) await storage.delete(video.thumbKey);
    await Video.deleteOne({ _id: video._id });
    return res.status(413).json({ error: `The uploaded video is too large (at most ${mb(env.maxVideoBytes)} MB). It was deleted.` });
  }

  // The thumbnail is optional: without a usable one the video is ready with no thumbnail.
  if (video.thumbKey) {
    const thumb = await storage.stat(video.thumbKey);
    if (thumb && (thumb.size < 1 || thumb.size > MAX_THUMB_BYTES)) await storage.delete(video.thumbKey);
    if (!thumb || thumb.size < 1 || thumb.size > MAX_THUMB_BYTES) video.thumbKey = null;
  }

  video.status = 'ready';
  video.sizeBytes = stored.size;
  await video.save();
  res.json({ video: publicVideo(video) });
}

// GET /videos: the caller's own videos, newest first. Ready videos carry short-lived GET URLs.
export async function listVideos(req, res) {
  const videos = await Video.find({ userId: req.userId, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 });
  const storage = getStorage();

  const items = await Promise.all(
    videos.map(async (video) => {
      if (video.status !== 'ready') return publicVideo(video);
      const [playbackUrl, thumbnailUrl] = await Promise.all([
        storage.createDownloadUrl(video.key, { seconds: DOWNLOAD_SECONDS }),
        video.thumbKey ? storage.createDownloadUrl(video.thumbKey, { seconds: DOWNLOAD_SECONDS }) : null,
      ]);
      return publicVideo(video, { playbackUrl, thumbnailUrl });
    }),
  );

  res.json({ videos: items, urlsExpireInSeconds: DOWNLOAD_SECONDS });
}

/** Deletes a video's stored files (video and thumbnail) and its document. */
export async function removeVideo(video) {
  const storage = getStorage();
  await storage.delete(video.key);
  if (video.thumbKey) await storage.delete(video.thumbKey);
  await Video.deleteOne({ _id: video._id });
}

// DELETE /videos/:id: removes the stored files, then the document, so a failed delete can be retried.
export async function deleteVideo(req, res) {
  const video = await findOwnVideo(req);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  await removeVideo(video);
  res.status(204).end();
}
