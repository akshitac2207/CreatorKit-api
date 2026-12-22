import { env, assertEnv } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { closeRedis } from './config/redis.js';
import { startVideoCleanup } from './jobs/videoCleanup.js';
import { startVoiceCleanup } from './jobs/voiceCleanup.js';
import './models/index.js';
import app from './app.js';

assertEnv();

try {
  await connectDB(env.mongoUri);
} catch (err) {
  console.error(`Could not connect to MongoDB: ${err.message}`);
  process.exit(1);
}

const server = app.listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port} (${env.nodeEnv})`);
});

// Expired videos: deleted now, then every 6 hours.
const stopVideoCleanup = startVideoCleanup();
// Voice clips for transcribe jobs: deleted when the job ends, or after an hour; checked every 5 minutes.
const stopVoiceCleanup = startVoiceCleanup();

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  stopVideoCleanup();
  stopVoiceCleanup();
  server.close();
  await disconnectDB();
  await closeRedis();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
