import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { requireAuth } from '../src/middleware/auth.js';
import { signToken } from '../src/utils/jwt.js';

process.env.JWT_SECRET = 'test-secret';

const app = express();
app.get('/me', requireAuth, (req, res) => res.json({ userId: req.userId }));

test('rejects a request with no Authorization header', async () => {
  await request(app).get('/me').expect(401, { error: 'Unauthorized' });
});

test('rejects a non-Bearer scheme', async () => {
  await request(app).get('/me').set('Authorization', 'Basic abc').expect(401);
});

test('rejects a garbage token', async () => {
  await request(app).get('/me').set('Authorization', 'Bearer not-a-jwt').expect(401);
});

test('rejects a token signed with another secret', async () => {
  const token = jwt.sign({ sub: 'u1' }, 'other-secret');
  await request(app).get('/me').set('Authorization', `Bearer ${token}`).expect(401);
});

test('rejects an expired token', async () => {
  const token = jwt.sign({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 60 }, 'test-secret');
  await request(app).get('/me').set('Authorization', `Bearer ${token}`).expect(401);
});

test('accepts a valid token and sets req.userId', async () => {
  const token = signToken('665f1c2b8e4a3d0012345678');
  await request(app)
    .get('/me')
    .set('Authorization', `Bearer ${token}`)
    .expect(200, { userId: '665f1c2b8e4a3d0012345678' });
});
