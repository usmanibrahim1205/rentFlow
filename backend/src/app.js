import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { createApiV1Router } from './api/v1/index.js';
import { createGoogleProvider } from './modules/auth/google/provider.js';
import { requestId } from './middleware/requestId.js';
import { notFound } from './middleware/notFound.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createLocalImageStorage } from './storage/localImageStorage.js';
import { createProviders } from './modules/automation/providers.js';
import { createEventNotifier } from './modules/automation/handoff.js';
import { createAiProvider } from './modules/ai/ai.routes.js';
import { createAiConfigStore } from './modules/ai/aiConfig/aiConfig.service.js';
import { createVendorAiProviders } from './modules/vendorAi/vendorAi.routes.js';
import { createMessagingHub } from './modules/messaging/hub.js';
import { createChatwootService, DISABLED_CHATWOOT } from './modules/chatwoot/chatwoot.service.js';
import { ApiError } from './utils/ApiError.js';

// Paths the SPA fallback must never answer: API, uploads (incl. private evidence) and
// the hashed build assets (a missing chunk must fail loudly, not load index.html).
const NON_SPA_PREFIX = /^\/(?:api|uploads|assets)(?:\/|$)/;

/**
 * Serves the production React build at the same origin as the API:
 *   - /assets/* (content-hashed by Vite): cached for a year, immutable;
 *   - other files (favicon, fonts…): short cache;
 *   - index.html and every client-side route: `no-cache`, so a new release is
 *     picked up on the next navigation;
 *   - GET/HEAD navigations to unknown paths get index.html (client routing),
 *     but never paths under /api or /uploads, which keep their JSON 404, and
 *     never requests for a missing file with an extension (e.g. /assets/x.js).
 * No directory listings, no dotfiles.
 */
function mountFrontend(app, distDir) {
  const indexFile = path.join(distDir, 'index.html');
  if (!existsSync(indexFile)) {
    throw new Error(`FRONTEND_DIST_DIR has no index.html (${distDir}); run npm run build first`);
  }
  app.use(
    express.static(distDir, {
      index: false,
      dotfiles: 'ignore',
      redirect: false,
      setHeaders(res, file) {
        const relative = path.relative(distDir, file).split(path.sep).join('/');
        res.set(
          'Cache-Control',
          relative.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : relative === 'index.html'
              ? 'no-cache'
              : 'public, max-age=3600',
        );
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // Not for API/uploads, files (x.js) or dot-paths (/.env, /.git/…): those stay 404.
    if (NON_SPA_PREFIX.test(req.path) || path.extname(req.path) || /\/\./.test(req.path)) {
      return next();
    }
    if (!req.accepts('html')) return next();
    res.set('Cache-Control', 'no-cache');
    return res.sendFile('index.html', { root: distDir });
  });
}

/**
 * Builds the Express application. It neither opens a port nor connects to
 * MongoDB, so tests can exercise it directly with Supertest.
 *
 * `imageStorage` can be replaced by any adapter implementing the interface
 * documented in storage/localImageStorage.js (e.g. object storage in production).
 */
export function createApp(
  env,
  {
    imageStorage = createLocalImageStorage({
      directory: path.join(env.uploadDir, 'equipment'),
      publicPath: '/uploads/equipment',
    }),
    // Private inspection / checkout / return photos: never served statically.
    evidenceStorage = createLocalImageStorage({
      directory: path.join(env.uploadDir, 'evidence'),
      publicPath: null,
    }),
    // Private payment receipts (images or PDF): never served statically.
    receiptStorage = createLocalImageStorage({
      directory: path.join(env.uploadDir, 'receipts'),
      publicPath: null,
      extensions: ['jpg', 'png', 'webp', 'pdf'],
    }),
    // Notification delivery providers (capture / Resend / WAHA), from env.
    providers = createProviders(env),
    // AI configuration (System Settings → AI configuration; environment fallback).
    aiConfig = createAiConfigStore({ env }),
    // Customer AI provider (disabled / Gemini / deterministic mock), following aiConfig.
    aiProvider = createAiProvider(env, { store: aiConfig }),
    // Vendor AI providers (text + image analysis), following aiConfig.
    vendorAiProviders = createVendorAiProviders(env, { store: aiConfig }),
    // Batch AI-2: Flo for Business provider override (tests); default follows vendorAiProviders.
    businessAiProvider,
    // Best-effort {eventId, type} push to n8n's event-intake webhook (null = none).
    eventNotifier = createEventNotifier(env),
    // Google sign-in adapter (Batch A); null while GOOGLE_CLIENT_ID/SECRET are unset.
    googleProvider = env.googleAuth?.enabled ? createGoogleProvider(env.googleAuth) : null,
    // Batch C: in-process fan-out for message live-update streams (single instance).
    messagingHub = createMessagingHub({ maxStreams: env.MESSAGING_MAX_STREAMS }),
    // Chatwoot support desk (docs/CHATWOOT-INTEGRATION.md); a no-op unless CHATWOOT_ENABLED.
    chatwoot = env.CHATWOOT_ENABLED ? createChatwootService({ env }) : DISABLED_CHATWOOT,
  } = {},
) {
  const app = express();

  app.set('env', env.NODE_ENV);
  // CFG-10A-01: false (direct exposure) unless TRUST_PROXY names the proxy hops/addresses.
  // req.ip (rate limits) and req.protocol come from X-Forwarded-* only through a trusted proxy.
  app.set('trust proxy', env.trustProxy ?? false);
  // Readiness state; server.js records the transaction check and shutdown here.
  app.locals.runtime = { transactions: null, shuttingDown: false };
  app.locals.providers = providers;
  app.locals.aiProvider = aiProvider;
  app.locals.aiConfig = aiConfig;
  app.locals.vendorAiProviders = vendorAiProviders;
  app.locals.eventNotifier = eventNotifier;
  app.locals.messagingHub = messagingHub;
  app.locals.chatwoot = chatwoot;
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and non-browser clients send no Origin header.
        if (!origin || env.CLIENT_ORIGINS.includes(origin)) return callback(null, true);
        return callback(new ApiError(403, 'CORS_REJECTED', `Origin ${origin} is not allowed`));
      },
      credentials: true,
      exposedHeaders: ['X-Request-Id'],
    }),
  );

  if (!env.isTest) {
    app.use(morgan(env.isProduction ? 'combined' : 'dev'));
  }

  app.use(
    express.json({
      limit: '100kb',
      // Integration requests are signed over the exact bytes received.
      verify: (req, res, buf) => {
        if (
          req.originalUrl.startsWith('/api/v1/integrations/') ||
          req.originalUrl.startsWith('/api/v1/chatwoot/')
        ) {
          req.rawBody = Buffer.from(buf);
        }
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());

  app.use(
    '/api',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: env.API_RATE_LIMIT_MAX,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      // Service integrations have their own per-credential and failed-auth limits.
      skip: (req) =>
        env.isTest ||
        req.originalUrl.startsWith('/api/v1/integrations/') ||
        req.originalUrl.startsWith('/api/v1/chatwoot/webhook/'),
      handler: (req, res, next) =>
        next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, please try again later')),
    }),
  );

  const apiV1 = createApiV1Router(env, {
    imageStorage,
    evidenceStorage,
    receiptStorage,
    providers,
    aiProvider,
    vendorAiProviders,
    businessAiProvider,
    aiConfig,
    eventNotifier,
    googleProvider,
    messagingHub,
    chatwoot,
  });
  app.locals.paymentMatcher = apiV1.paymentMatcher;
  app.locals.paymentSettings = apiV1.paymentSettings;
  app.locals.inspectionAssistant = apiV1.inspectionAssistant;
  app.use('/api/v1', apiV1);

  // Uploaded product images (local storage adapter only). Files are served
  // read-only with generated names; no directory listings or dotfiles.
  if (imageStorage.directory) {
    app.use(
      imageStorage.publicPath,
      (req, res, next) => {
        // Let the frontend (a different origin on the same site) display images.
        res.set('Cross-Origin-Resource-Policy', 'same-site');
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        next();
      },
      express.static(imageStorage.directory, { index: false, dotfiles: 'deny', redirect: false }),
    );
  }

  // Same-origin deployment (Phase 10D): the built SPA from FRONTEND_DIST_DIR.
  if (env.frontendDistDir) mountFrontend(app, env.frontendDistDir);

  app.use(notFound);
  app.use(createErrorHandler({ isProduction: env.isProduction }));

  return app;
}
