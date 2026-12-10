import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createLog, listLogs, updateLog } from '../controllers/analytics.controller.js';

const router = Router();

router.use(requireAuth);
router.post('/', createLog);
router.get('/', listLogs);
router.put('/:id', updateLog);

export default router;
