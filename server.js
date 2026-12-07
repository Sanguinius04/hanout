import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './src/config.js';
import { EventHub } from './src/events.js';
import { createApp } from './src/app.js';
import { Store } from './src/store.js';

function dashboardUrl(host, port) {
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  return `http://${displayHost}:${port}`;
}

async function main() {
  const config = loadConfig();
  const store = new Store({ dataDir: config.dataDir });
  await store.init();

  const hub = new EventHub();
  const app = createApp({ config, store, hub });

  if (!fs.existsSync(path.join(config.publicDir, 'styles.css'))) {
    console.warn('[warn] public/styles.css is missing. Run `npm run build:css`.');
  }

  const server = app.listen(config.port, config.host);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const url = dashboardUrl(config.host, config.port);
  console.log('');
  console.log(`  hanout  v0.1`);
  console.log(`  dashboard  ${url}`);
  console.log(`  webhook    ${url}/api/orders`);
  console.log(`  store      ${store.filePath}`);
  console.log(
    `  auth       ${config.authMode === 'off' ? 'OFF (development only)' : `basic (${config.dashboardUser})`}`,
  );

  if (config.dashboardPasswordIsDefault || config.webhookSecretIsDefault || config.authMode === 'off') {
    console.log('');
    console.log('  ⚠ Development setup:');
    if (config.authMode === 'off') {
      console.log('    dashboard auth is OFF');
    } else if (config.dashboardPasswordIsDefault) {
      console.log(`    login    ${config.dashboardUser} / hanout`);
    }
    if (config.webhookSecretIsDefault) {
      console.log('    secret   dev-webhook-secret');
    }
    console.log('    Set DASHBOARD_PASSWORD and WEBHOOK_SECRET in .env before exposing this server.');
  }
  console.log('');

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received — shutting down…`);

    hub.close();
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 3_000);
      timeout.unref?.();
      server.close(resolve);
    });
    await store.close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`Failed to start Hanout: ${err.message}`);
  if (process.env.DEBUG) console.error(err);
  process.exit(1);
});
