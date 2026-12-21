import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../src/app.js';
import { CalendarEntry, Post } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function registerUser(email) {
  const res = await request(app)
    .post('/auth/register')
    .send({ email, password: 'correct-horse', consent: true })
    .expect(201);
  return { auth: `Bearer ${res.body.token}`, userId: res.body.user.id };
}

// Draft posts as the agents service writes them.
async function makePosts(userId, count = 3) {
  const jobId = new Types.ObjectId();
  return Post.insertMany(
    Array.from({ length: count }, (_, i) => ({
      userId,
      jobId,
      idea: `Idea ${i + 1}`,
      hook: `Hook ${i + 1}`,
      script: `Script ${i + 1}`,
      caption: `Caption ${i + 1}`,
      hashtags: ['#fitness'],
      thumbnailIdeas: [`Thumb ${i + 1}`, 'Watch this', 'Save it'],
      status: 'draft',
    })),
  );
}

const start = new Date('2027-01-04T09:00:00.000Z'); // a Monday
const at = (days, hours = 0) => new Date(start.getTime() + days * DAY + hours * HOUR);

let alice;
let posts;

const as = (user) => ({
  schedule: (entries) => request(app).post('/calendar').set('Authorization', user.auth).send({ entries }),
  list: (from, to) =>
    request(app)
      .get('/calendar')
      .query({ from: from.toISOString(), to: to.toISOString() })
      .set('Authorization', user.auth),
  due: () => request(app).get('/calendar/due').set('Authorization', user.auth),
  patch: (id, body) => request(app).patch(`/calendar/${id}`).set('Authorization', user.auth).send(body),
  remove: (id) => request(app).delete(`/calendar/${id}`).set('Authorization', user.auth),
});

async function scheduleWeek(user = alice, list = posts) {
  const res = await as(user)
    .schedule(
      list.map((p, i) => ({
        postId: p.id,
        scheduledAt: at(i).toISOString(),
        reminderAt: at(i, -1).toISOString(),
      })),
    )
    .expect(201);
  return res.body.entries;
}

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  alice = await registerUser('alice@example.com');
  posts = await makePosts(alice.userId);
});

describe('auth', () => {
  test('every calendar route requires a token', async () => {
    await request(app).get('/calendar').expect(401);
    await request(app).post('/calendar').expect(401);
    await request(app).get('/calendar/due').expect(401);
    await request(app).patch(`/calendar/${new Types.ObjectId()}`).expect(401);
    await request(app).delete(`/calendar/${new Types.ObjectId()}`).expect(401);
  });
});

describe('POST /calendar', () => {
  test('schedules posts, marks them scheduled and returns entries with posts', async () => {
    const entries = await scheduleWeek();

    assert.equal(entries.length, 3);
    assert.equal(entries[0].scheduledAt, at(0).toISOString());
    assert.equal(entries[0].reminderAt, at(0, -1).toISOString());
    assert.equal(entries[0].post.idea, 'Idea 1');
    assert.equal(entries[0].post.status, 'scheduled');
    assert.deepEqual(entries[0].post.thumbnailIdeas, ['Thumb 1', 'Watch this', 'Save it']);
    assert.equal(await Post.countDocuments({ status: 'scheduled' }), 3);
    assert.equal(await CalendarEntry.countDocuments({ userId: alice.userId }), 3);
  });

  test('reminderAt is optional', async () => {
    const res = await as(alice).schedule([{ postId: posts[0].id, scheduledAt: at(0) }]).expect(201);
    assert.equal(res.body.entries[0].reminderAt, null);
  });

  test('rejects scheduling a post twice', async () => {
    await scheduleWeek();
    const res = await as(alice).schedule([{ postId: posts[0].id, scheduledAt: at(5) }]);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'Some of these posts are already on your calendar');
  });

  test("cannot schedule another user's post", async () => {
    const bob = await registerUser('bob@example.com');
    await as(bob).schedule([{ postId: posts[0].id, scheduledAt: at(0) }]).expect(404);
    assert.equal(await CalendarEntry.countDocuments(), 0);
  });

  for (const [name, entries] of [
    ['missing entries', undefined],
    ['empty entries', []],
    ['an invalid postId', [{ postId: 'nope', scheduledAt: at(0) }]],
    ['an invalid date', [{ postId: 'x'.repeat(24).replace(/x/g, 'a'), scheduledAt: 'not a date' }]],
    ['a reminder after the post', [{ postId: new Types.ObjectId(), scheduledAt: at(0), reminderAt: at(0, 1) }]],
    ['the same post twice', 'dup'],
    ['more than 14 entries', 'many'],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      let body = entries;
      if (entries === 'dup') {
        body = [
          { postId: posts[0].id, scheduledAt: at(0) },
          { postId: posts[0].id, scheduledAt: at(1) },
        ];
      }
      if (entries === 'many') {
        body = Array.from({ length: 15 }, () => ({ postId: new Types.ObjectId(), scheduledAt: at(0) }));
      }
      const res = await as(alice).schedule(body);
      assert.equal(res.status, 400);
      assert.ok(res.body.error);
    });
  }
});

describe('GET /calendar', () => {
  test('lists entries in the range, sorted, scoped to the user', async () => {
    await scheduleWeek();
    const bob = await registerUser('bob@example.com');
    await scheduleWeek(bob, await makePosts(bob.userId, 1));

    const res = await as(alice).list(at(1, -9), at(3, -9)).expect(200);

    assert.deepEqual(
      res.body.entries.map((e) => e.post.idea),
      ['Idea 2', 'Idea 3'],
    );
  });

  test('requires a valid range of at most 62 days', async () => {
    await request(app).get('/calendar').set('Authorization', alice.auth).expect(400);
    await as(alice).list(at(2), at(1)).expect(400);
    await as(alice).list(at(0), at(63)).expect(400);
  });
});

describe('GET /calendar/due', () => {
  test('returns entries whose reminder has passed, skipping published posts', async () => {
    const now = Date.now();
    await as(alice)
      .schedule([
        { postId: posts[0].id, scheduledAt: new Date(now + HOUR), reminderAt: new Date(now - 60_000) },
        { postId: posts[1].id, scheduledAt: new Date(now + 2 * HOUR), reminderAt: new Date(now + HOUR) },
        { postId: posts[2].id, scheduledAt: new Date(now + HOUR), reminderAt: new Date(now - 120_000) },
      ])
      .expect(201);
    await Post.updateOne({ _id: posts[2]._id }, { status: 'published' });

    const res = await as(alice).due().expect(200);

    assert.deepEqual(
      res.body.entries.map((e) => e.post.idea),
      ['Idea 1'],
    );
  });
});

describe('PATCH /calendar/:id', () => {
  test('moves an entry and its reminder', async () => {
    const [entry] = await scheduleWeek();
    const res = await as(alice)
      .patch(entry.id, { scheduledAt: at(5), reminderAt: at(5, -24) })
      .expect(200);

    assert.equal(res.body.entry.scheduledAt, at(5).toISOString());
    assert.equal(res.body.entry.reminderAt, at(5, -24).toISOString());
  });

  test('clears a reminder with null', async () => {
    const [entry] = await scheduleWeek();
    const res = await as(alice).patch(entry.id, { reminderAt: null }).expect(200);
    assert.equal(res.body.entry.reminderAt, null);
    assert.equal((await CalendarEntry.findById(entry.id)).reminderAt, undefined);
  });

  test('edits the post text and hashtags', async () => {
    const [entry] = await scheduleWeek();
    const res = await as(alice)
      .patch(entry.id, {
        post: { hook: '  New hook ', caption: 'New caption', hashtags: ['home workout', '#Fitness', 'fitness'] },
      })
      .expect(200);

    assert.equal(res.body.entry.post.hook, 'New hook');
    assert.deepEqual(res.body.entry.post.hashtags, ['#homeworkout', '#Fitness']);
    assert.equal((await Post.findById(posts[0]._id)).caption, 'New caption');
  });

  test('marks a post published and back', async () => {
    const [entry] = await scheduleWeek();
    await as(alice).patch(entry.id, { post: { status: 'published' } }).expect(200);
    assert.equal((await Post.findById(posts[0]._id)).status, 'published');
    await as(alice).patch(entry.id, { post: { status: 'scheduled' } }).expect(200);
    assert.equal((await Post.findById(posts[0]._id)).status, 'scheduled');
  });

  test('moving a post before its reminder requires updating the reminder', async () => {
    const [entry] = await scheduleWeek();
    await as(alice).patch(entry.id, { scheduledAt: at(0, -2) }).expect(400);
    await as(alice).patch(entry.id, { scheduledAt: at(0, -2), reminderAt: null }).expect(200);
  });

  for (const [name, body] of [
    ['an empty body', {}],
    ['a draft status', { post: { status: 'draft' } }],
    ['a too-long hook', { post: { hook: 'x'.repeat(301) } }],
    ['a non-string caption', { post: { caption: 5 } }],
    ['an invalid date', { scheduledAt: 'soon' }],
  ]) {
    test(`rejects ${name} with 400`, async () => {
      const [entry] = await scheduleWeek();
      await as(alice).patch(entry.id, body).expect(400);
    });
  }

  test("returns 404 for another user's entry or a bad id", async () => {
    const [entry] = await scheduleWeek();
    const bob = await registerUser('bob@example.com');
    await as(bob).patch(entry.id, { reminderAt: null }).expect(404);
    await as(alice).patch('nope', { reminderAt: null }).expect(404);
  });
});

describe('DELETE /calendar/:id', () => {
  test('removes the entry and returns the post to draft', async () => {
    const [entry] = await scheduleWeek();
    await as(alice).remove(entry.id).expect(204);

    assert.equal(await CalendarEntry.findById(entry.id), null);
    assert.equal((await Post.findById(posts[0]._id)).status, 'draft');
    // It can be scheduled again.
    await as(alice).schedule([{ postId: posts[0].id, scheduledAt: at(3) }]).expect(201);
  });

  test('keeps a published post published', async () => {
    const [entry] = await scheduleWeek();
    await as(alice).patch(entry.id, { post: { status: 'published' } }).expect(200);
    await as(alice).remove(entry.id).expect(204);
    assert.equal((await Post.findById(posts[0]._id)).status, 'published');
  });

  test("returns 404 for another user's entry", async () => {
    const [entry] = await scheduleWeek();
    const bob = await registerUser('bob@example.com');
    await as(bob).remove(entry.id).expect(404);
    assert.ok(await CalendarEntry.findById(entry.id));
  });
});
