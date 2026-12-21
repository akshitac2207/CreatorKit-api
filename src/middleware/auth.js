import { isValidObjectId } from 'mongoose';
import { User } from '../models/index.js';
import { verifyToken } from '../utils/jwt.js';

export function requireAuth(req, res, next) {
  const [scheme, token] = (req.get('Authorization') ?? '').split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    req.userId = verifyToken(token).sub;
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  next();
}

// requireAuth plus a check that the account still exists, so a token issued before the
// account was deleted (DELETE /me) stops working at once instead of at its expiry.
export async function requireUser(req, res, next) {
  requireAuth(req, res, async (err) => {
    if (err) return next(err);
    try {
      const found = isValidObjectId(req.userId) && (await User.exists({ _id: req.userId }));
      if (!found) return res.status(401).json({ error: 'Unauthorized' });
      next();
    } catch (error) {
      next(error);
    }
  });
}
