import express, { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createUpload, receiveUpload } from '../controllers/uploads.controller.js';
import { MAX_UPLOAD_BYTES } from '../storage/index.js';

const router = Router();

router.use(requireAuth);
router.post('/', createUpload);
router.put('/:name', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), receiveUpload);

export default router;
