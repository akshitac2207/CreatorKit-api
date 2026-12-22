import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import { LocalStorage, verifyLocalDownload } from '../src/storage/local.js';
import { setStorageForTests } from '../src/storage/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { registerUser } from './helpers/seed.js';
import { signToken } from '../src/utils/jwt.js';

const SECRET = 'test-secret';
process.env.JWT_SECRET = SECRET;

const TMP_ROOT = path.resolve('node_modules/.cache');
const VID = 'a'.repeat(24);
let root;
let dir;
let local;
let canary;
let alice;
let bob;

const keyFor = (user, id = VID, ext = '.mp4') => `uploads/${user.userId}/videos/${id}${ext}`;

before(async () => {
  await startTestDB();
  await mkdir(TMP_ROOT, { recursive: true });
  root = await mkdtemp(path.join(TMP_ROOT, 'media-security-'));
  dir = path.join(root, 'storage');
  await mkdir(dir);
  canary = path.join(root, 'canary.txt'); // outside the storage folder
  await writeFile(canary, 'CANARY-SECRET');
  local = new LocalStorage({ dir });
});
after(async () => {
  setStorageForTests(null);
  await rm(root, { recursive: true, force: true });
  await stopTestDB();
});
beforeEach(async () => {
  process.env.JWT_SECRET = SECRET;
  await clearTestDB();
  setStorageForTests(local);
  alice = await registerUser('alice@example.com');
  bob = await registerUser('bob@example.com');
  await local.write(keyFor(alice), 'alice-video');
  await local.write(keyFor(bob), 'bob-video');
});

const get = (url) => request(app).get(url);
const signed = (key, seconds = 60) => local.createDownloadUrl(key, { seconds });

describe('GET /videos/media never leaves the uploads folder', () => {
  const hostile = () => [
    '../canary.txt',
    '../../canary.txt',
    'uploads/../../canary.txt',
    `uploads/${alice.userId}/videos/../../../canary.txt`,
    `uploads/${alice.userId}/videos/${VID}.mp4/../../../../canary.txt`,
    '..%2F..%2Fcanary.txt', // an already-encoded slash, sent as a literal key
    '%2e%2e/%2e%2e/canary.txt',
    '%252e%252e%252fcanary.txt', // double encoded
    '..\\..\\canary.txt',
    `uploads\\${alice.userId}\\videos\\${VID}.mp4`,
    `uploads/${alice.userId}/videos/..\\..\\..\\canary.txt`,
    canary, // absolute path of the canary itself
    canary.replace(/\\/g, '/'),
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'C:/Windows/win.ini',
    '\\\\server\\share\\canary.txt',
    `uploads/${alice.userId}/videos/${VID}.mp4\0.txt`,
    `uploads/${alice.userId}/videos/${VID}.mp4 `,
    ` uploads/${alice.userId}/videos/${VID}.mp4`,
    `uploads/${alice.userId}/videos/${VID.toUpperCase()}.mp4`,
    `uploads/${alice.userId}/videos//${VID}.mp4`,
    `uploads/${alice.userId}/${VID}.mp4`,
    `uploads/${alice.userId}/videos/${VID}.txt`,
    `uploads/${alice.userId}`,
    'uploads/',
    '',
  ];

  test('even with a valid signature for the key, nothing hostile is served (404)', async () => {
    for (const key of hostile()) {
      const res = await get(await signed(key));
      assert.equal(res.status, 404, JSON.stringify(key));
      assert.equal(res.text.includes('CANARY'), false, JSON.stringify(key));
    }
  });

  test('with no valid signature the same keys are refused (403)', async () => {
    for (const key of hostile()) {
      const url = `/videos/media?key=${encodeURIComponent(key)}&exp=${Math.floor(Date.now() / 1000) + 60}&sig=${'0'.repeat(64)}`;
      const res = await get(url);
      assert.equal(res.status, 403, JSON.stringify(key));
      assert.equal(res.text.includes('CANARY'), false);
    }
  });

  test('raw encoded slashes and dots in the query are refused too', async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    for (const raw of ['..%2F..%2Fcanary.txt', '%2e%2e%2f%2e%2e%2fcanary.txt', 'uploads%2F..%2F..%2Fcanary.txt', '%5C..%5Ccanary.txt', '%2Fetc%2Fpasswd']) {
      const res = await get(`/videos/media?key=${raw}&exp=${exp}&sig=${'a'.repeat(64)}`);
      assert.equal(res.status, 403, raw);
      assert.equal(res.text.includes('CANARY'), false);
    }
  });

  test('a repeated key parameter is not accepted', async () => {
    const url = await signed(keyFor(alice));
    const res = await get(`${url}&key=${encodeURIComponent(canary)}`);
    assert.ok([403, 404].includes(res.status));
    assert.equal(res.text.includes('CANARY'), false);
  });

  test('the folder itself and its files are only reachable through video keys', async () => {
    await local.write(`uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`, 'TRANSCRIPT');
    const res = await get(await signed(`uploads/${alice.userId}/11111111-1111-1111-1111-111111111111.txt`));
    assert.equal(res.status, 404);
    assert.equal(res.text.includes('TRANSCRIPT'), false);
  });

  test('LocalStorage.pathFor itself refuses anything that resolves outside the folder', () => {
    for (const key of ['../canary.txt', 'uploads/../../canary.txt', canary, '/etc/passwd', 'C:\\Windows\\win.ini', '..\\canary.txt', `${dir}-evil/x`]) {
      let resolved;
      try {
        resolved = local.pathFor(key);
      } catch (err) {
        assert.match(err.message, /Invalid storage key/, key);
        continue;
      }
      // A backslash is an ordinary file-name character on some systems; it must still stay inside.
      assert.ok(resolved.startsWith(path.resolve(dir) + path.sep), `${key} resolved to ${resolved}`);
    }
    assert.ok(local.pathFor(keyFor(alice)).startsWith(path.resolve(dir) + path.sep));
  });
});

describe('GET /videos/media and other users\' files', () => {
  test('serves a user\'s own file with a signature for exactly that key', async () => {
    const res = await get(await signed(keyFor(alice))).expect(200);
    assert.equal(res.body.toString(), 'alice-video');
  });

  test("a signature for alice's key cannot be moved to bob's key", async () => {
    const url = new URL(await signed(keyFor(alice)), 'http://x');
    url.searchParams.set('key', keyFor(bob));
    const res = await get(url.pathname + url.search);
    assert.equal(res.status, 403);
    assert.equal(res.text.includes('bob-video'), false);
  });

  test("bob's file cannot be reached with alice's token, an unsigned URL or a guessed signature", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const base = `/videos/media?key=${encodeURIComponent(keyFor(bob))}&exp=${exp}`;
    assert.equal((await get(base).set('Authorization', alice.auth)).status, 403);
    assert.equal((await get(`${base}&sig=${'0'.repeat(64)}`).set('Authorization', alice.auth)).status, 403);
  });

  test("GET /videos only ever signs the caller's own keys", async () => {
    const { Video } = await import('../src/models/index.js');
    for (const user of [alice, bob]) {
      await Video.create({
        _id: VID.replace(/a/g, user === alice ? 'a' : 'b'),
        userId: user.userId,
        key: keyFor(user, user === alice ? VID : 'b'.repeat(24)),
        thumbKey: null,
        contentType: 'video/mp4',
        sizeBytes: 1,
        status: 'ready',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    }
    const res = await request(app).get('/videos').set('Authorization', alice.auth).expect(200);
    assert.equal(res.body.videos.length, 1);
    assert.ok(decodeURIComponent(res.body.videos[0].playbackUrl).includes(`uploads/${alice.userId}/`));
    assert.equal(decodeURIComponent(res.body.videos[0].playbackUrl).includes(bob.userId), false);
  });
});

describe('GET /videos/media signatures', () => {
  test('an expired signature is 403', async () => {
    const res = await get(await signed(keyFor(alice), -1));
    assert.equal(res.status, 403);
    assert.match(res.body.error, /invalid or has expired/);
  });

  test('a URL stops working when its time runs out', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const url = await signed(keyFor(alice), 30);
    await get(url).expect(200);
    t.mock.timers.tick(29_000);
    await get(url).expect(200);
    t.mock.timers.tick(2_000);
    await get(url).expect(403);
  });

  test('any altered part of the URL is 403', async () => {
    const url = new URL(await signed(keyFor(alice)), 'http://x');
    const [key, exp, sig] = ['key', 'exp', 'sig'].map((n) => url.searchParams.get(n));
    const flip = (s) => `${s.slice(0, -1)}${s.endsWith('0') ? '1' : '0'}`;
    const variants = {
      key: `uploads/${alice.userId}/videos/${'c'.repeat(24)}.mp4`,
      'exp +1': [key, String(Number(exp) + 1), sig],
      'exp far future': [key, String(Number(exp) + 10 ** 9), sig],
      'sig last char': [key, exp, flip(sig)],
      'sig first char': [key, exp, `${sig[0] === '0' ? '1' : '0'}${sig.slice(1)}`],
      'sig upper-cased': [key, exp, sig.toUpperCase()],
      'sig truncated': [key, exp, sig.slice(0, -2)],
      'sig extended': [key, exp, `${sig}00`],
      'sig empty': [key, exp, ''],
      'exp empty': [key, '', sig],
      'exp not a number': [key, '9e9', sig],
      'exp negative': [key, '-1', sig],
    };
    for (const [name, value] of Object.entries(variants)) {
      const [k, e, s] = Array.isArray(value) ? value : [value, exp, sig];
      const res = await get(`/videos/media?key=${encodeURIComponent(k)}&exp=${e}&sig=${s}`);
      assert.equal(res.status, 403, name);
    }
  });

  test('a missing parameter is 403', async () => {
    const url = new URL(await signed(keyFor(alice)), 'http://x');
    for (const drop of ['key', 'exp', 'sig']) {
      const copy = new URL(url);
      copy.searchParams.delete(drop);
      assert.equal((await get(copy.pathname + copy.search)).status, 403, drop);
    }
    assert.equal((await get('/videos/media')).status, 403);
  });
});

describe('the media signing secret', () => {
  const sigOf = async (key) => new URL(await signed(key), 'http://x').searchParams.get('sig');

  test('is not JWT_SECRET itself: a signature made with the raw JWT secret is refused', async () => {
    const key = keyFor(alice);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const naive = createHmac('sha256', SECRET).update(`${key}\n${exp}`).digest('hex');
    assert.notEqual(await sigOf(key), naive);
    assert.equal((await get(`/videos/media?key=${encodeURIComponent(key)}&exp=${exp}&sig=${naive}`)).status, 403);
    assert.equal(verifyLocalDownload(key, exp, naive), false);
  });

  test('is derived with a distinct label, and is stable for the same secret', async () => {
    const key = keyFor(alice);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const derived = createHmac('sha256', SECRET).update('creatorkit/local-media-url/v1').digest();
    const expected = createHmac('sha256', derived).update(`${key}\n${exp}`).digest('hex');
    assert.equal(verifyLocalDownload(key, exp, expected), true);
    assert.equal(verifyLocalDownload(key, exp, expected), true);
  });

  test('a login token cannot be used as a media signature', async () => {
    const token = signToken(alice.userId);
    const signature = token.split('.')[2];
    const exp = Math.floor(Date.now() / 1000) + 60;
    for (const sig of [signature, token, Buffer.from(signature, 'base64url').toString('hex')]) {
      const res = await get(`/videos/media?key=${encodeURIComponent(keyFor(alice))}&exp=${exp}&sig=${encodeURIComponent(sig)}`);
      assert.equal(res.status, 403);
    }
  });

  test('changing JWT_SECRET invalidates URLs signed before', async () => {
    const url = await signed(keyFor(alice));
    await get(url).expect(200);
    process.env.JWT_SECRET = 'a-different-secret';
    await get(url).expect(403);
  });

  test('with no secret, nothing is signed and nothing verifies', async () => {
    const url = await signed(keyFor(alice));
    const parsed = new URL(url, 'http://x');
    delete process.env.JWT_SECRET;
    await assert.rejects(local.createDownloadUrl(keyFor(alice), { seconds: 60 }), /JWT_SECRET is required/);
    assert.equal(verifyLocalDownload(keyFor(alice), parsed.searchParams.get('exp'), parsed.searchParams.get('sig')), false);
    assert.equal((await get(url)).status, 403);
  });
});
