import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { updateProfile } from '../controllers/profile.controller.js';

const router = Router();

router.put('/', requireAuth, updateProfile);

export default router;
