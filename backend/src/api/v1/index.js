import { Router } from 'express';
import healthRoutes from '../../modules/health/health.routes.js';

const router = Router();

router.use('/health', healthRoutes);

// Feature modules (equipment, reservations, rentals, ...) are mounted here in later phases.

export default router;
