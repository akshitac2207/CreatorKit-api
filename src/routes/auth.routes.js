import { Router } from 'express';
import { limitAuthByIp } from '../middleware/rateLimit.js';
import { register, login } from '../controllers/auth.controller.js';

const router = Router();

router.post('/register', limitAuthByIp('register'), register);
router.post('/login', limitAuthByIp('login'), login);

export default router;
