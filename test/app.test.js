import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { findWilaya, WILAYAS } from '../src/data/wilayas.js';
import { EventHub } from '../src/events.js';
import { createRateLimiter } from '../src/security.js';
import { Store } from '../src/store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER = 'test-owner';
const PASSWORD = 'correct-horse-battery-staple';
const SECRET = 'test-webhook-secret-0123456789';
const BASIC = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;

let server;
let baseUrl;
let store;
let hub;
let tempDir;

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hanout-test-'));
  store = new Store({ dataDir: tempDir });
  await store.init();
  hub = new EventHub();

  const config = {
    production: false,
    authMode: 'basic',
    dashboardUser: USER,
    dashboardPassword: PASSWORD,
    webhookSecret: SECRET,
    publicDir: path.join(ROOT, 'public'),
    trustProxy: false,
    logRequests: false,
  };

  const app = createApp({ config, store, hub });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  hub.close();
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  await store.close();
  await fs.rm(tempDir, { recursive: true, force: true });
});

function headers({ auth = false, csrf = false, webhook = false } = {}) {
  const result = { Accept: 'application/json' };
  if (auth) result.Authorization = BASIC;
  if (csrf) result['X-Requested-With'] = 'hanout-dashboard';
  if (webhook) result['X-Webhook-Secret'] = SECRET;
  return result;
}

async function api(
  pathname,
  {
    method = 'GET',
    auth = false,
    csrf = false,
    webhook = false,
    body,
    rawBody,
    contentType,
  } = {},
) {
  const requestHeaders = headers({ auth, csrf, webhook });
  const hasBody = body !== undefined || rawBody !== undefined;
  if (hasBody) requestHeaders['Content-Type'] = contentType || 'application/json';

  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: requestHeaders,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Static assets and plain-text errors are not JSON.
  }
  return { response, json, text };
}

async function readSseFrame(reader, state, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const boundary = state.buffer.indexOf('\n\n');
    if (boundary !== -1) {
      const frame = state.buffer.slice(0, boundary);
      state.buffer = state.buffer.slice(boundary + 2);
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) return JSON.parse(data);
      continue;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Timed out waiting for an SSE event.');

    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out reading SSE.')), remaining);
        timer.unref?.();
      }),
    ]);

    if (result.done) throw new Error('SSE stream closed unexpectedly.');
    state.buffer += state.decoder.decode(result.value, { stream: true });
  }
}

test('security headers, health and dashboard auth', async () => {
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(health.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(health.headers.get('x-powered-by'), null);

  const denied = await api('/');
  assert.equal(denied.response.status, 401);
  assert.match(denied.response.headers.get('www-authenticate'), /Basic realm="Hanout dashboard"/);

  const page = await fetch(`${baseUrl}/`, { headers: headers({ auth: true }) });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /<title>Orders · Hanout<\/title>/);

  const styles = await fetch(`${baseUrl}/styles.css`, { headers: headers({ auth: true }) });
  assert.equal(styles.status, 200);
  assert.match(styles.headers.get('content-type'), /text\/css/);
});

test('dashboard APIs require authentication and expose rate-limit headers', async () => {
  const ordersDenied = await api('/api/orders');
  assert.equal(ordersDenied.response.status, 401);
  assert.equal(ordersDenied.json.error.code, 'UNAUTHORIZED');

  const productsDenied = await api('/api/products');
  assert.equal(productsDenied.response.status, 401);

  const orders = await api('/api/orders', { auth: true });
  assert.equal(orders.response.status, 200);
  assert.deepEqual(orders.json.orders, []);
  assert.equal(orders.response.headers.get('x-ratelimit-limit'), '240');

  const products = await api('/api/products', { auth: true });
  assert.equal(products.response.status, 200);
  assert.deepEqual(products.json.products, []);
});

test('webhook authenticates, normalizes an order and is idempotent', async () => {
  const payload = {
    customer_name: 'Amina Benali',
    phone: '0551 23 45 67',
    wilaya: '16',
    product: 'Tote bag',
    price: '4 500',
    quantity: 2,
    source: 'WhatsApp',
    notes: 'Leave at the door.',
    external_id: 'ext-1',
  };

  const denied = await api('/api/orders', { method: 'POST', body: payload });
  assert.equal(denied.response.status, 401);
  assert.equal(denied.json.error.code, 'INVALID_WEBHOOK_SECRET');

  const created = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: payload,
    contentType: 'application/json',
  });
  assert.equal(created.response.status, 201);

  const order = created.json.order;
  assert.equal(created.json.duplicate, false);
  assert.equal(order.customerName, 'Amina Benali');
  assert.equal(order.phone, '+213551234567');
  assert.equal(order.wilaya, 'Alger');
  assert.equal(order.wilayaCode, 16);
  assert.equal(order.product, 'Tote bag');
  assert.equal(order.unitPrice, 4_500);
  assert.equal(order.quantity, 2);
  assert.equal(order.total, 9_000);
  assert.equal(order.status, 'pending');
  assert.equal(order.source, 'whatsapp');
  assert.equal(order.externalId, 'ext-1');
  assert.equal(order.notes, 'Leave at the door.');
  assert.equal(created.response.headers.get('x-ratelimit-limit'), '90');

  const duplicate = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: { ...payload, price: 99, quantity: 1 },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.json.duplicate, true);
  assert.equal(duplicate.json.order.id, order.id);
  assert.equal(duplicate.json.order.total, 9_000);

  const bearerResponse = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SECRET}`,
    },
    body: JSON.stringify({
      customer_name: 'Bearer Test',
      phone: '+213661112233',
      wilaya: 'Oran',
      product: 'Mug',
      price: 1200,
    }),
  });
  assert.equal(bearerResponse.status, 201);

  const list = await api('/api/orders', { auth: true });
  assert.equal(list.json.orders.length, 2);
});

test('invalid payloads return precise 4xx errors', async () => {
  const missingName = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: { phone: '0551234567', wilaya: 'Alger', product: 'X', price: 1 },
  });
  assert.equal(missingName.response.status, 422);
  assert.equal(missingName.json.error.fields.customer_name, 'Required.');

  const badWilaya = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Test Client',
      phone: '0551234567',
      wilaya: '999',
      product: 'X',
      price: 1,
    },
  });
  assert.equal(badWilaya.response.status, 422);
  assert.ok(badWilaya.json.error.fields.wilaya);

  const badPhone = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Test Client',
      phone: '123',
      wilaya: 'Alger',
      product: 'X',
      price: 1,
    },
  });
  assert.equal(badPhone.response.status, 422);
  assert.ok(badPhone.json.error.fields.phone);

  const missingPrice = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Test Client',
      phone: '0551234567',
      wilaya: 'Alger',
      product: 'Not in the catalog',
    },
  });
  assert.equal(missingPrice.response.status, 422);
  assert.ok(missingPrice.json.error.fields.price);

  const badQuantity = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Test Client',
      phone: '0551234567',
      wilaya: 'Alger',
      product: 'X',
      price: 1,
      quantity: 0,
    },
  });
  assert.equal(badQuantity.response.status, 422);
  assert.ok(badQuantity.json.error.fields.quantity);

  const malformed = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    rawBody: '{"customer_name":',
    contentType: 'application/json',
  });
  assert.equal(malformed.response.status, 400);
  assert.equal(malformed.json.error.code, 'INVALID_JSON');

  const wrongType = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    rawBody: 'hello',
    contentType: 'text/plain',
  });
  assert.equal(wrongType.response.status, 415);
  assert.equal(wrongType.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');
});

test('dashboard mutations enforce the CSRF header and status rules', async () => {
  const list = await api('/api/orders', { auth: true });
  const order = list.json.orders.find((item) => item.externalId === 'ext-1');
  assert.ok(order);

  const noCsrf = await api(`/api/orders/${order.id}`, {
    method: 'PATCH',
    auth: true,
    body: { status: 'confirmed' },
  });
  assert.equal(noCsrf.response.status, 403);
  assert.equal(noCsrf.json.error.code, 'CSRF_CHECK_FAILED');

  const invalid = await api(`/api/orders/${order.id}`, {
    method: 'PATCH',
    auth: true,
    csrf: true,
    body: { status: 'lost' },
  });
  assert.equal(invalid.response.status, 422);

  const updated = await api(`/api/orders/${order.id}`, {
    method: 'PATCH',
    auth: true,
    csrf: true,
    body: { status: 'Confirmed' },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.json.order.status, 'confirmed');

  const missing = await api('/api/orders/ord_missing', {
    method: 'PATCH',
    auth: true,
    csrf: true,
    body: { status: 'shipped' },
  });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.json.error.code, 'ORDER_NOT_FOUND');

  const noAuth = await api(`/api/orders/${order.id}`, {
    method: 'PATCH',
    csrf: true,
    body: { status: 'pending' },
  });
  assert.equal(noAuth.response.status, 401);
});

test('catalog CRUD works and orders keep a price snapshot', async () => {
  const created = await api('/api/products', {
    method: 'POST',
    auth: true,
    csrf: true,
    body: { name: 'Tote bag', price: 5_000, active: true },
  });
  assert.equal(created.response.status, 201);
  const product = created.json.product;
  assert.equal(product.price, 5_000);
  assert.equal(product.active, true);

  const duplicate = await api('/api/products', {
    method: 'POST',
    auth: true,
    csrf: true,
    body: { name: '  tote   BAG ', price: 9_999 },
  });
  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.json.error.code, 'PRODUCT_EXISTS');

  const orderWithCatalogPrice = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Catalog Price',
      phone: '0770112233',
      wilaya: 'Béjaïa',
      product_id: product.id,
      quantity: 2,
    },
  });
  assert.equal(orderWithCatalogPrice.response.status, 201);
  assert.equal(orderWithCatalogPrice.json.order.unitPrice, 5_000);
  assert.equal(orderWithCatalogPrice.json.order.total, 10_000);
  assert.equal(orderWithCatalogPrice.json.order.productId, product.id);
  assert.equal(orderWithCatalogPrice.json.order.wilaya, 'Béjaïa');
  assert.equal(orderWithCatalogPrice.json.order.wilayaCode, 6);

  const updated = await api(`/api/products/${product.id}`, {
    method: 'PATCH',
    auth: true,
    csrf: true,
    body: { price: 6_000, active: false },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.json.product.price, 6_000);
  assert.equal(updated.json.product.active, false);

  const inactive = await api('/api/orders', {
    method: 'POST',
    webhook: true,
    body: {
      customer_name: 'Inactive Product',
      phone: '0770112233',
      wilaya: 'Alger',
      product_id: product.id,
    },
  });
  assert.equal(inactive.response.status, 422);
  assert.match(inactive.json.error.message, /not currently available/i);

  const list = await api('/api/orders', { auth: true });
  const snapshot = list.json.orders.find(
    (item) => item.externalId === null && item.customerName === 'Catalog Price',
  );
  assert.ok(snapshot);
  assert.equal(snapshot.unitPrice, 5_000);

  const removed = await api(`/api/products/${product.id}`, {
    method: 'DELETE',
    auth: true,
    csrf: true,
  });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.json.productId, product.id);

  const removedAgain = await api(`/api/products/${product.id}`, {
    method: 'DELETE',
    auth: true,
    csrf: true,
  });
  assert.equal(removedAgain.response.status, 404);
});

test('all 58 wilayas resolve by name, accent, code and common alias', () => {
  assert.equal(WILAYAS.length, 58);
  assert.equal(new Set(WILAYAS.map((wilaya) => wilaya.code)).size, 58);
  assert.equal(findWilaya('Béjaïa').code, 6);
  assert.equal(findWilaya('bejaia').code, 6);
  assert.equal(findWilaya('06').code, 6);
  assert.equal(findWilaya(16).code, 16);
  assert.equal(findWilaya('Algiers').code, 16);
  assert.equal(findWilaya('Sidi Bel Abbès').code, 22);
  assert.equal(findWilaya('El Menia').code, 58);
  assert.equal(findWilaya('In Salah').code, 53);
  assert.equal(findWilaya('Not a wilaya'), null);
});

test('the rate limiter rejects requests over its window', async () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
  const responseHeaders = {};
  const res = {
    setHeader(name, value) {
      responseHeaders[name] = value;
    },
  };
  const req = { ip: '203.0.113.7', socket: { remoteAddress: '203.0.113.7' } };

  const callLimiter = () =>
    new Promise((resolve) => {
      limiter(req, res, (error) => resolve(error));
    });

  assert.equal(await callLimiter(), undefined);
  assert.equal(await callLimiter(), undefined);
  assert.equal(responseHeaders['X-RateLimit-Remaining'], '0');

  const blocked = await callLimiter();
  assert.equal(blocked.status, 429);
  assert.equal(blocked.code, 'RATE_LIMITED');
  assert.ok(responseHeaders['Retry-After']);
});

test('SSE pushes new orders to connected dashboards', async () => {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, {
    headers: { ...headers({ auth: true }), Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-cache, no-transform');

  const reader = response.body.getReader();
  const state = { buffer: '', decoder: new TextDecoder() };

  try {
    const hello = await readSseFrame(reader, state);
    assert.equal(hello.type, 'hello');

    const created = await api('/api/orders', {
      method: 'POST',
      webhook: true,
      body: {
        customer_name: 'SSE Customer',
        phone: '0555000111',
        wilaya: 'Oran',
        product: 'Live item',
        price: 2_200,
        external_id: 'sse-event-1',
      },
    });
    assert.equal(created.response.status, 201);

    const event = await readSseFrame(reader, state);
    assert.equal(event.type, 'order.created');
    assert.equal(event.order.id, created.json.order.id);
    assert.equal(event.order.customerName, 'SSE Customer');
  } finally {
    controller.abort();
    try {
      await reader.cancel();
    } catch {
      // The stream is already aborted.
    }
  }
});
