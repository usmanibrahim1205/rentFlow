import { ApiError } from '../utils/ApiError.js';

const PARTS = ['params', 'query', 'body'];

/**
 * Validates request parts against Zod schemas.
 *
 *   router.post('/things', validate({ body: thingSchema }), handler)
 *
 * Parsed values are exposed on `req.validated[part]`. `req.body` is also
 * replaced with the parsed body (Express 5 makes `req.query` read-only).
 */
export function validate(schemas) {
  return (req, res, next) => {
    const validated = {};
    const issues = [];

    for (const part of PARTS) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part] ?? {});
      if (result.success) {
        validated[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({
            location: part,
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      }
    }

    if (issues.length > 0) {
      return next(ApiError.validation(issues));
    }

    req.validated = validated;
    if (validated.body !== undefined) req.body = validated.body;
    return next();
  };
}
