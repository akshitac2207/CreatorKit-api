import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { limitVideoUploadUrls } from '../middleware/rateLimit.js';
import { createUploadUrl } from '../controllers/videos.controller.js';

const router = Router();

router.use(requireUser);
router.post('/upload-url', limitVideoUploadUrls, createUploadUrl);

export default router;
