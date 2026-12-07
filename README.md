# Hanout

A tiny, fast order inbox for small stores selling on WhatsApp and Instagram.

Hanout is a single-owner dashboard: incoming orders are appended automatically by a
token-protected webhook, and the owner can move them through **Pending → Confirmed →
Shipped** while keeping the product catalog and prices up to date.

No CDN, no client framework, no tracker, no build step required to run it. The page is
plain HTML, a small vanilla JavaScript module and locally compiled Tailwind CSS.

---

## Highlights

- **Instant webhook intake** — `POST /api/orders` validates and appends an order in one trip.
- **Live dashboard** — orders appear without a refresh through Server-Sent Events.
- **Catalog manager** — create, rename, reprice, hide or delete products from the UI.
- **Price snapshots** — an order keeps the price it was placed at, even after the catalog changes.
- **58 wilayas** — accepts names (`Béjaïa`, `bejaia`), codes (`06`) or common aliases.
- **Small footprint** — Express serves everything; the client has no dependencies.
- **Practical security** — HTTP Basic auth, webhook tokens, CSRF protection, rate limits,
  API validation and a strict Content Security Policy.
- **Durable MVP storage** — a single JSON file with atomic, serialized writes.

---

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node.js 20.19+ (tested on Node 26) |
| Server | Express 5 |
| Storage | JSON file (`data/db.json`) with in-memory reads |
| Frontend | HTML + vanilla ES modules |
| Styles | Tailwind CSS 4, compiled locally with `@tailwindcss/cli` |
| Live updates | Server-Sent Events |
| Tests | Node's built-in test runner |

---

## Quick start

```powershell
cd hanout
npm install
Copy-Item .env.example .env
```

Edit `.env` and change `DASHBOARD_PASSWORD` and `WEBHOOK_SECRET`. You can generate a
strong webhook secret with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
```

Then build the stylesheet, optionally load the demo catalog, and start:

```powershell
npm run build:css
npm run seed      # optional: 9 demo orders + 6 products
npm start
```

Open <http://localhost:3000> and sign in with the credentials from `.env`.

The compiled `public/styles.css` is already included. Rebuild it after changing
`styles/input.css`. If you skip `.env` entirely, development falls back to the local
defaults below; that is convenient, but do not expose that setup to a network.

| Development default | Value |
| --- | --- |
| Dashboard login | `owner` / `hanout` |
| Webhook secret | `dev-webhook-secret` |
| Data file | `data/db.json` |

The server prints a warning while any insecure default is active.

---

## Project structure

```text
hanout/
├── server.js                 # boot, listen, graceful shutdown
├── package.json
├── .env.example
├── README.md
├── data/
│   └── db.json               # local database (created on first run)
├── public/
│   ├── index.html            # dashboard shell, dialogs, SVG sprite
│   ├── app.js                # state, rendering, API calls, SSE
│   ├── styles.css            # compiled Tailwind output
│   └── favicon.svg
├── scripts/
│   └── seed.js               # demo data / empty store
├── src/
│   ├── app.js                # Express app and middleware wiring
│   ├── config.js             # .env loader and production guards
│   ├── errors.js             # HttpError and central error handler
│   ├── events.js             # SSE client hub
│   ├── security.js           # auth, CSRF, headers, rate limits
│   ├── store.js              # atomic JSON persistence
│   ├── validation.js         # order/product validation and normalization
│   ├── data/
│   │   └── wilayas.js        # 58 wilayas and alias resolution
│   └── routes/
│       ├── orders.js         # webhook, list, status update
│       └── products.js       # catalog CRUD
├── styles/
│   └── input.css             # Tailwind source + component styles
└── test/
    └── app.test.js           # integration and unit tests
```

---

## Configuration

All values are read from `.env` (or the real process environment, which wins).

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` enables security guards and HSTS. |
| `HOST` | `127.0.0.1` | Set `0.0.0.0` inside a container or reverse-proxy host. |
| `PORT` | `3000` | HTTP port. |
| `AUTH_MODE` | `basic` | `basic` or `off`. `off` is refused in production. |
| `DASHBOARD_USER` | `owner` | Basic auth username. |
| `DASHBOARD_PASSWORD` | `hanout` in dev | At least 12 characters in production. |
| `WEBHOOK_SECRET` | `dev-webhook-secret` in dev | At least 24 characters in production. |
| `DATA_DIR` | `data` | Relative paths resolve from the `hanout/` folder. |
| `TRUST_PROXY` | `0` | Set to `1` behind a trusted reverse proxy so rate limits see real IPs. |
| `LOG_REQUESTS` | `1` | Set to `0` to silence API request logs. |

Production refuses to start with `AUTH_MODE=off`, a short password, a short webhook
secret, or a missing user/secret.

---

## Sending orders

### Authentication

Use either header:

```http
X-Webhook-Secret: <WEBHOOK_SECRET>
```

or:

```http
Authorization: Bearer <WEBHOOK_SECRET>
```

`Content-Type: application/json` is required.

### Recommended payload: catalog product

Send a `product_id` and let Hanout use the current catalog name and price:

```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: dev-webhook-secret" \
  -d '{
    "customer_name": "Amina Benali",
    "phone": "0551 23 45 67",
    "wilaya": "Alger",
    "product_id": "prd_demo_tote",
    "quantity": 2,
    "source": "whatsapp",
    "notes": "Livraison après 17h.",
    "external_id": "wa-message-8421"
  }'
```

### Fallback payload: product name + price

Useful for an ad-hoc product that is not in the catalog yet, or for an existing bot
that already sends a price:

```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: dev-webhook-secret" \
  -d '{
    "customer_name": "Yasmine Kaci",
    "phone": "+213 661 98 84 42",
    "wilaya": "Oran",
    "product": "Tote bag en cuir",
    "price": "6 500",
    "quantity": 1,
    "source": "instagram"
  }'
```

If `product` matches a catalog name (case and accent insensitive), Hanout links the
order to that product. If the product is hidden, the webhook returns `422` and does not
create the order.

### Fields

| Field | Required | Notes |
| --- | --- | --- |
| `customer_name` | yes | 2–80 characters. |
| `phone` | yes | Local or international. Normalized to E.164 (`+213...`). |
| `wilaya` | yes | Name, code (`1`–`58`) or alias. |
| `product_id` | one of product/product_id | Catalog id. Takes precedence. |
| `product` | one of product/product_id | Free-form name; matched to the catalog when possible. |
| `price` | unless catalog product | Whole DZD. Accepts `4500`, `"4 500"`, `"4,500.00"`. |
| `quantity` | no | Integer 1–99. Defaults to `1`. |
| `source` | no | `whatsapp`, `instagram` (or `wa`, `ig`, `insta`); anything else becomes `other`. Defaults to `whatsapp`. |
| `notes` | no | Up to 500 characters; newlines preserved. |
| `external_id` | no | Up to 120 characters. Re-sending the same id is a no-op. |

Responses:

- `201 Created` — `{ "ok": true, "order": {...}, "duplicate": false }`
- `200 OK` — a duplicate `external_id`; the original order is returned with `"duplicate": true`
- `401` — missing/invalid webhook credentials
- `415` / `422` — wrong content type or invalid fields, with a `fields` object

Every order starts as **pending**. Prices and quantities are snapshotted, so later catalog
changes never rewrite historical orders.

### Sending a test from PowerShell

```powershell
$body = @{
  customer_name = 'Test Client'
  phone         = '0551 23 45 67'
  wilaya        = 'Alger'
  product       = 'Tote bag en cuir'
  price         = 6500
} | ConvertTo-Json

Invoke-RestMethod http://localhost:3000/api/orders `
  -Method Post `
  -ContentType 'application/json' `
  -Headers @{ 'X-Webhook-Secret' = 'dev-webhook-secret' } `
  -Body $body
```

---

## Dashboard

- **Orders** — stats, search by customer/phone/product, status filters and inline status
  selects. New orders stream in automatically; the toast offers a jump to the newest order.
- **Catalog** — search products, add a product, edit name/price/availability, or delete.
  A hidden product stays in historical orders but cannot be ordered again.
- **Live indicator** — `Live`, `Connecting` or `Offline`. On reconnect the client refetches
  the whole state, covering any events missed while disconnected.

Useful shortcuts: `/` focuses search. `Esc` closes an open dialog and clears the search
field when it has focus.

### Dashboard API

These endpoints use Basic auth. Mutations also require:

```http
X-Requested-With: hanout-dashboard
```

That custom header is the CSRF defence: a cross-origin HTML form cannot set it, and the
API never sends permissive CORS headers.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/orders` | List all orders, newest first. |
| `PATCH` | `/api/orders/:id` | Body: `{ "status": "confirmed" }` (`pending`, `confirmed`, `shipped`). |
| `GET` | `/api/products` | List the catalog. |
| `POST` | `/api/products` | Body: `{ "name": "...", "price": 4500, "active": true }`. |
| `PATCH` | `/api/products/:id` | Change one or more of `name`, `price`, `active`. |
| `DELETE` | `/api/products/:id` | Remove a product; past orders keep their snapshot. |
| `GET` | `/api/events` | SSE stream used by the dashboard. |
| `GET` | `/healthz` | Public health check (no dashboard data). |

Rate limits: **90 requests/minute** for the webhook and **240 requests/minute** for the
dashboard API, per IP. Limits are in memory and per process.

---

## Data and scaling

`data/db.json` holds `{ version, orders, products }`. The whole dataset is loaded into
memory at boot. Every mutation is written to a temporary file and atomically renamed
before the request succeeds; writes are serialized, so two simultaneous webhooks cannot
interleave. The file is created with owner-only permissions where the OS supports it.

Back it up by copying:

```powershell
Copy-Item data/db.json "data\db-$(Get-Date -Format yyyyMMdd-HHmmss).json"
```

This is intentionally an MVP store. It is comfortable for a single shop with a few
thousand orders. When you need multiple processes, large histories or reporting, move
the methods in `src/store.js` to SQLite (recommended next step) or Postgres. The routes,
validation and SSE fan-out do not need to change.

To reset the local data:

```powershell
npm run seed             # demo data
npm run seed -- --empty  # blank store
```

Stop the server first; it keeps its data in memory. Seeding refuses to overwrite a
`NODE_ENV=production` database unless you add `--force`.

---

## Security notes

- **Use HTTPS in production.** Basic auth sends credentials with every request; terminate
  TLS at the app or at a trusted proxy.
- Change the dashboard password and webhook secret before exposure. The server refuses
  weak values when `NODE_ENV=production`.
- Webhook credentials are compared in constant time and are never logged.
- Dashboard auth is applied to the page, static assets and all dashboard APIs. The only
  public endpoints are `/healthz` and the token-protected webhook.
- The strict CSP allows only same-origin scripts/styles, no inline code and no third
  parties. Other headers include `X-Frame-Options: DENY`, `nosniff`, a no-referrer policy,
  and `noindex` for the admin UI.
- All order and catalog writes are validated server-side; the client never patches data
  directly into the store.
- There is no account system: one owner, one password. Put it behind a VPN or an access
  proxy if you need multiple users or audit trails.

---

## Development

```powershell
npm run dev        # server with Node watch mode
npm run watch:css  # Tailwind rebuild on changes (second terminal)
npm test
```

`npm test` starts the app on a random port with a temporary data directory and covers:

- security headers, healthcheck and Basic auth
- rate-limit enforcement
- webhook secret auth (header and Bearer), validation and idempotency
- phone/wilaya/price normalization
- CSRF enforcement and status transitions
- catalog CRUD, duplicate names, inactive products and price snapshots
- all 58 wilayas
- SSE delivery of new orders

The front end is intentionally build-free apart from Tailwind. `public/app.js` is a
single ES module grouped by state, rendering, dialogs, toasts and networking.

---

## Production checklist

1. Set `NODE_ENV=production`, a strong `DASHBOARD_PASSWORD` and a long `WEBHOOK_SECRET`.
2. Keep `AUTH_MODE=basic`.
3. Set `HOST=0.0.0.0` only when a reverse proxy or container needs it; set `TRUST_PROXY=1`
   behind that trusted proxy.
4. Run behind HTTPS, for example Caddy/nginx, with the app bound to localhost.
5. Persist `DATA_DIR` on a real volume and schedule backups of `db.json`.
6. Run with a process supervisor (`systemd`, Docker restart policy, PM2, etc.).
7. Put monitoring on `/healthz`; it returns `{ "ok": true }`.

### Troubleshooting

- **Styles look unstyled** — run `npm run build:css`; the server warns if
  `public/styles.css` is missing.
- **Port already in use** — stop the other process or change `PORT`.
- **Orders disappeared after seeding** — the running server still has the old in-memory
  dataset. Restart it after seeding.
- **Webhook says 422** — read `error.fields`; it names the missing or invalid field.
- **SSE stays on “Connecting”** — check that the reverse proxy does not buffer
  `text/event-stream`; the app already sends `X-Accel-Buffering: no`.

---

Built as a lean starting point: replace the JSON store when you outgrow it, keep the
interface fast, and let the orders flow in.
