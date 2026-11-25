import { Router } from 'express';
import { createAuthenticate } from '../../middleware/auth.js';
import { createCsrf } from '../../middleware/csrf.js';
import { createAuthRoutes } from '../../modules/auth/auth.routes.js';
import healthRoutes from '../../modules/health/health.routes.js';
import { createCatalogRoutes } from '../../modules/inventory/catalog.routes.js';
import { createVendorInventoryRoutes } from '../../modules/inventory/vendor.routes.js';
import {
  createPublicPackageRoutes,
  createVendorPackageRoutes,
} from '../../modules/packages/packages.js';
import {
  createCustomerOperationsRoutes,
  createVendorOperationsRoutes,
} from '../../modules/operations/operations.routes.js';
import { createPortalRoutes } from '../../modules/portals/portal.routes.js';
import {
  createCustomerReservationRoutes,
  createPublicReservationRoutes,
  createVendorReservationRoutes,
} from '../../modules/reservations/reservation.routes.js';
import { createReservationService } from '../../modules/reservations/reservations.service.js';
import { createUserRoutes } from '../../modules/users/users.routes.js';

export function createApiV1Router(env, { imageStorage, evidenceStorage }) {
  const router = Router();
  const csrf = createCsrf(env);
  const authenticate = createAuthenticate(env);
  const reservations = createReservationService({ holdMinutes: env.RESERVATION_HOLD_MINUTES });

  // Every state-changing request (POST/PUT/PATCH/DELETE) must carry a valid CSRF token.
  router.use(csrf.protect);

  router.use('/health', healthRoutes);
  router.use('/auth', createAuthRoutes({ env, csrf, authenticate }));
  router.use('/users', createUserRoutes({ authenticate }));

  // Public, read-only catalogue, packages, quotations and aggregate availability.
  router.use('/catalog', createCatalogRoutes({ imageStorage }));
  router.use('/catalog', createPublicPackageRoutes({ imageStorage }));
  router.use('/catalog', createPublicReservationRoutes({ reservations }));

  // Role-restricted areas. The role guard covers every route mounted inside them.
  const customer = createPortalRoutes('customer', { authenticate });
  customer.use(createCustomerReservationRoutes({ reservations }));
  customer.use(createCustomerOperationsRoutes());
  router.use('/customer', customer);

  const vendor = createPortalRoutes('vendor', { authenticate });
  vendor.use(createVendorInventoryRoutes({ imageStorage }));
  vendor.use(createVendorPackageRoutes());
  vendor.use(createVendorReservationRoutes({ reservations }));
  vendor.use(createVendorOperationsRoutes({ evidenceStorage }));
  router.use('/vendor', vendor);

  return router;
}
