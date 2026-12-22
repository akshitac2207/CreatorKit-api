import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { limitVideoUploadUrls } from '../middleware/rateLimit.js';
import { completeUpload, createUploadUrl, deleteVideo, listVideos, receiveThumbnail, receiveVideoFile, serveLocalMedia } from '../controllers/videos.controller.js';

const router = Router();

// Signed URL: the signature is the permission, so no token (see serveLocalMedia).
router.get('/media', serveLocalMedia);

router.use(requireUser);
router.get('/', listVideos);
router.post('/upload-url', limitVideoUploadUrls, createUploadUrl);
router.put('/:id/file', receiveVideoFile);
router.put('/:id/thumbnail', receiveThumbnail);
router.post('/:id/complete', completeUpload);
router.delete('/:id', deleteVideo);

export default router;
