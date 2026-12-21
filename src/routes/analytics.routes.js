import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import { createLog, listLogs, updateLog } from '../controllers/analytics.controller.js';

const router = Router();

router.use(requireUser);
router.post('/', createLog);
router.get('/', listLogs);
router.put('/:id', updateLog);

export default router;
