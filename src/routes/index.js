import { Router } from 'express';
import healthRoutes from './health.routes.js';
import authRoutes from './auth.routes.js';
import profileRoutes from './profile.routes.js';
import jobsRoutes from './jobs.routes.js';
import calendarRoutes from './calendar.routes.js';
import uploadsRoutes from './uploads.routes.js';
import analyticsRoutes from './analytics.routes.js';
import videosRoutes from './videos.routes.js';
import voiceRoutes from './voice.routes.js';
import meRoutes from './me.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/profile', profileRoutes);
router.use('/jobs', jobsRoutes);
router.use('/calendar', calendarRoutes);
router.use('/uploads', uploadsRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/videos', videosRoutes);
router.use('/voice', voiceRoutes);
router.use('/me', meRoutes);

export default router;
