import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../src/app.js';
import { Job, User } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { setStorageForTests } from '../src/storage/index.js';

process.env.JWT_SECRET = 'test-secret';

const profile = { niche: 'Home fitness', goal: 'Grow to 10k followers', platforms: ['tiktok', 'youtube'] };

async function registerUser(email, withProfile = true) {
  const res = await request(app)
    .post('/auth/register')
    .send({ email, password: 'correct-horse' })
    .expect(201);
  const auth = `Bearer ${res.body.token}`;
  if (withProfile) {
    await request(app).put('/profile').set('Authorization', auth).send(profile).expect(200);
  }
  return { auth, userId: res.body.user.id };
}

let alice;

const createJob = (body, auth = alice.auth) =>
  request(app).post('/jobs').set('Authorization', auth).send(body);

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  alice = await registerUser('alice@example.com');
});

describe('POST /jobs', () => {
  test('requires a token', async () => {
    await request(app).post('/jobs').send({ type: 'plan' }).expect(401);
  });

  test('creates a queued plan job from the profile', async () => {
    const res = await createJob({ type: 'plan' });

    assert.equal(res.status, 201);
    assert.equal(res.body.job.status, 'queued');
    assert.equal(res.body.job.type, 'plan');
    assert.deepEqual(res.body.job.input, profile);
    assert.equal(res.body.job.result, null);
    assert.equal(res.body.job.progress, null);
    assert.equal(res.headers.location, `/jobs/${res.body.job.id}`);

    const stored = await Job.findById(res.body.job.id).lean();
    assert.equal(String(stored.userId), alice.userId);
    assert.equal(stored.status, 'queued');
  });

  test('body values override the profile for that job only', async () => {
    const res = await createJob({ type: 'plan', niche: 'Desk stretches', platforms: ['Instagram'] });

    assert.equal(res.status, 201);
    assert.equal(res.body.job.input.niche, 'Desk stretches');
    assert.equal(res.body.job.input.goal, profile.goal);
    assert.deepEqual(res.body.job.input.platforms, ['instagram']);

    const user = await User.findById(alice.userId).lean();
    assert.equal(user.niche, profile.niche);
  });

  test('rejects a plan job when the profile has no niche or goal', async () => {
    const bob = await registerUser('bob@example.com', false);
    const res = await createJob({ type: 'plan' }, bob.auth);

    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Set a niche and goal in your profile first');
  });

  test('rejects invalid plan overrides', async () => {
    await createJob({ type: 'plan', platforms: 'tiktok' }).expect(400);
  });

  test('creates a queued repurpose job with trimmed text, 5 posts and the profile', async () => {
    const res = await createJob({ type: 'repurpose', text: '  My long transcript...  ' });

    assert.equal(res.status, 201);
    assert.equal(res.body.job.status, 'queued');
    assert.deepEqual(res.body.job.input, { count: 5, ...profile, text: 'My long transcript...' });
  });

  test('a repurpose job takes a post count from 3 to 10', async () => {
    const res = await createJob({ type: 'repurpose', text: 'Transcript', count: 8 }).expect(201);
    assert.equal(res.body.job.input.count, 8);
  });

  describe('from an upload', () => {
    const files = new Map();
    const fakeStorage = { kind: 'fake', stat: async (key) => files.get(key) ?? null };
    before(() => setStorageForTests(fakeStorage));
    after(() => setStorageForTests(null));

    const keyFor = (userId) => `uploads/${userId}/0b6c6c0e-6f5e-4c58-9a51-6c1f4d0a9e11.srt`;

    test('records the stored file', async () => {
      files.set(keyFor(alice.userId), { size: 1234 });
      const res = await createJob({
        type: 'repurpose',
        sourceKey: keyFor(alice.userId),
        fileName: 'Episode 12.srt',
      }).expect(201);

      assert.deepEqual(res.body.job.input, {
        count: 5,
        ...profile,
        source: { key: keyFor(alice.userId), fileName: 'Episode 12.srt', size: 1234 },
      });
    });

    test('rejects a missing upload, an oversized one, or another user\'s key', async () => {
      const missing = await createJob({ type: 'repurpose', sourceKey: keyFor(alice.userId) });
      assert.equal(missing.status, 400);
      assert.match(missing.body.error, /Upload it again/);

      files.set(keyFor(alice.userId), { size: 3 * 1024 * 1024 });
      await createJob({ type: 'repurpose', sourceKey: keyFor(alice.userId) }).expect(400);

      const otherKey = keyFor(new Types.ObjectId().toString());
      files.set(otherKey, { size: 10 });
      await createJob({ type: 'repurpose', sourceKey: otherKey }).expect(400);
      await createJob({ type: 'repurpose', sourceKey: `uploads/${alice.userId}/../x.txt` }).expect(400);
    });
  });

  test('accepts repurpose text at the 50,000-character limit', async () => {
    await createJob({ type: 'repurpose', text: 'é'.repeat(50_000) }).expect(201);
  });

  for (const [name, body] of [
    ['missing text', { type: 'repurpose' }],
    ['both text and a file', { type: 'repurpose', text: 'hi', sourceKey: 'uploads/x/y.txt' }],
    ['a count below 3', { type: 'repurpose', text: 'hi', count: 2 }],
    ['a count above 10', { type: 'repurpose', text: 'hi', count: 11 }],
    ['a fractional count', { type: 'repurpose', text: 'hi', count: 4.5 }],
    ['empty text', { type: 'repurpose', text: '   ' }],
    ['non-string text', { type: 'repurpose', text: 42 }],
    ['over-long text', { type: 'repurpose', text: 'x'.repeat(50_001) }],
    ['review type', { type: 'review' }],
    ['unknown type', { type: 'nope' }],
    ['missing type', {}],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await createJob(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }

  test('returns 404 when the user no longer exists', async () => {
    await User.findByIdAndDelete(alice.userId);
    await createJob({ type: 'plan' }).expect(404);
  });
});

describe('brand voice in job input', () => {
  const voice = { tone: 'Warm', samplePhrases: ['Real talk:'], wordsToAvoid: ['hustle'] };
  const saveVoice = (body) =>
    request(app).put('/profile/voice').set('Authorization', alice.auth).send(body).expect(200);

  test('plan and repurpose jobs snapshot the saved voice', async () => {
    await saveVoice(voice);
    const plan = await createJob({ type: 'plan' }).expect(201);
    const repurpose = await createJob({ type: 'repurpose', text: 'Transcript' }).expect(201);

    assert.deepEqual(plan.body.job.input.voice, voice);
    assert.deepEqual(repurpose.body.job.input.voice, voice);
  });

  test('jobs have no voice when none is set or it is empty', async () => {
    const before = await createJob({ type: 'plan' }).expect(201);
    assert.equal('voice' in before.body.job.input, false);

    await saveVoice({});
    const after = await createJob({ type: 'repurpose', text: 'Transcript' }).expect(201);
    assert.equal('voice' in after.body.job.input, false);
  });
});

describe('GET /jobs/:id', () => {
  test('returns the job to its owner', async () => {
    const created = await createJob({ type: 'plan' }).expect(201);
    const res = await request(app)
      .get(`/jobs/${created.body.job.id}`)
      .set('Authorization', alice.auth)
      .expect(200);

    assert.deepEqual(res.body.job, created.body.job);
  });

  test('includes progress written by the agents service', async () => {
    const created = await createJob({ type: 'plan' }).expect(201);
    const progress = { step: 'script-writer', completed: ['trend-scout'] };
    await Job.updateOne({ _id: created.body.job.id }, { status: 'running', progress });

    const res = await request(app)
      .get(`/jobs/${created.body.job.id}`)
      .set('Authorization', alice.auth)
      .expect(200);

    assert.equal(res.body.job.status, 'running');
    assert.deepEqual(res.body.job.progress, progress);
  });

  test("returns 404 for another user's job", async () => {
    const created = await createJob({ type: 'plan' }).expect(201);
    const bob = await registerUser('bob@example.com');

    await request(app).get(`/jobs/${created.body.job.id}`).set('Authorization', bob.auth).expect(404);
  });

  test('returns 404 for a malformed or unknown id', async () => {
    await request(app).get('/jobs/not-an-id').set('Authorization', alice.auth).expect(404);
    await request(app).get(`/jobs/${new Types.ObjectId()}`).set('Authorization', alice.auth).expect(404);
  });

  test('requires a token', async () => {
    await request(app).get(`/jobs/${new Types.ObjectId()}`).expect(401);
  });
});
