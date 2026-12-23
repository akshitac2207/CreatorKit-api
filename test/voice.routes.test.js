import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { BrandVoice } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

async function registerUser(email) {
  const res = await request(app).post('/auth/register').send({ email, password: 'correct-horse', consent: true }).expect(201);
  return { auth: `Bearer ${res.body.token}`, userId: res.body.user.id };
}

let alice;
const get = (user = alice) => request(app).get('/profile/voice').set('Authorization', user.auth);
const put = (body, user = alice) => request(app).put('/profile/voice').set('Authorization', user.auth).send(body);

const voice = {
  tone: '  Warm, direct, a little funny ',
  samplePhrases: ['Real talk:', ' Here is the thing ', 'real talk:', ''],
  wordsToAvoid: ['hustle', 'Grind', 'HUSTLE', '  '],
};

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  alice = await registerUser('alice@example.com');
});

describe('GET /profile/voice', () => {
  test('requires a token', async () => {
    await request(app).get('/profile/voice').expect(401);
    await request(app).put('/profile/voice').send({ tone: 'x' }).expect(401);
  });

  test('returns an empty voice before one is saved', async () => {
    const res = await get().expect(200);
    assert.deepEqual(res.body.voice, { tone: '', samplePhrases: [], wordsToAvoid: [], contentStyle: 'english', updatedAt: null });
  });
});

describe('contentStyle', () => {
  const STYLES = ['english', 'hinglish', 'tenglish', 'hindi_script', 'telugu_script'];

  test('defaults to english when never saved or omitted', async () => {
    assert.equal((await get().expect(200)).body.voice.contentStyle, 'english');
    assert.equal((await put({ tone: 'Calm' }).expect(200)).body.voice.contentStyle, 'english');
  });

  for (const style of STYLES) {
    test(`accepts ${style}, returns it and stores it`, async () => {
      const res = await put({ contentStyle: style }).expect(200);
      assert.equal(res.body.voice.contentStyle, style);
      assert.equal((await get().expect(200)).body.voice.contentStyle, style);
      assert.equal((await BrandVoice.findOne({ userId: alice.userId })).contentStyle, style);
    });
  }

  test('rejects anything else with 400 and keeps the saved value', async () => {
    await put({ contentStyle: 'hinglish' }).expect(200);
    for (const bad of ['Hinglish', 'french', '', null, 5, ['english'], {}, true]) {
      const res = await put({ contentStyle: bad }).expect(400);
      assert.match(res.body.error, /contentStyle must be one of: english, hinglish, tenglish, hindi_script, telugu_script/);
    }
    assert.equal((await get().expect(200)).body.voice.contentStyle, 'hinglish');
  });

  test('a stored document without the field reads as english', async () => {
    await BrandVoice.collection.insertOne({ userId: new (await import('mongoose')).Types.ObjectId(alice.userId), tone: 'old' });
    assert.equal((await get().expect(200)).body.voice.contentStyle, 'english');
  });
});

describe('PUT /profile/voice', () => {
  test('saves a trimmed, de-duplicated voice and GET returns it', async () => {
    const res = await put(voice).expect(200);
    const expected = {
      tone: 'Warm, direct, a little funny',
      samplePhrases: ['Real talk:', 'Here is the thing'],
      wordsToAvoid: ['hustle', 'Grind'],
      contentStyle: 'english',
    };

    const { updatedAt, ...saved } = res.body.voice;
    assert.deepEqual(saved, expected);
    assert.ok(updatedAt);
    assert.deepEqual((await get().expect(200)).body.voice, res.body.voice);
    assert.equal(await BrandVoice.countDocuments({ userId: alice.userId }), 1);
  });

  test('replaces the whole voice: omitted fields are cleared', async () => {
    await put(voice).expect(200);
    const res = await put({ tone: 'Calm' }).expect(200);

    assert.equal(res.body.voice.tone, 'Calm');
    assert.deepEqual(res.body.voice.samplePhrases, []);
    assert.deepEqual(res.body.voice.wordsToAvoid, []);
    assert.equal(await BrandVoice.countDocuments(), 1);
  });

  test('an empty object clears the voice and unknown fields are ignored', async () => {
    await put(voice).expect(200);
    const res = await put({ colour: 'blue' }).expect(200);
    assert.deepEqual(
      { ...res.body.voice, updatedAt: null },
      { tone: '', samplePhrases: [], wordsToAvoid: [], contentStyle: 'english', updatedAt: null },
    );
  });

  test('accepts values at the limits', async () => {
    await put({
      tone: 'x'.repeat(200),
      samplePhrases: Array.from({ length: 10 }, (_, i) => `${i}`.padEnd(200, 'p')),
      wordsToAvoid: Array.from({ length: 30 }, (_, i) => `${i}`.padEnd(50, 'w')),
    }).expect(200);
  });

  for (const [name, body] of [
    ['an array body', [voice]],
    ['a non-string tone', { tone: 5 }],
    ['a tone over 200 characters', { tone: 'x'.repeat(201) }],
    ['samplePhrases that is not an array', { samplePhrases: 'Real talk' }],
    ['a non-string phrase', { samplePhrases: ['ok', 3] }],
    ['more than 10 phrases', { samplePhrases: Array.from({ length: 11 }, (_, i) => `p${i}`) }],
    ['a phrase over 200 characters', { samplePhrases: ['x'.repeat(201)] }],
    ['more than 30 words to avoid', { wordsToAvoid: Array.from({ length: 31 }, (_, i) => `w${i}`) }],
    ['a word to avoid over 50 characters', { wordsToAvoid: ['x'.repeat(51)] }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await put(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }

  test("users don't see each other's voice", async () => {
    await put(voice).expect(200);
    const bob = await registerUser('bob@example.com');
    assert.equal((await get(bob).expect(200)).body.voice.tone, '');
    await put({ tone: 'Bold' }, bob).expect(200);
    assert.equal((await get().expect(200)).body.voice.tone, 'Warm, direct, a little funny');
  });
});
