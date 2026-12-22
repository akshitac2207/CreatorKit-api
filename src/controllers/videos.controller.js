import { Types } from 'mongoose';
import { env } from '../config/env.js';
import { Video } from '../models/index.js';
import { getStorage } from '../storage/index.js';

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
