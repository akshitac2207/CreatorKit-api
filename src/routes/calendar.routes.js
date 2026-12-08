import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  deleteEntry,
  listDue,
  listEntries,
  scheduleEntries,
  updateEntry,
} from '../controllers/calendar.controller.js';

const router = Router();

router.use(requireAuth);
router.get('/', listEntries);
router.post('/', scheduleEntries);
router.get('/due', listDue);
router.patch('/:id', updateEntry);
router.delete('/:id', deleteEntry);

export default router;
