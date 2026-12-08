import { getStorage, keyForName, MAX_UPLOAD_BYTES, newUploadKey, UPLOAD_TYPES, uploadExtension } from '../storage/index.js';

const MAX_FILE_NAME = 200;
const allowed = Object.keys(UPLOAD_TYPES).join(', ');

// POST /uploads: reserve a key and say where the browser should send the file.
export async function createUpload(req, res) {
  const { fileName, size } = req.body ?? {};

  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > MAX_FILE_NAME) {
    return res.status(400).json({ error: `fileName must be a string of 1-${MAX_FILE_NAME} characters` });
  }
  const ext = uploadExtension(fileName.trim());
  if (!UPLOAD_TYPES[ext]) {
    return res.status(400).json({ error: `Only ${allowed} files can be uploaded` });
  }
  if (!Number.isInteger(size) || size < 1) {
    return res.status(400).json({ error: 'size must be a positive whole number of bytes' });
  }
  if (size > MAX_UPLOAD_BYTES) {
    return res.status(400).json({ error: 'Files can be at most 2 MB' });
  }

  const key = newUploadKey(req.userId, ext);
  const upload = await getStorage().createUpload({ key, contentType: UPLOAD_TYPES[ext] });
  res.status(201).json({ upload: { key, fileName: fileName.trim(), ...upload } });
}

// PUT /uploads/:name: receives the file when uploads are stored locally (no S3).
export async function receiveUpload(req, res) {
  const storage = getStorage();
  if (storage.kind !== 'local') return res.status(404).json({ error: 'Not found' });

  const key = keyForName(req.userId, req.params.name);
  if (!key) return res.status(404).json({ error: 'Not found' });
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    return res.status(400).json({ error: 'The file is empty' });
  }

  await storage.write(key, req.body);
  res.status(204).end();
}
