import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../../middleware/validate.js';
import { ApiError } from '../../../utils/ApiError.js';
import { sendEmailVerification } from '../../accountSecurity/accountSecurity.service.js';
import { createSecurityNotifier } from '../../accountSecurity/notify.js';
import { User } from '../../users/user.model.js';
import { fullNameSchema } from '../../users/user.schemas.js';
import { startBrowserSession } from '../browserSession.js';
import { baseCookieOptions, cookieNames } from '../cookies.js';
import { resolveSession } from '../sessions.js';
import { ATTEMPT_TTL_MS, createGoogleAuthService, SIGNUP_TTL_MS } from './google.service.js';

const startSchema = z.strictObject({
  intent: z.enum(['login', 'link']).default('login'),
  // Validated again (and possibly dropped) by safeReturnTo; never used as an absolute URL.
  returnTo: z.string().max(512).optional(),
  currentPassword: z.string().max(128).optional(),
});

const signupSchema = z.strictObject({ fullName: fullNameSchema });

// Google's redirect carries these; everything is optional because a denial has no code.
const callbackQuery = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(100).optional(),
});

/**
 * `/api/v1/auth/providers`, `/api/v1/auth/methods` and `/api/v1/auth/google/*` (Batch A).
 * The callback is the only GET with side effects; it is protected by the single-use
 * attempt (cookie binding + state + PKCE + nonce), not by the CSRF header.
 */
export function createGoogleAuthRoutes({ env, csrf, authenticate, provider }) {
  const router = Router();
  const service = createGoogleAuthService({ env, provider });
  const names = cookieNames(env);
  const notify = createSecurityNotifier(env);
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.GOOGLE_AUTH_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many sign-in attempts. Please try again later.')),
  });
  const shortCookie = (maxAge) => ({ ...baseCookieOptions(env), maxAge });
  const appUrl = (path) => new URL(path, env.APP_BASE_URL).toString();
  const noStore = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };

  // Public: lets the sign-in pages show or hide "Continue with Google".
  router.get('/providers', (req, res) => {
    res.json({ google: { enabled: service.enabled } });
  });

  router.get('/methods', authenticate, noStore, async (req, res) => {
    res.json({ methods: await service.methods(req.user) });
  });

  // Linking needs the signed-in session (and re-proves the password); sign-in does not.
  const authenticateLink = (req, res, next) =>
    req.body.intent === 'link' ? authenticate(req, res, next) : next();

  router.post(
    '/google/start',
    limiter,
    validate({ body: startSchema }),
    authenticateLink,
    async (req, res) => {
      const { url, binding } = await service.start({
        intent: req.body.intent,
        user: req.user ?? null,
        currentPassword: req.body.currentPassword,
        returnTo: req.body.returnTo,
        ip: req.ip,
      });
      res.cookie(names.googleAttempt, binding, shortCookie(ATTEMPT_TTL_MS));
      res.set('Cache-Control', 'no-store');
      res.json({ url });
    },
  );

  router.get('/google/callback', limiter, validate({ query: callbackQuery }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer'); // the code must not leak to the next page
    res.clearCookie(names.googleAttempt, baseCookieOptions(env));
    const sessionToken = req.cookies?.[names.session];
    const resolved = sessionToken ? await resolveSession(sessionToken, env) : null;
    const { code, state, error } = req.validated.query;
    const outcome = await service.callback({
      binding: req.cookies?.[names.googleAttempt],
      state,
      code,
      error,
      sessionUser: resolved?.user ?? null,
      ip: req.ip,
    });

    switch (outcome.kind) {
      case 'session':
        await startBrowserSession({ req, res, env, csrf, user: outcome.user });
        return res.redirect(303, appUrl(outcome.returnTo ?? '/account'));
      case 'signup':
        res.cookie(names.googleSignup, outcome.ticket, shortCookie(SIGNUP_TTL_MS));
        return res.redirect(303, appUrl('/register/google'));
      case 'linked':
        return res.redirect(303, appUrl('/account?google=linked'));
      default: {
        const page = outcome.intent === 'link' ? '/account' : '/login';
        return res.redirect(
          303,
          appUrl(`${page}?google_error=${encodeURIComponent(outcome.code)}`),
        );
      }
    }
  });

  // ---- completing a Google registration ------------------------------------------------

  router.get('/google/signup', limiter, noStore, async (req, res) => {
    const doc = await service.findSignup(req.cookies?.[names.googleSignup]);
    res.json({
      signup: {
        email: doc.email,
        suggestedName: doc.suggestedName,
        emailVerified: doc.emailTrusted,
        expiresAt: doc.expiresAt,
      },
    });
  });

  router.post('/google/signup', limiter, validate({ body: signupSchema }), async (req, res) => {
    const { user, returnTo } = await service.completeSignup({
      ticket: req.cookies?.[names.googleSignup],
      fullName: req.body.fullName,
      ip: req.ip,
    });
    res.clearCookie(names.googleSignup, baseCookieOptions(env));
    await startBrowserSession({ req, res, env, csrf, user });
    // An address Google does not vouch for is challenged exactly like a normal registration.
    let verification = null;
    if (!user.emailVerifiedAt) {
      try {
        const issued = await sendEmailVerification({ env, user, ip: req.ip, notify });
        verification = { expiresAt: issued.expiresAt, retryAfterSeconds: issued.retryAfterSeconds };
      } catch (caught) {
        if (caught?.statusCode !== 429)
          console.error('[auth] verification not queued:', caught?.message);
      }
    }
    res.status(201).json({ user, verification, returnTo: returnTo ?? null });
  });

  router.delete('/google/signup', async (req, res) => {
    await service.cancelSignup(req.cookies?.[names.googleSignup]);
    res.clearCookie(names.googleSignup, baseCookieOptions(env));
    res.status(204).end();
  });

  // ---- unlinking -------------------------------------------------------------------------

  router.delete('/google', authenticate, async (req, res) => {
    await service.unlink(req.user, { ip: req.ip });
    res.json({ methods: await service.methods((await User.findById(req.user._id)) ?? req.user) });
  });

  return router;
}
