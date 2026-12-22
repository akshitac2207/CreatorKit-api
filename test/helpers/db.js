import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User, Job, Post, CalendarEntry, Video } from '../../src/models/index.js';
import { setRedisForTests } from '../../src/config/redis.js';

// Keep test DB files next to the project (gitignored) rather than in the OS temp dir,
// which may be on a nearly full system drive; mongod refuses index builds under 500 MB free.
const DATA_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../node_modules/.cache/mongodb-memory-server/data',
);

let server;
let dbPath;

export async function startTestDB() {
  // Tests register users freely; invite tests turn this back on for themselves.
  process.env.REQUIRE_INVITE = 'false';
  // No real Redis from a .env file; tests that want one pass a fake.
  setRedisForTests(null);
  await mkdir(DATA_ROOT, { recursive: true });
  dbPath = await mkdtemp(path.join(DATA_ROOT, 'run-'));
  server = await MongoMemoryServer.create({ instance: { dbPath } });
  await mongoose.connect(server.getUri());
  // Build indexes (e.g. unique email) before tests run.
  await Promise.all([User.init(), Job.init(), Post.init(), CalendarEntry.init(), Video.init()]);
}

export async function clearTestDB() {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

export async function stopTestDB() {
  await mongoose.disconnect();
  await server?.stop();
  if (dbPath) await rm(dbPath, { recursive: true, force: true });
}
