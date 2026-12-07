import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/**
 * Tiny .env loader. Keeps the dependency tree small and works on every
 * currently supported Node.js version (no --env-file flag required).
 * Real environment variables always win over values from .env.
 */
export function loadDotEnv() {
  const file = path.join(ROOT_DIR, '.env');
  let raw;

  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }

  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;

    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;

    let value = rawValue.trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"));

    if (quoted) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    }

    process.env[key] = value;
  }
}

function integerFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new Error(`${name} must be an integer.`);
  }
  return value;
}

function booleanFromEnv(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

/**
 * Load and validate configuration. In development, safe-ish defaults keep the
 * first run frictionless. Production refuses to boot with weak/missing secrets.
 */
export function loadConfig() {
  loadDotEnv();

  const production = (process.env.NODE_ENV || 'development') === 'production';
  const port = integerFromEnv('PORT', 3000);
  if (port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');

  const authMode = (process.env.AUTH_MODE || 'basic').trim().toLowerCase();
  if (!['basic', 'off'].includes(authMode)) {
    throw new Error('AUTH_MODE must be either "basic" or "off".');
  }
  if (production && authMode === 'off') {
    throw new Error('AUTH_MODE=off is not allowed in production.');
  }

  const defaults = {
    dashboardUser: 'owner',
    dashboardPassword: 'hanout',
    webhookSecret: 'dev-webhook-secret',
  };

  const dashboardUser = process.env.DASHBOARD_USER || (production ? '' : defaults.dashboardUser);
  const dashboardPassword =
    process.env.DASHBOARD_PASSWORD || (production ? '' : defaults.dashboardPassword);
  const webhookSecret =
    process.env.WEBHOOK_SECRET || (production ? '' : defaults.webhookSecret);

  if (!dashboardUser) throw new Error('DASHBOARD_USER is required in production.');
  if (dashboardUser.includes(':')) {
    throw new Error('DASHBOARD_USER cannot contain a colon.');
  }

  if (authMode === 'basic') {
    if (!dashboardPassword) throw new Error('DASHBOARD_PASSWORD is required in production.');
    if (production && dashboardPassword.length < 12) {
      throw new Error('DASHBOARD_PASSWORD must be at least 12 characters in production.');
    }
  }

  if (!webhookSecret) throw new Error('WEBHOOK_SECRET is required.');
  if (production && webhookSecret.length < 24) {
    throw new Error('WEBHOOK_SECRET must be at least 24 characters in production.');
  }

  const dataDirRaw = process.env.DATA_DIR || 'data';
  const dataDir = path.isAbsolute(dataDirRaw)
    ? dataDirRaw
    : path.resolve(ROOT_DIR, dataDirRaw);

  return {
    production,
    host: process.env.HOST || '127.0.0.1',
    port,
    authMode,
    dashboardUser,
    dashboardPassword,
    webhookSecret,
    dataDir,
    publicDir: path.join(ROOT_DIR, 'public'),
    trustProxy: booleanFromEnv('TRUST_PROXY', false),
    logRequests: booleanFromEnv('LOG_REQUESTS', true),
    dashboardPasswordIsDefault: dashboardPassword === defaults.dashboardPassword,
    webhookSecretIsDefault: webhookSecret === defaults.webhookSecret,
  };
}
