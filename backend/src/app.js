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
import { ApiError } from './utils/ApiError.js';

/**
 * Builds the Express application. It neither opens a port nor connects to
 * MongoDB, so tests can exercise it directly with Supertest.
 */
export function createApp(env) {
  const app = express();

  app.set('env', env.NODE_ENV);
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

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());

  app.use(
    '/api',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 300,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: () => env.isTest,
      handler: (req, res, next) =>
        next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, please try again later')),
    }),
  );

  app.use('/api/v1', createApiV1Router(env));

  app.use(notFound);
  app.use(createErrorHandler({ isProduction: env.isProduction }));

  return app;
}
