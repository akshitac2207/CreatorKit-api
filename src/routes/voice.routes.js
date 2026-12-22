import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { limitVoiceTranscribe } from '../middleware/rateLimit.js';
import { transcribeVoice } from '../controllers/transcribe.controller.js';

const router = Router();

router.post('/transcribe', requireUser, limitVoiceTranscribe, transcribeVoice);

export default router;
