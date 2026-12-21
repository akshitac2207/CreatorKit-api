import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { User } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

const creds = { email: 'creator@example.com', password: 'correct-horse', consent: true };

before(startTestDB);
after(stopTestDB);
beforeEach(clearTestDB);

describe('POST /auth/register', () => {
  test('creates a user and returns a token', async () => {
    const res = await request(app).post('/auth/register').send(creds);

    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    assert.equal(res.body.user.email, creds.email);
    assert.ok(res.body.user.id);
    assert.equal(res.body.user.passwordHash, undefined);

    const stored = await User.findById(res.body.user.id).select('+passwordHash');
    assert.ok(stored.passwordHash);
    assert.notEqual(stored.passwordHash, creds.password);
  });

  test('rejects a duplicate email regardless of case and spacing', async () => {
    await request(app).post('/auth/register').send(creds).expect(201);
    const res = await request(app)
      .post('/auth/register')
      .send({ email: '  CREATOR@Example.com ', password: 'another-pass', consent: true });

    assert.equal(res.status, 409);
  });

  test('rejects an invalid email', async () => {
    const res = await request(app).post('/auth/register').send({ email: 'nope', password: 'long-enough' });
    assert.equal(res.status, 400);
  });

  test('rejects a short password', async () => {
    const res = await request(app).post('/auth/register').send({ email: creds.email, password: 'short' });
    assert.equal(res.status, 400);
  });

  test('requires consent=true', async () => {
    const base = { email: creds.email, password: creds.password };
    for (const body of [base, { ...base, consent: false }, { ...base, consent: 'true' }, { ...base, consent: 1 }]) {
      const res = await request(app).post('/auth/register').send(body);
      assert.equal(res.status, 400);
      assert.match(res.body.error, /accept the terms/);
    }
    assert.equal(await User.countDocuments(), 0);
  });

  test('stores consentAt and the default consentVersion "1"', async () => {
    const before = Date.now();
    const res = await request(app).post('/auth/register').send({ ...creds, consent: true }).expect(201);
    const stored = await User.findById(res.body.user.id).lean();
    assert.equal(stored.consentVersion, '1');
    assert.ok(stored.consentAt.getTime() >= before - 1000 && stored.consentAt.getTime() <= Date.now());
  });

  test('stores CONSENT_VERSION from the environment', async () => {
    process.env.CONSENT_VERSION = '2026-12';
    try {
      const res = await request(app).post('/auth/register').send({ ...creds, consent: true }).expect(201);
      assert.equal((await User.findById(res.body.user.id).lean()).consentVersion, '2026-12');
    } finally {
      delete process.env.CONSENT_VERSION;
    }
  });

  test('rejects a missing body', async () => {
    const res = await request(app).post('/auth/register');
    assert.equal(res.status, 400);
  });
});

describe('POST /auth/login', () => {
  beforeEach(async () => {
    await request(app).post('/auth/register').send(creds).expect(201);
  });

  test('returns a token for correct credentials', async () => {
    const res = await request(app).post('/auth/login').send(creds);

    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, creds.email);
    assert.equal(res.body.user.passwordHash, undefined);
    assert.equal(jwt.verify(res.body.token, 'test-secret').sub, res.body.user.id);
  });

  test('rejects a wrong password', async () => {
    const res = await request(app).post('/auth/login').send({ ...creds, password: 'wrong-password' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'Invalid email or password');
  });

  test('rejects an unknown email with the same message', async () => {
    const res = await request(app).post('/auth/login').send({ ...creds, email: 'ghost@example.com' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'Invalid email or password');
  });
});
