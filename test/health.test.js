import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { setRedisForTests } from '../src/config/redis.js';

setRedisForTests(null); // never reach for a real Redis from a .env file

test('GET /health returns ok', async () => {
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.ok(['up', 'down'].includes(res.body.db));
  assert.equal(res.body.redis, 'disabled');
});

test('unknown route returns 404 JSON', async () => {
  const res = await request(app).get('/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'Not found' });
});

describe('CORS', () => {
  const LIST = 'http://localhost:5173, https://app.example.com';
  let saved;
  beforeEach(() => {
    saved = process.env.CORS_ORIGIN;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = saved;
  });

  test('allows http://localhost:5173 by default', async () => {
    delete process.env.CORS_ORIGIN;
    const res = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  });

  test('allows each origin in a comma-separated list, echoing that origin', async () => {
    process.env.CORS_ORIGIN = LIST;
    for (const origin of ['http://localhost:5173', 'https://app.example.com']) {
      const res = await request(app).get('/health').set('Origin', origin);
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], origin);
      assert.match(res.headers.vary, /Origin/);
    }
  });

  test('an unlisted origin gets no CORS headers', async () => {
    process.env.CORS_ORIGIN = LIST;
    const res = await request(app).get('/health').set('Origin', 'https://evil.example.net');
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.equal(res.headers['access-control-allow-methods'], undefined);
  });

  test('never allows "*", even when it is in the list', async () => {
    process.env.CORS_ORIGIN = '*, https://app.example.com';
    const res = await request(app).get('/health').set('Origin', 'https://evil.example.net');
    assert.equal(res.headers['access-control-allow-origin'], undefined);

    process.env.CORS_ORIGIN = '*';
    const fallback = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    assert.equal(fallback.headers['access-control-allow-origin'], 'http://localhost:5173');
  });

  test('preflight from a listed origin returns 204 with the allowed methods and headers', async () => {
    process.env.CORS_ORIGIN = LIST;
    const res = await request(app)
      .options('/health')
      .set('Origin', 'https://app.example.com')
      .set('Access-Control-Request-Method', 'PATCH')
      .set('Access-Control-Request-Headers', 'authorization,content-type');

    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], 'https://app.example.com');
    assert.equal(res.headers['access-control-allow-methods'], 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    assert.equal(res.headers['access-control-allow-headers'], 'Authorization, Content-Type');
  });

  test('requests with no Origin header (curl, mobile app) are served without CORS headers', async () => {
    process.env.CORS_ORIGIN = LIST;
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  });
});
