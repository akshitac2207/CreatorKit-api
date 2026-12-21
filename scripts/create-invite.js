import { parseArgs } from 'node:util';
import { env, assertEnv } from '../src/config/env.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { createInviteCode } from '../src/utils/inviteCode.js';

// npm run invite:create -- --uses 5 --note "batch 1"
const { values } = parseArgs({
  options: { uses: { type: 'string', default: '1' }, note: { type: 'string', default: '' } },
});

const maxUses = Number(values.uses);
if (!Number.isInteger(maxUses) || maxUses < 1) {
  console.error('--uses must be a whole number of at least 1');
  process.exit(1);
}

assertEnv();
await connectDB(env.mongoUri);
try {
  const invite = await createInviteCode({ maxUses, note: values.note });
  console.log(invite.code);
} finally {
  await disconnectDB();
}
