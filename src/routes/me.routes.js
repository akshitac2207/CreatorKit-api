import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { exportMe } from '../controllers/me.controller.js';

const router = Router();

router.use(requireAuth);
router.get('/export', exportMe);

export default router;
