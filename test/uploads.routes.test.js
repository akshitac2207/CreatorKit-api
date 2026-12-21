import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { S3Client } from '@aws-sdk/client-s3';
import app from '../src/app.js';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import { setStorageForTests } from '../src/storage/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

// Kept on the project drive (the system temp drive may be nearly full).
const TMP_ROOT = path.resolve('node_modules/.cache');
let dir;
let storage;
let alice;

async function registerUser(email) {
  const res = await request(app).post('/auth/register').send({ email, password: 'correct-horse', consent: true }).expect(201);
  return { auth: `Bearer ${res.body.token}`, userId: res.body.user.id };
}

const reserve = (body, auth = alice.auth) =>
  request(app).post('/uploads').set('Authorization', auth).send(body);

const send = (url, content, auth = alice.auth) =>
  request(app).put(url).set('Authorization', auth).set('Content-Type', 'text/plain').send(content);

before(async () => {
  await startTestDB();
  dir = await mkdtemp(path.join(TMP_ROOT, 'uploads-test-'));
  storage = new LocalStorage({ dir });
  setStorageForTests(storage);
});
after(async () => {
  setStorageForTests(null);
  await rm(dir, { recursive: true, force: true });
  await stopTestDB();
});
beforeEach(async () => {
  await clearTestDB();
  alice = await registerUser('alice@example.com');
});

describe('POST /uploads', () => {
  test('requires a token', async () => {
    await request(app).post('/uploads').send({ fileName: 'a.txt', size: 10 }).expect(401);
  });

  test('reserves a key under the user and returns where to send the file', async () => {
    const res = await reserve({ fileName: ' Episode 12.SRT ', size: 1234 }).expect(201);
    const { upload } = res.body;

    assert.match(upload.key, new RegExp(`^uploads/${alice.userId}/[0-9a-f-]{36}\\.srt$`));
    assert.equal(upload.fileName, 'Episode 12.SRT');
    assert.equal(upload.target, 'api');
    assert.equal(upload.method, 'PUT');
    assert.equal(upload.url, `/uploads/${path.posix.basename(upload.key)}`);
    assert.deepEqual(upload.headers, { 'Content-Type': 'application/x-subrip' });
  });

  for (const [name, body] of [
    ['a missing file name', { size: 10 }],
    ['an unsupported type', { fileName: 'talk.pdf', size: 10 }],
    ['no extension', { fileName: 'notes', size: 10 }],
    ['a missing size', { fileName: 'a.txt' }],
    ['a zero size', { fileName: 'a.txt', size: 0 }],
    ['a file over 2 MB', { fileName: 'a.txt', size: 2 * 1024 * 1024 + 1 }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await reserve(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }
});

describe('PUT /uploads/:name (local storage)', () => {
  test('stores the file under the user', async () => {
    const { upload } = (await reserve({ fileName: 'talk.txt', size: 11 }).expect(201)).body;
    await send(upload.url, 'hello world').expect(204);

    assert.equal(await readFile(path.join(dir, upload.key), 'utf8'), 'hello world');
    assert.deepEqual(await storage.stat(upload.key), { size: 11 });
  });

  test("another user's upload lands under their own folder, not the owner's", async () => {
    const { upload } = (await reserve({ fileName: 'talk.txt', size: 5 }).expect(201)).body;
    const bob = await registerUser('bob@example.com');
    await send(upload.url, 'bob!!', bob.auth).expect(204);

    assert.equal(await storage.stat(upload.key), null);
  });

  test('rejects malformed names and empty bodies', async () => {
    await send('/uploads/..%2F..%2Fescape.txt', 'x').expect(404);
    await send('/uploads/not-a-uuid.txt', 'x').expect(404);
    const { upload } = (await reserve({ fileName: 'talk.txt', size: 5 }).expect(201)).body;
    await send(upload.url, '').expect(400);
  });

  test('rejects files over 2 MB with 413', async () => {
    const { upload } = (await reserve({ fileName: 'talk.txt', size: 5 }).expect(201)).body;
    const res = await send(upload.url, 'x'.repeat(2 * 1024 * 1024 + 1));
    assert.equal(res.status, 413);
  });

  test('requires a token', async () => {
    await request(app).put('/uploads/x.txt').send('x').expect(401);
  });
});

describe('S3Storage', () => {
  const s3 = () =>
    new S3Storage({
      bucket: 'creatorkit-test',
      client: new S3Client({
        region: 'eu-west-1',
        credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
      }),
    });

  test('presigns a PUT for the key and content type', async () => {
    const upload = await s3().createUpload({ key: 'uploads/u1/a.txt', contentType: 'text/plain' });

    const url = new URL(upload.url);
    assert.equal(upload.target, 'direct');
    assert.equal(upload.method, 'PUT');
    assert.match(url.hostname, /creatorkit-test/);
    assert.match(url.pathname, /uploads\/u1\/a\.txt$/);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
    assert.deepEqual(upload.headers, { 'Content-Type': 'text/plain' });
  });

  test('stat returns the size, or null when the object is missing', async () => {
    const found = new S3Storage({ bucket: 'b', client: { send: async () => ({ ContentLength: 42 }) } });
    assert.deepEqual(await found.stat('k'), { size: 42 });

    const missing = new S3Storage({
      bucket: 'b',
      client: {
        send: async () => {
          throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
        },
      },
    });
    assert.equal(await missing.stat('k'), null);
  });

  test('S3 mode does not accept uploads through the API', async () => {
    setStorageForTests(s3());
    try {
      const res = await reserve({ fileName: 'talk.txt', size: 5 }).expect(201);
      assert.equal(res.body.upload.target, 'direct');
      await send('/uploads/00000000-0000-0000-0000-000000000000.txt', 'x').expect(404);
    } finally {
      setStorageForTests(storage);
    }
  });
});
