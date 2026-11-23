import mongoose from 'mongoose';
import { ApiError } from '../utils/ApiError.js';

/** Maps known library errors onto ApiError; anything else becomes a 500. */
function normalizeError(err) {
  if (err instanceof ApiError) return err;

  // body-parser errors (malformed JSON, payload too large, ...)
  if (err?.type === 'entity.parse.failed') {
    return ApiError.badRequest('Malformed JSON in request body');
  }
  if (err?.type === 'entity.too.large') {
    return new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  }

  if (err instanceof mongoose.Error.CastError) {
    return ApiError.badRequest(`Invalid value for ${err.path}`);
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({
      location: 'body',
      path: e.path,
      message: e.message,
    }));
    return ApiError.validation(details);
  }
  if (err?.code === 11000) {
    return new ApiError(409, 'CONFLICT', 'A record with the same unique value already exists');
  }
  // Optimistic concurrency: the document changed since it was loaded.
  if (err instanceof mongoose.Error.VersionError) {
    return new ApiError(
      409,
      'CONFLICT',
      'This record was changed by someone else. Reload and try again.',
    );
  }

  // Errors raised by other middleware may carry a client-error HTTP status.
  const status = err?.status ?? err?.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return new ApiError(status, 'REQUEST_ERROR', err.message);
  }

  const internal = new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  internal.cause = err;
  return internal;
}

export function createErrorHandler({ isProduction = false, logger = console } = {}) {
  // Express recognises error handlers by their four-parameter signature.
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, next) {
    const apiError = normalizeError(err);
    const original = apiError.cause ?? err;

    if (apiError.statusCode >= 500) {
      logger.error(`[${req.id ?? '-'}] ${req.method} ${req.originalUrl}`, original);
    }

    res.status(apiError.statusCode).json({
      error: {
        code: apiError.code,
        message: apiError.message,
        ...(apiError.details && { details: apiError.details }),
        ...(!isProduction && apiError.statusCode >= 500 && { stack: original?.stack }),
      },
      requestId: req.id,
    });
  };
}
