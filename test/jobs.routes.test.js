import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../src/app.js';
import { AnalyticsLog, CalendarEntry, Job, Post, User } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';
import { setStorageForTests } from '../src/storage/index.js';
import { setRedisForTests } from '../src/config/redis.js';

process.env.JWT_SECRET = 'test-secret';
setRedisForTests(null); // these tests run without Redis, even if .env sets REDIS_URL

const profile = { niche: 'Home fitness', goal: 'Grow to 10k followers', platforms: ['tiktok', 'youtube'] };

async function registerUser(email, withProfile = true) {
  const res = await request(app)
    .post('/auth/register')
    .send({ email, password: 'correct-horse', consent: true })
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
    ['unknown type', { type: 'nope' }],
    ['missing type', {}],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const res = await createJob(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }

  test('returns 401 when the user no longer exists', async () => {
    await User.findByIdAndDelete(alice.userId);
    await createJob({ type: 'plan' }).expect(401);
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

    const expected = { ...voice, contentStyle: 'english' };
    assert.deepEqual(plan.body.job.input.voice, expected);
    assert.deepEqual(repurpose.body.job.input.voice, expected);
  });

  test('every job type snapshots contentStyle, even when it is the only thing set', async () => {
    await saveVoice({ contentStyle: 'hinglish' });
    const only = { tone: '', samplePhrases: [], wordsToAvoid: [], contentStyle: 'hinglish' };
    const plan = await createJob({ type: 'plan' }).expect(201);
    const repurpose = await createJob({ type: 'repurpose', text: 'Transcript' }).expect(201);
    const review = await createJob({ type: 'review' }).expect(201);
    for (const res of [plan, repurpose, review]) assert.deepEqual(res.body.job.input.voice, only);
  });

  test('the snapshot is a copy: changing the voice later does not change an existing job', async () => {
    await saveVoice({ contentStyle: 'tenglish' });
    const job = await createJob({ type: 'plan' }).expect(201);
    await saveVoice({ contentStyle: 'telugu_script' });
    const again = await request(app).get(`/jobs/${job.body.job.id}`).set('Authorization', alice.auth).expect(200);
    assert.equal(again.body.job.input.voice.contentStyle, 'tenglish');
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

describe('review jobs', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * DAY);
  const makePost = (userId, idea, extra = {}) =>
    Post.create({ userId, idea, hook: `Hook: ${idea}`, caption: 'c'.repeat(400), status: 'published', ...extra });
  const logFor = (post, loggedAt, views, extra = {}) =>
    AnalyticsLog.create({ userId: post.userId, postId: post._id, views, likes: 10, comments: 2, loggedAt, ...extra });

  test('snapshot the last 7 days of posts and logs, the profile and the voice', async () => {
    await request(app)
      .put('/profile/voice')
      .set('Authorization', alice.auth)
      .send({ tone: 'Warm', samplePhrases: [], wordsToAvoid: ['hustle'] })
      .expect(200);
    const logged = await makePost(alice.userId, 'Warm-up myths');
    const scheduledOnly = await makePost(alice.userId, 'Desk stretches', { status: 'scheduled' });
    const old = await makePost(alice.userId, 'Old post');
    await logFor(logged, ago(10), 50); // outside the window
    await logFor(logged, ago(3), 300, { notes: 'Slow start' });
    await logFor(logged, ago(1), 1200);
    await logFor(old, ago(9), 999);
    const scheduledAt = ago(2);
    await CalendarEntry.create({ userId: alice.userId, postId: scheduledOnly._id, scheduledAt });
    await CalendarEntry.create({ userId: alice.userId, postId: old._id, scheduledAt: ago(12) });

    const bob = await registerUser('bob@example.com');
    const bobPost = await makePost(bob.userId, 'Bob post');
    await logFor(bobPost, ago(1), 5000);

    const res = await createJob({ type: 'review' }).expect(201);
    const { input } = res.body.job;

    assert.equal(res.body.job.type, 'review');
    assert.equal(res.body.job.status, 'queued');
    assert.deepEqual([input.niche, input.goal, input.platforms], [profile.niche, profile.goal, profile.platforms]);
    assert.deepEqual(input.voice, { tone: 'Warm', samplePhrases: [], wordsToAvoid: ['hustle'], contentStyle: 'english' });
    const span = new Date(input.window.to) - new Date(input.window.from);
    assert.equal(span, 7 * DAY);

    assert.deepEqual(input.posts.map((p) => p.idea), ['Warm-up myths', 'Desk stretches']);
    const [first, second] = input.posts;
    assert.equal(first.postId, String(logged._id));
    assert.equal(first.hook, 'Hook: Warm-up myths');
    assert.equal(first.caption.length, 300);
    assert.equal(first.scheduledAt, null);
    assert.deepEqual(first.logs.map((l) => [l.views, l.likes, l.comments, l.notes]), [
      [300, 10, 2, 'Slow start'],
      [1200, 10, 2, null],
    ]);
    assert.deepEqual(second.logs, []);
    assert.equal(second.status, 'scheduled');
    assert.equal(second.scheduledAt, scheduledAt.toISOString());
  });

  test('is created with no posts when nothing was logged or scheduled this week', async () => {
    const res = await createJob({ type: 'review' }).expect(201);
    assert.deepEqual(res.body.job.input.posts, []);
    assert.equal('voice' in res.body.job.input, false);
  });

  test('works without a profile and ignores body fields', async () => {
    const carol = await registerUser('carol@example.com', false);
    const res = await createJob({ type: 'review', posts: [{ idea: 'injected' }] }, carol.auth).expect(201);
    assert.deepEqual(res.body.job.input.posts, []);
    assert.equal(res.body.job.input.niche, '');
  });

  test('keeps at most 30 posts and 10 logs per post, preferring logged posts', async () => {
    const posts = await Post.insertMany(
      Array.from({ length: 32 }, (_, i) => ({ userId: alice.userId, idea: `Post ${i}`, hook: 'h', status: 'published' })),
    );
    await AnalyticsLog.insertMany(
      Array.from({ length: 12 }, (_, i) => ({
        userId: alice.userId, postId: posts[0]._id, views: i, likes: 0, comments: 0, loggedAt: ago(5 - i * 0.1),
      })),
    );
    await CalendarEntry.insertMany(
      posts.map((p, i) => ({ userId: alice.userId, postId: p._id, scheduledAt: ago(6 - i * 0.1) })),
    );

    const { input } = (await createJob({ type: 'review' }).expect(201)).body.job;
    assert.equal(input.posts.length, 30);
    assert.equal(input.posts[0].postId, String(posts[0]._id));
    assert.deepEqual(input.posts[0].logs.map((l) => l.views), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});
