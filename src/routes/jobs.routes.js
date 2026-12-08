import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createJob, getJob } from '../controllers/jobs.controller.js';

const router = Router();

router.use(requireAuth);
router.post('/', createJob);
router.get('/:id', getJob);

export default router;
