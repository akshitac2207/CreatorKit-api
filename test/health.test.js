import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';

test('GET /health returns ok', async () => {
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.ok(['up', 'down'].includes(res.body.db));
});

test('unknown route returns 404 JSON', async () => {
  const res = await request(app).get('/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'Not found' });
});

test('allows the local frontend origin and handles preflight requests', async () => {
  const res = await request(app)
    .options('/health')
    .set('Origin', 'http://localhost:5173')
    .set('Access-Control-Request-Method', 'GET')
    .set('Access-Control-Request-Headers', 'authorization,content-type');

  assert.equal(res.status, 204);
  assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.match(res.headers['access-control-allow-methods'], /GET/);
  assert.match(res.headers['access-control-allow-headers'], /Authorization/);
});

test('allows the local frontend origin on API responses', async () => {
  const res = await request(app)
    .get('/health')
    .set('Origin', 'http://localhost:5173');

  assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
});

test('allows the origin set in CORS_ORIGIN instead of the default', async (t) => {
  process.env.CORS_ORIGIN = 'https://app.example.com';
  t.after(() => delete process.env.CORS_ORIGIN);

  const custom = await request(app).get('/health').set('Origin', 'https://app.example.com');
  assert.equal(custom.headers['access-control-allow-origin'], 'https://app.example.com');

  const local = await request(app).get('/health').set('Origin', 'http://localhost:5173');
  assert.equal(local.headers['access-control-allow-origin'], undefined);
});

test('does not allow other origins', async () => {
  const res = await request(app)
    .get('/health')
    .set('Origin', 'http://example.com');

  assert.equal(res.headers['access-control-allow-origin'], undefined);
});
