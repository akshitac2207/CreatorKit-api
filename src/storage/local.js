import { createHmac, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../config/env.js';

export const LOCAL_MEDIA_PATH = '/videos/media';

export class UploadTooLargeError extends Error {}

// The signing key is derived from JWT_SECRET with a label of its own, so a signed media URL
// is never a valid login token signature, nor the other way round. No secret, no signing.
const MEDIA_KEY_LABEL = 'creatorkit/local-media-url/v1';

function mediaSigningKey() {
  if (!env.jwtSecret) throw new Error('JWT_SECRET is required to sign media URLs');
  return createHmac('sha256', env.jwtSecret).update(MEDIA_KEY_LABEL).digest();
}

const sign = (key, exp) => createHmac('sha256', mediaSigningKey()).update(`${key}\n${exp}`).digest('hex');

/** True when sig is the signature this API gave for key until exp (seconds since epoch). */
export function verifyLocalDownload(key, exp, sig) {
  if (typeof key !== 'string' || typeof sig !== 'string' || !/^\d+$/.test(String(exp))) return false;
  if (Number(exp) * 1000 < Date.now()) return false;
  let expected;
  try {
    expected = Buffer.from(sign(key, exp));
  } catch {
    return false; // no signing secret: nothing verifies
  }
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Development stand-in for S3: files live under one folder that agents/ also reads.
// The browser uploads through the API (PUT /uploads/:name, with the user's token).
export class LocalStorage {
  constructor({ dir }) {
    this.kind = 'local';
    this.dir = path.resolve(dir);
  }

  pathFor(key) {
    const full = path.resolve(this.dir, key);
    if (!full.startsWith(this.dir + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  async createUpload({ key, contentType }) {
    return {
      target: 'api',
      method: 'PUT',
      url: `/uploads/${path.posix.basename(key)}`,
      headers: { 'Content-Type': contentType },
    };
  }

  async write(key, data) {
    const full = this.pathFor(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
  }

  async stat(key) {
    try {
      const info = await stat(this.pathFor(key));
      return info.isFile() ? { size: info.size } : null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Keys of the files under a prefix such as "uploads/<userId>/". */
  async list(prefix) {
    const dir = this.pathFor(prefix.replace(/\/$/, ''));
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter((e) => e.isFile()).map((e) => `${prefix.replace(/\/$/, '')}/${e.name}`);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  /** Deletes every file under a prefix; no error if there are none. */
  async deletePrefix(prefix) {
    await rm(this.pathFor(prefix.replace(/\/$/, '')), { recursive: true, force: true });
  }

  async delete(key) {
    await rm(this.pathFor(key), { force: true });
  }

  /** Same result shape as S3Storage.createLimitedUpload, pointing at the API's own endpoint. */
  async createLimitedUpload({ contentType, maxBytes, localUrl }) {
    return { target: 'api', method: 'PUT', url: localUrl, fields: {}, headers: { 'Content-Type': contentType }, maxBytes };
  }

  /** Streams a request body to disk; removes the partial file and throws if it passes maxBytes. */
  async writeStream(key, source, { maxBytes }) {
    const full = this.pathFor(key);
    await mkdir(path.dirname(full), { recursive: true });
    let size = 0;
    const counter = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > maxBytes) return done(new UploadTooLargeError('The file is too large'));
        done(null, chunk);
      },
    });
    try {
      await pipeline(source, counter, createWriteStream(full));
    } catch (err) {
      await rm(full, { force: true });
      throw err;
    }
    return size;
  }

  /** A short-lived signed URL the browser can load directly (a <video> tag sends no token). */
  async createDownloadUrl(key, { seconds }) {
    const exp = Math.floor(Date.now() / 1000) + seconds;
    return `${LOCAL_MEDIA_PATH}?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sign(key, exp)}`;
  }

  /** Keys of every file under a folder such as "uploads/", at any depth. */
  async listAll(prefix) {
    const base = prefix.replace(/\/$/, '');
    const keys = [];
    const walk = async (rel) => {
      let entries;
      try {
        entries = await readdir(this.pathFor(rel), { withFileTypes: true });
      } catch (err) {
        if (err.code === 'ENOENT') return;
        throw err;
      }
      for (const entry of entries) {
        const child = `${rel}/${entry.name}`;
        if (entry.isDirectory()) await walk(child);
        else keys.push(child);
      }
    };
    await walk(base);
    return keys;
  }
}
