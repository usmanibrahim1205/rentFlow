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

  app.use(notFound);
  app.use(createErrorHandler({ isProduction: env.isProduction }));

  return app;
}
