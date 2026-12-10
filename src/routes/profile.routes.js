import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { updateProfile } from '../controllers/profile.controller.js';
import { getVoice, putVoice } from '../controllers/voice.controller.js';

const router = Router();

router.put('/', requireAuth, updateProfile);
router.get('/voice', requireAuth, getVoice);
router.put('/voice', requireAuth, putVoice);

export default router;
