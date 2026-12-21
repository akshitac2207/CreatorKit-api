import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { InviteCode } from '../src/models/index.js';
import { createInviteCode, randomCode, CODE_LENGTH } from '../src/utils/inviteCode.js';
import { startTestDB, clearTestDB, stopTestDB } from './helpers/db.js';

before(startTestDB);
after(stopTestDB);
beforeEach(clearTestDB);

describe('invite codes', () => {
  test('a random code is 8 characters from the safe alphabet', () => {
    for (let i = 0; i < 200; i++) assert.match(randomCode(), /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(CODE_LENGTH, 8);
  });

  test('createInviteCode stores the code with its uses and note', async () => {
    const invite = await createInviteCode({ maxUses: 5, note: 'batch 1' });
    const stored = await InviteCode.findOne({ code: invite.code }).lean();
    assert.equal(stored.maxUses, 5);
    assert.equal(stored.usedCount, 0);
    assert.equal(stored.active, true);
    assert.equal(stored.note, 'batch 1');
    assert.ok(stored.createdAt);
  });

  test('codes are unique', async () => {
    await InviteCode.create({ code: 'ABCD2345', maxUses: 1 });
    await assert.rejects(InviteCode.create({ code: 'abcd2345', maxUses: 1 }), { code: 11000 });
  });
});
