import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { InviteCode, User } from '../models/index.js';
import { signToken } from '../utils/jwt.js';
import { publicUser } from '../utils/publicUser.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const BCRYPT_ROUNDS = 12;

function readCredentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  return { email, password };
}

// Uses one invite code atomically: the update only matches while the code is active and has
// uses left, so concurrent sign-ups can never push usedCount past maxUses.
async function useInviteCode(rawCode) {
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (!code) return { error: 'An invite code is required to register' };

  const used = await InviteCode.findOneAndUpdate(
    { code, active: true, $expr: { $lt: ['$usedCount', '$maxUses'] } },
    { $inc: { usedCount: 1 } },
  );
  if (used) return { code };

  const existing = await InviteCode.findOne({ code }).lean();
  if (!existing) return { error: 'That invite code is not valid' };
  if (!existing.active) return { error: 'That invite code is no longer active' };
  return { error: 'That invite code has already been used the maximum number of times' };
}

export async function register(req, res) {
  const { email, password } = readCredentials(req.body);

  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (password.length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
  }
  if (req.body?.consent !== true) {
    return res.status(400).json({ error: 'You must accept the terms to register (consent must be true)' });
  }
  if (await User.exists({ email })) {
    return res.status(409).json({ error: 'Email is already registered' });
  }

  let invite = null;
  if (env.requireInvite) {
    const result = await useInviteCode(req.body?.inviteCode);
    if (result.error) return res.status(403).json({ error: result.error });
    invite = result.code;
  }

  let user;
  try {
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    user = await User.create({
      email,
      passwordHash,
      consentAt: new Date(),
      consentVersion: env.consentVersion,
    });
  } catch (err) {
    // The sign-up failed, so give the invite use back.
    if (invite) await InviteCode.updateOne({ code: invite }, { $inc: { usedCount: -1 } });
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Email is already registered' });
    }
    throw err;
  }

  res.status(201).json({ token: signToken(user.id), user: publicUser(user) });
}

export async function login(req, res) {
  const { email, password } = readCredentials(req.body);
  const user = email ? await User.findOne({ email }).select('+passwordHash') : null;

  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  res.json({ token: signToken(user.id), user: publicUser(user) });
}
