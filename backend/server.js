'use strict';

const express = require('express');
const config = require('./config');
const corsMiddleware = require('./middleware/cors');
const rateLimit = require('./middleware/rateLimit');
const auth = require('./middleware/auth');
const errorHandler = require('./middleware/errorHandler');
const analyzeRouter = require('./routes/analyze');
const colorizeRouter = require('./routes/colorize');
const setupInfoRouter = require('./routes/setupInfo');

const app = express();

// Render terminates TLS in front of the app and forwards the request with
// X-Forwarded-For set to "<client_ip>, <render_edge_ip>".
//
// Express trust-proxy semantics:
//   - `true`  -> req.ip = LEFTMOST entry of XFF = the actual client.
//   - a number N -> req.ip = N-th entry from the RIGHT (rightmost is
//     closest to the app, so `1` would give us Render's edge, NOT the
//     client).
//
// We want the leftmost entry the proxy chain hands us, which on Render
// is the client. Without `trust proxy`, req.ip reflects Render's edge,
// collapsing every user into a single rate-limit bucket.
app.set('trust proxy', true);

// We only accept tiny JSON bodies ({spreadsheetId}).
app.use(express.json({ limit: '8kb' }));

// 1. CORS first: respond to preflight and gate origins.
app.use(corsMiddleware);

// 2. Rate limit + API-key gate scoped to /api/*.
app.use('/api', rateLimit);

// Public setup endpoint (no auth) - registered BEFORE the auth
// middleware so it isn't gated by the API key. Still CORS-gated to
// the extension origin and rate-limited like every /api/* path. The
// SA email it returns is not a credential; the spreadsheet still
// has to be explicitly shared with it before the SA can read it.
app.use('/api/setup-info', setupInfoRouter);

// Everything else under /api/ requires the extension's API key.
app.use('/api', auth);
app.use('/api/analyze', analyzeRouter);
app.use('/api/colorize', colorizeRouter);

// Health check (unauthenticated, useful for uptime monitoring).
app.get('/healthz', (_req, res) => {
  res.json({ ok: true });
});

// 404 fallback.
app.use((_req, res) => {
  res.status(404).json({ error: 'not found' });
});

// Centralized error handler (4-arg signature required by Express).
app.use(errorHandler);

// Always honour the PORT the host injects at runtime (Render sets this
// dynamically per service). Falls back to whatever config parsed from .env.
const listenPort = process.env.PORT
  ? parseInt(process.env.PORT, 10)
  : config.PORT;

if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
  console.error('[sheetpulse] invalid PORT: ' + JSON.stringify(process.env.PORT || config.PORT));
  process.exit(1);
}

const server = app.listen(listenPort, () => {
  // Startup banner. NEVER log secrets.
  const origins = [...config.ALLOWED_ORIGINS, ...config.DEV_ORIGINS];
  // eslint-disable-next-line no-console
  console.log('[sheetpulse] listening on :' + listenPort);
  // eslint-disable-next-line no-console
  console.log('[sheetpulse] CORS allowlist: ' + (origins.join(', ') || '(empty)'));
  // eslint-disable-next-line no-console
  console.log('[sheetpulse] rate limit: ' + config.RATE_LIMIT_PER_MIN + '/min/IP');
  // eslint-disable-next-line no-console
  console.log('[sheetpulse] sheet row cap: ' + config.SHEETS_MAX_ROWS);
});

// Graceful shutdown so Docker/k8s stop signals work properly.
function shutdown(sig) {
  // eslint-disable-next-line no-console
  console.log('[sheetpulse] received ' + sig + ', closing...');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
