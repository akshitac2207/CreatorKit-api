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
