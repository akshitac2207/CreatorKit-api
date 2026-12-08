import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { env } from '../config/env.js';
import { LocalStorage } from './local.js';
import { S3Storage } from './s3.js';

// Transcripts and blog posts, as plain text or subtitles.
export const UPLOAD_TYPES = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.srt': 'application/x-subrip',
  '.vtt': 'text/vtt',
};
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

// Keys are uploads/<userId>/<uuid><ext>; the user id prefix scopes files to their owner.
const NAME_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(txt|md|srt|vtt)$/;

export const uploadExtension = (fileName) => path.extname(fileName).toLowerCase();

export const newUploadKey = (userId, ext) => `uploads/${userId}/${randomUUID()}${ext}`;

/** The key for a stored file name if it is well formed, otherwise null. */
export function keyForName(userId, name) {
  return NAME_PATTERN.test(name) ? `uploads/${userId}/${name}` : null;
}

export function isOwnKey(userId, key) {
  if (typeof key !== 'string' || !key.startsWith(`uploads/${userId}/`)) return false;
  return keyForName(userId, key.slice(`uploads/${userId}/`.length)) === key;
}

let cached;
let override = null;

export function getStorage() {
  if (override) return override;
  const config = env.s3Bucket ? `s3:${env.s3Bucket}:${env.awsRegion}` : `local:${env.uploadDir}`;
  if (cached?.config !== config) {
    const storage = env.s3Bucket
      ? new S3Storage({ bucket: env.s3Bucket, region: env.awsRegion })
      : new LocalStorage({ dir: env.uploadDir });
    cached = { config, storage };
  }
  return cached.storage;
}

/** Tests swap in a fake storage; pass null to go back to the configured one. */
export function setStorageForTests(storage) {
  override = storage;
}
