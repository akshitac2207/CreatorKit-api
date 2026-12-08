import { Router } from 'express';
import healthRoutes from './health.routes.js';
import authRoutes from './auth.routes.js';
import profileRoutes from './profile.routes.js';
import jobsRoutes from './jobs.routes.js';
import calendarRoutes from './calendar.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/profile', profileRoutes);
router.use('/jobs', jobsRoutes);
router.use('/calendar', calendarRoutes);

export default router;
