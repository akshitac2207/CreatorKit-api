import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { exportMe } from '../controllers/me.controller.js';

const router = Router();

router.use(requireUser);
router.get('/export', exportMe);

export default router;
