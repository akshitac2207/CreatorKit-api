import { randomInt } from 'node:crypto';
import { InviteCode } from '../models/index.js';

// 32 symbols without the look-alikes I, O, 0 and 1.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

export function randomCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** Stores a new random code (retrying on the rare collision) and returns it. */
export async function createInviteCode({ maxUses = 1, note = '' } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await InviteCode.create({ code: randomCode(), maxUses, note });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  throw new Error('Could not generate a unique invite code');
}
