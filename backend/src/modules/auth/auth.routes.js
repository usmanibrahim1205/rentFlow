import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { loginSchema, registerSchema } from '../users/user.schemas.js';
import { createAuthController } from './auth.controller.js';

const limiter = (options, message) =>
  rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => next(new ApiError(429, 'RATE_LIMITED', message)),
    ...options,
  });

export function createAuthRoutes({ env, csrf, authenticate }) {
  const router = Router();
  const controller = createAuthController({ env, csrf });

  // Only failed attempts count, so legitimate users are not locked out by their own logins.
  const loginLimiter = limiter(
    { windowMs: 15 * 60 * 1000, limit: env.LOGIN_RATE_LIMIT_MAX, skipSuccessfulRequests: true },
    'Too many failed sign-in attempts. Please try again in a few minutes.',
  );
  const registerLimiter = limiter(
    { windowMs: 60 * 60 * 1000, limit: env.REGISTER_RATE_LIMIT_MAX },
    'Too many accounts created from this network. Please try again later.',
  );

  router.get('/csrf', controller.csrfToken);
  router.post(
    '/register',
    registerLimiter,
    validate({ body: registerSchema }),
    controller.register,
  );
  router.post('/login', loginLimiter, validate({ body: loginSchema }), controller.login);
  router.post('/logout', controller.logout);
  router.get('/me', authenticate, controller.me);

  return router;
}
