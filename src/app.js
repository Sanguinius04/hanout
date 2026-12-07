import express from 'express';
import { errorHandler, HttpError } from './errors.js';
import { EventHub } from './events.js';
import { createOrderHandlers } from './routes/orders.js';
import { createProductHandlers } from './routes/products.js';
import {
  createRateLimiter,
  requireDashboardAuth,
  requireDashboardCsrf,
  requireJsonForWrites,
  requireWebhookAuth,
  securityHeaders,
} from './security.js';

function requestLogger() {
  return (req, res, next) => {
    const isApi = req.path.startsWith('/api') || req.path === '/healthz';
    if (!isApi || req.path === '/api/events') return next();

    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      console.log(`${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${ms.toFixed(0)}ms`);
    });
    next();
  };
}

/**
 * Build the Express app. Dependencies are injected so tests can use a temp
 * store and production boot can stay tiny.
 */
export function createApp({ config, store, hub = new EventHub() }) {
  const app = express();
  app.disable('x-powered-by');

  if (config.trustProxy) app.set('trust proxy', 1);

  const orders = createOrderHandlers(store);
  const products = createProductHandlers(store);

  const webhookLimiter = createRateLimiter({ windowMs: 60_000, max: 90 });
  const dashboardLimiter = createRateLimiter({ windowMs: 60_000, max: 240 });

  app.use(securityHeaders(config));
  if (config.logRequests) app.use(requestLogger());

  app.use(express.json({ limit: '32kb' }));
  app.use('/api', requireJsonForWrites);

  app.get('/healthz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Public (token-protected) webhook. Must be registered before dashboard auth.
  app.post(
    '/api/orders',
    webhookLimiter,
    requireWebhookAuth(config.webhookSecret),
    orders.create,
  );

  // Everything below this line is dashboard-only.
  app.use('/api', dashboardLimiter);
  app.use(requireDashboardAuth(config));
  app.use(requireDashboardCsrf);

  app.get('/api/orders', orders.list);
  app.patch('/api/orders/:id', orders.updateStatus);
  app.get('/api/events', (req, res) => hub.connect(req, res));

  app.get('/api/products', products.list);
  app.post('/api/products', products.create);
  app.patch('/api/products/:id', products.update);
  app.delete('/api/products/:id', products.remove);

  app.use('/api', (req, res, next) => {
    next(new HttpError(404, 'NOT_FOUND', 'API route not found.'));
  });

  app.use(
    express.static(config.publicDir, {
      dotfiles: 'ignore',
      etag: true,
      index: 'index.html',
      setHeaders(res) {
        // Assets are not content-hashed yet, so always revalidate. ETags make
        // repeat visits cheap 304s without risking stale UI after an update.
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  app.use(errorHandler);

  // Fan out domain events to every connected dashboard.
  store.on('order.created', (order) => hub.broadcast({ type: 'order.created', order }));
  store.on('order.updated', (order) => hub.broadcast({ type: 'order.updated', order }));
  store.on('product.created', (product) =>
    hub.broadcast({ type: 'product.created', product }),
  );
  store.on('product.updated', (product) =>
    hub.broadcast({ type: 'product.updated', product }),
  );
  store.on('product.deleted', (product) =>
    hub.broadcast({ type: 'product.deleted', productId: product.id }),
  );

  return app;
}
