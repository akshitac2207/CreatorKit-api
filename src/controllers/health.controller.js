import mongoose from 'mongoose';

export function getHealth(req, res) {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'up' : 'down',
    uptime: process.uptime(),
  });
}
