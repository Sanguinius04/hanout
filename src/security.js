import crypto from 'node:crypto';
import { HttpError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Baseline security headers. The CSP is intentionally strict: no CDNs, no
 * inline scripts/styles, no third-party fonts. Everything is served locally.
 */
export function securityHeaders(config) {
  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(config.production ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=()',
    );
    if (config.production) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

/** Constant-time string equality (including different lengths). */
function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

function unauthorized(res, message) {
  res.setHeader('WWW-Authenticate', 'Basic realm="Hanout dashboard", charset="UTF-8"');
  res.setHeader('Cache-Control', 'no-store');
  return new HttpError(401, 'UNAUTHORIZED', message);
}

/**
 * HTTP Basic auth for the dashboard and all dashboard APIs. Browsers cache
 * credentials for the session. Use HTTPS in production (or a proxy that
 * terminates TLS) so the password is never sent in clear text.
 */
export function requireDashboardAuth(config) {
  if (config.authMode === 'off') return (req, res, next) => next();

  return (req, res, next) => {
    const header = req.get('authorization') || '';
    const [scheme, encoded] = header.split(' ');

    if (scheme?.toLowerCase() !== 'basic' || !encoded) {
      return next(unauthorized(res, 'Sign in to access the dashboard.'));
    }

    let decoded;
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8');
    } catch {
      return next(unauthorized(res, 'Invalid credentials.'));
    }

    const separator = decoded.indexOf(':');
    if (separator === -1) {
      return next(unauthorized(res, 'Invalid credentials.'));
    }

    const user = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    const userOk = safeEqual(user, config.dashboardUser);
    const passwordOk = safeEqual(password, config.dashboardPassword);

    if (!userOk || !passwordOk) {
      return next(unauthorized(res, 'Invalid credentials.'));
    }

    next();
  };
}

/**
 * Basic auth is cached by the browser, so a malicious site could otherwise
 * trigger dashboard writes. Requiring a custom header forces a CORS preflight,
 * which this same-origin-only API never allows. Webhooks use token auth and
 * never pass through this middleware.
 */
export function requireDashboardCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  if (req.get('x-requested-with') !== 'hanout-dashboard') {
    return next(
      new HttpError(403, 'CSRF_CHECK_FAILED', 'Missing dashboard request header.'),
    );
  }
  next();
}

/** Webhook authentication: X-Webhook-Secret or Authorization: Bearer. */
export function requireWebhookAuth(secret) {
  return (req, res, next) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '')?.[1];
    const provided = req.get('x-webhook-secret') || bearer;

    if (!provided || !safeEqual(provided, secret)) {
      res.setHeader('Cache-Control', 'no-store');
      return next(
        new HttpError(401, 'INVALID_WEBHOOK_SECRET', 'Invalid webhook credentials.'),
      );
    }
    next();
  };
}

/**
 * Tiny in-memory fixed-window rate limiter. Perfect for one process; use a
 * shared store (Redis) if you scale horizontally.
 */
export function createRateLimiter({ windowMs, max }) {
  const buckets = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (now >= bucket.resetAt) buckets.delete(key);
    }
  }, 5 * 60_000);
  cleanup.unref?.();

  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.'));
    }

    next();
  };
}

/** API writes must be JSON; this also gives clients a clear 415 error. */
export function requireJsonForWrites(req, res, next) {
  if (SAFE_METHODS.has(req.method) || req.method === 'DELETE') return next();
  if (req.is('application/json')) return next();

  return next(
    new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON body with Content-Type: application/json.'),
  );
}
