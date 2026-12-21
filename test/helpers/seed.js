import request from 'supertest';
import app from '../../src/app.js';
import { AnalyticsLog, BrandVoice, CalendarEntry, Job, Post } from '../../src/models/index.js';

export async function registerUser(email, password = 'correct-horse') {
  const res = await request(app).post('/auth/register').send({ email, password, consent: true }).expect(201);
  return { auth: `Bearer ${res.body.token}`, userId: res.body.user.id, email, password };
}

/** One of every kind of record the API stores for a user. */
export async function seedUserData(userId, tag) {
  const voice = await BrandVoice.create({ userId, tone: `warm ${tag}`, samplePhrases: ['hi'], wordsToAvoid: ['x'] });
  const job = await Job.create({ userId, type: 'plan', input: { niche: tag } });
  const post = await Post.create({ userId, jobId: job._id, idea: `idea ${tag}`, hook: 'h', status: 'published' });
  const entry = await CalendarEntry.create({ userId, postId: post._id, scheduledAt: new Date('2030-01-01') });
  const log = await AnalyticsLog.create({
    userId,
    postId: post._id,
    views: 10,
    likes: 2,
    comments: 1,
    notes: `notes ${tag}`,
    loggedAt: new Date('2030-01-02'),
  });
  return { voice, job, post, entry, log };
}

export async function countUserRecords(userId) {
  const where = { userId };
  return {
    voice: await BrandVoice.countDocuments(where),
    jobs: await Job.countDocuments(where),
    posts: await Post.countDocuments(where),
    entries: await CalendarEntry.countDocuments(where),
    logs: await AnalyticsLog.countDocuments(where),
  };
}
