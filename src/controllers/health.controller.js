import mongoose from 'mongoose';
import { redisStatus } from '../config/redis.js';

export async function getHealth(req, res) {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'up' : 'down',
    redis: await redisStatus(),
    uptime: process.uptime(),
  });
}
