import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { limitJobCreation } from '../middleware/rateLimit.js';
import { createJob, getJob } from '../controllers/jobs.controller.js';

const router = Router();

router.use(requireAuth);
router.post('/', limitJobCreation, createJob);
router.get('/:id', getJob);

export default router;
