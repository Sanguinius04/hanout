/**
 * A small HTTP-aware error type shared by validators, middleware and routes.
 */
export class HttpError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string} code stable machine-readable error code
   * @param {string} message safe, human-readable message
   * @param {Record<string, string>} [fields] optional field-level errors
   */
  constructor(status, code, message, fields) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (fields) this.fields = fields;
  }
}

/**
 * Central error handler. Keeps API errors consistent and avoids leaking
 * internals on 500s.
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  let status = Number.isInteger(err.status) ? err.status : 500;
  let code = err.code || 'INTERNAL_ERROR';
  let message = err.message || 'Something went wrong.';
  let fields = err.fields;

  // Errors produced by express.json().
  if (err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body must be valid JSON.';
    fields = undefined;
  } else if (err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large.';
    fields = undefined;
  }

  if (status >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}`, err);
    code = 'INTERNAL_ERROR';
    message = 'Something went wrong.';
    fields = undefined;
  }

  res.setHeader('Cache-Control', 'no-store');
  const body = { ok: false, error: { code, message } };
  if (fields && Object.keys(fields).length > 0) body.error.fields = fields;
  res.status(status).json(body);
}
