import { describe, test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import { InviteCode, User } from '../src/models/index.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

process.env.JWT_SECRET = 'test-secret';

const register = (n, extra = {}) =>
  request(app)
    .post('/auth/register')
    .send({ email: `user${n}@example.com`, password: 'correct-horse', consent: true, ...extra });

before(startTestDB);
after(stopTestDB);
beforeEach(async () => {
  await clearTestDB();
  process.env.REQUIRE_INVITE = 'true';
});
afterEach(() => {
  process.env.REQUIRE_INVITE = 'false';
});

describe('POST /auth/register with REQUIRE_INVITE=true', () => {
  test('requires an invite code', async () => {
    const res = await register(1);
    assert.equal(res.status, 403);
    assert.match(res.body.error, /invite code is required/);
    assert.equal(await User.countDocuments(), 0);
  });

  test('defaults to requiring a code when REQUIRE_INVITE is unset', async () => {
    delete process.env.REQUIRE_INVITE;
    assert.equal((await register(1)).status, 403);
  });

  test('rejects an unknown code with 403', async () => {
    const res = await register(1, { inviteCode: 'NOSUCH22' });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /not valid/);
  });

  test('rejects an inactive code with 403', async () => {
    await InviteCode.create({ code: 'OFFOFF22', maxUses: 5, active: false });
    const res = await register(1, { inviteCode: 'OFFOFF22' });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /no longer active/);
  });

  test('rejects a used-up code with 403', async () => {
    await InviteCode.create({ code: 'FULLFULL', maxUses: 1, usedCount: 1 });
    const res = await register(1, { inviteCode: 'FULLFULL' });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /already been used the maximum number of times/);
  });

  test('accepts a valid code (any case) and counts the use', async () => {
    await InviteCode.create({ code: 'GOODCODE', maxUses: 2 });
    await register(1, { inviteCode: 'goodcode' }).expect(201);
    assert.equal((await InviteCode.findOne({ code: 'GOODCODE' })).usedCount, 1);
    await register(2, { inviteCode: 'GOODCODE' }).expect(201);
    assert.equal((await register(3, { inviteCode: 'GOODCODE' })).status, 403);
    assert.equal((await InviteCode.findOne({ code: 'GOODCODE' })).usedCount, 2);
    assert.equal(await User.countDocuments(), 2);
  });

  test('concurrent sign-ups never exceed maxUses', async () => {
    await InviteCode.create({ code: 'RACE2222', maxUses: 3 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => register(i, { inviteCode: 'RACE2222' })),
    );
    assert.equal(results.filter((r) => r.status === 201).length, 3);
    assert.equal(results.filter((r) => r.status === 403).length, 7);
    assert.equal((await InviteCode.findOne({ code: 'RACE2222' })).usedCount, 3);
    assert.equal(await User.countDocuments(), 3);
  });

  test('a duplicate email does not burn a use', async () => {
    await InviteCode.create({ code: 'KEEPKEEP', maxUses: 2 });
    await register(1, { inviteCode: 'KEEPKEEP' }).expect(201);
    await register(1, { inviteCode: 'KEEPKEEP' }).expect(409);
    assert.equal((await InviteCode.findOne({ code: 'KEEPKEEP' })).usedCount, 1);
  });

  test('a missing consent does not burn a use', async () => {
    await InviteCode.create({ code: 'NOCONSNT', maxUses: 1 });
    await register(1, { inviteCode: 'NOCONSNT', consent: false }).expect(400);
    assert.equal((await InviteCode.findOne({ code: 'NOCONSNT' })).usedCount, 0);
  });

  test('REQUIRE_INVITE=false skips the check', async () => {
    process.env.REQUIRE_INVITE = 'false';
    await register(1).expect(201);
  });
});
