import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { createApiV1Router } from './api/v1/index.js';
import { requestId } from './middleware/requestId.js';
import { notFound } from './middleware/notFound.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createLocalImageStorage } from './storage/localImageStorage.js';
import { createProviders } from './modules/automation/providers.js';
import { createAiProvider } from './modules/ai/ai.routes.js';
import { createVendorAiProviders } from './modules/vendorAi/vendorAi.routes.js';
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
    return res.sendFile(indexFile);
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
    // Notification delivery providers (capture / Resend / WAHA), from env.
    providers = createProviders(env),
    // Customer AI provider (disabled / Gemini / deterministic mock), from env.
    aiProvider = createAiProvider(env),
    // Vendor AI providers (text + image analysis), from env.
    vendorAiProviders = createVendorAiProviders(env),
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
  app.locals.vendorAiProviders = vendorAiProviders;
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
        if (req.originalUrl.startsWith('/api/v1/integrations/')) req.rawBody = Buffer.from(buf);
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
      skip: () => env.isTest,
      handler: (req, res, next) =>
        next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, please try again later')),
    }),
  );

  app.use(
    '/api/v1',
    createApiV1Router(env, {
      imageStorage,
      evidenceStorage,
      providers,
      aiProvider,
      vendorAiProviders,
    }),
  );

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
