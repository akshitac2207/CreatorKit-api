import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import { LocalStorage, UploadTooLargeError, verifyLocalDownload } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';

process.env.JWT_SECRET = 'test-secret';

const TMP_ROOT = path.resolve('node_modules/.cache');
let dir;
let local;

before(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'storage-video-test-'));
  local = new LocalStorage({ dir });
});
after(() => rm(dir, { recursive: true, force: true }));

describe('LocalStorage video helpers', () => {
  test('writeStream stores a body within the limit and reports its size', async () => {
    const size = await local.writeStream('uploads/u1/videos/a.mp4', Readable.from([Buffer.alloc(600), Buffer.alloc(400)]), { maxBytes: 1000 });
    assert.equal(size, 1000);
    assert.deepEqual(await local.stat('uploads/u1/videos/a.mp4'), { size: 1000 });
  });

  test('writeStream stops at the limit and leaves no partial file', async () => {
    await assert.rejects(
      local.writeStream('uploads/u1/videos/big.mp4', Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), { maxBytes: 1000 }),
      UploadTooLargeError,
    );
    assert.equal(await local.stat('uploads/u1/videos/big.mp4'), null);
  });

  test('delete removes one file and ignores a missing one', async () => {
    await local.write('uploads/u1/videos/d.mp4', 'x');
    await local.delete('uploads/u1/videos/d.mp4');
    await local.delete('uploads/u1/videos/d.mp4');
    assert.equal(await local.stat('uploads/u1/videos/d.mp4'), null);
  });

  test('createLimitedUpload points at the given local endpoint', async () => {
    const upload = await local.createLimitedUpload({ contentType: 'video/mp4', maxBytes: 5, localUrl: '/videos/abc/file' });
    assert.deepEqual(upload, { target: 'api', method: 'PUT', url: '/videos/abc/file', fields: {}, headers: { 'Content-Type': 'video/mp4' }, maxBytes: 5 });
  });

  test('download URLs are signed, expire, and are bound to the key', async () => {
    const url = new URL(await local.createDownloadUrl('uploads/u1/videos/a.mp4', { seconds: 60 }), 'http://x');
    const [key, exp, sig] = ['key', 'exp', 'sig'].map((n) => url.searchParams.get(n));
    assert.equal(url.pathname, '/videos/media');
    assert.equal(verifyLocalDownload(key, exp, sig), true);
    assert.equal(verifyLocalDownload('uploads/u2/videos/a.mp4', exp, sig), false);
    assert.equal(verifyLocalDownload(key, Number(exp) + 1, sig), false);
    const flipped = `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`;
    assert.equal(verifyLocalDownload(key, exp, flipped), false);
    assert.equal(verifyLocalDownload(key, exp, 'short'), false);

    const expired = new URL(await local.createDownloadUrl('k', { seconds: -5 }), 'http://x');
    assert.equal(verifyLocalDownload('k', expired.searchParams.get('exp'), expired.searchParams.get('sig')), false);
  });

  test('listAll walks nested folders', async () => {
    await local.write('uploads/u9/videos/v.mp4', 'x');
    await local.write('uploads/u9/t.txt', 'x');
    assert.deepEqual((await local.listAll('uploads/')).filter((k) => k.includes('/u9/')).sort(), ['uploads/u9/t.txt', 'uploads/u9/videos/v.mp4']);
  });
});

describe('S3Storage presigned POST', () => {
  const client = new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'AKIATEST', secretAccessKey: 'secret' } });
  const s3 = new S3Storage({ bucket: 'my-bucket', client });
  const policyOf = (fields) => JSON.parse(Buffer.from(fields.Policy, 'base64').toString());

  test('limits the key, the exact Content-Type, the size and the time', async () => {
    const upload = await s3.createLimitedUpload({ key: 'uploads/u1/videos/v.mp4', contentType: 'video/mp4', maxBytes: 1234 });

    assert.equal(upload.method, 'POST');
    assert.equal(upload.target, 'direct');
    assert.match(upload.url, /my-bucket/);
    assert.equal(upload.fields.key, 'uploads/u1/videos/v.mp4');
    assert.equal(upload.fields['Content-Type'], 'video/mp4');

    const policy = policyOf(upload.fields);
    const conditions = JSON.stringify(policy.conditions);
    assert.ok(conditions.includes('["content-length-range",1,1234]'));
    assert.ok(conditions.includes('["eq","$Content-Type","video/mp4"]'));
    assert.ok(conditions.includes('{"key":"uploads/u1/videos/v.mp4"}'));
    assert.ok(conditions.includes('{"bucket":"my-bucket"}'));

    const seconds = (Date.parse(policy.expiration) - Date.now()) / 1000;
    assert.ok(seconds > 280 && seconds <= 301, `expires in ${seconds}s`);
  });

  test('createDownloadUrl returns a presigned GET that expires', async () => {
    const url = new URL(await s3.createDownloadUrl('uploads/u1/videos/v.mp4', { seconds: 600 }));
    assert.match(url.pathname, /uploads\/u1\/videos\/v\.mp4$/);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '600');
    assert.ok(url.searchParams.get('X-Amz-Signature'));
  });

  test('delete sends a DeleteObject for the key', async () => {
    const sent = [];
    const fake = new S3Storage({ bucket: 'b', client: { send: async (c) => sent.push([c.constructor.name, c.input]) } });
    await fake.delete('uploads/u1/videos/v.mp4');
    assert.deepEqual(sent, [['DeleteObjectCommand', { Bucket: 'b', Key: 'uploads/u1/videos/v.mp4' }]]);
  });
});
