import { env, assertEnv } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { closeRedis } from './config/redis.js';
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

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close();
  await disconnectDB();
  await closeRedis();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
