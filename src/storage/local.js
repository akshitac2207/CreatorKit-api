import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
}
