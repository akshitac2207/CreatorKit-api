import { Router } from 'express';
import { requireUser } from '../middleware/auth.js';
import {
  deleteEntry,
  listDue,
  listEntries,
  scheduleEntries,
  updateEntry,
} from '../controllers/calendar.controller.js';

const router = Router();

router.use(requireUser);
router.get('/', listEntries);
router.post('/', scheduleEntries);
router.get('/due', listDue);
router.patch('/:id', updateEntry);
router.delete('/:id', deleteEntry);

export default router;
