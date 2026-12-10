import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { User, Job, Post, CalendarEntry, AnalyticsLog } from '../src/models/index.js';

const id = () => new Types.ObjectId();

// Returns the validation errors map, or null if the document is valid.
async function errorsOf(doc) {
  try {
    await doc.validate();
    return null;
  } catch (err) {
    return err.errors;
  }
}

test('collection names match PLAN.md', () => {
  assert.equal(User.collection.collectionName, 'users');
  assert.equal(Job.collection.collectionName, 'jobs');
  assert.equal(Post.collection.collectionName, 'posts');
  assert.equal(CalendarEntry.collection.collectionName, 'calendarEntries');
});

test('User requires email and passwordHash, normalises email', async () => {
  const errors = await errorsOf(new User({}));
  assert.ok(errors.email);
  assert.ok(errors.passwordHash);

  const user = new User({ email: '  Me@Example.COM ', passwordHash: 'x' });
  assert.equal(await errorsOf(user), null);
  assert.equal(user.email, 'me@example.com');
});

test('Job requires userId, type and input; defaults to queued', async () => {
  const errors = await errorsOf(new Job({}));
  assert.ok(errors.userId);
  assert.ok(errors.type);
  assert.ok(errors.input);

  const job = new Job({ userId: id(), type: 'plan', input: { niche: 'fitness' } });
  assert.equal(await errorsOf(job), null);
  assert.equal(job.status, 'queued');
  assert.equal(job.result, null);
});

test('Job rejects unknown type and status', async () => {
  const errors = await errorsOf(new Job({ userId: id(), type: 'nope', status: 'nope', input: {} }));
  assert.ok(errors.type);
  assert.ok(errors.status);
});

test('Post requires userId, defaults to draft, rejects bad status', async () => {
  assert.ok((await errorsOf(new Post({}))).userId);

  const post = new Post({ userId: id(), hook: 'Stop scrolling' });
  assert.equal(await errorsOf(post), null);
  assert.equal(post.status, 'draft');
  assert.deepEqual([...post.thumbnailIdeas], []);

  assert.ok((await errorsOf(new Post({ userId: id(), status: 'nope' }))).status);
});

test('CalendarEntry requires userId, postId and scheduledAt', async () => {
  const errors = await errorsOf(new CalendarEntry({}));
  assert.ok(errors.userId);
  assert.ok(errors.postId);
  assert.ok(errors.scheduledAt);

  const entry = new CalendarEntry({ userId: id(), postId: id(), scheduledAt: new Date() });
  assert.equal(await errorsOf(entry), null);
});

test('AnalyticsLog requires ids and whole, non-negative counts; loggedAt defaults to now', async () => {
  assert.equal(AnalyticsLog.collection.collectionName, 'analyticsLogs');
  const errors = await errorsOf(new AnalyticsLog({}));
  for (const field of ['userId', 'postId', 'views', 'likes', 'comments']) assert.ok(errors[field], field);

  const log = new AnalyticsLog({ userId: id(), postId: id(), views: 10, likes: 2, comments: 0 });
  assert.equal(await errorsOf(log), null);
  assert.ok(log.loggedAt instanceof Date);

  const bad = await errorsOf(new AnalyticsLog({ userId: id(), postId: id(), views: -1, likes: 1.5, comments: 0 }));
  assert.ok(bad.views);
  assert.ok(bad.likes);
});
