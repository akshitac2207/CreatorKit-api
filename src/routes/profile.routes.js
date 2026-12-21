import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { updateProfile } from '../controllers/profile.controller.js';
import { getVoice, putVoice } from '../controllers/voice.controller.js';

const router = Router();

router.put('/', requireUser, updateProfile);
router.get('/voice', requireUser, getVoice);
router.put('/voice', requireUser, putVoice);

export default router;
