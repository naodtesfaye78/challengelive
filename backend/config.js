'use strict';

/**
 * config.js - reads settings from environment variables (never from code).
 * See README.md for what each one means.
 */

// Used ONLY when DEV_HARNESS=1 (the fake-Twitch test mode). Refused in production.
const DEV_SECRET_B64 = Buffer.from('dev-only-secret-dev-only-secret-0123456789').toString('base64');

function loadConfig(env) {
  const e = env || process.env;
  const production = e.NODE_ENV === 'production';
  const devHarness = e.DEV_HARNESS === '1';
  if (devHarness && production) throw new Error('DEV_HARNESS=1 is not allowed when NODE_ENV=production.');

  const raw = devHarness ? DEV_SECRET_B64 : e.TWITCH_EXTENSION_SECRET || '';
  const secretKeys = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Buffer.from(s, 'base64'));
  if (secretKeys.length === 0) {
    throw new Error('TWITCH_EXTENSION_SECRET is not set. Copy it from the Twitch Developer Console (Extension Settings > Extension Secrets).');
  }

  const adminKey = (e.ADMIN_KEY || '').trim();
  if (adminKey && adminKey.length < 16) throw new Error('ADMIN_KEY must be at least 16 characters long.');

  // Test-only: make countdowns shorter (e.g. 0.05 = 5% of the normal time).
  const scale = Number(e.DEV_TIMER_SCALE);
  const devTimerScale = devHarness && scale > 0 && scale <= 1 ? scale : 1;

  return Object.freeze({
    production,
    devHarness,
    devTimerScale,
    port: Number(e.PORT) || 3000,
    secretKeys,
    adminKey,
    clientId: (e.TWITCH_EXTENSION_CLIENT_ID || '').trim(),
    apiClientId: (e.TWITCH_API_CLIENT_ID || e.TWITCH_EXTENSION_CLIENT_ID || '').trim(),
    apiClientSecret: (e.TWITCH_API_CLIENT_SECRET || '').trim(),
    allowedOrigins: (e.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    publicUrl: (e.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    dataFile: e.DATA_FILE || './data/dareme.json',
    trustProxy: e.TRUST_PROXY !== '0',
  });
}

module.exports = { loadConfig, DEV_SECRET_B64 };
