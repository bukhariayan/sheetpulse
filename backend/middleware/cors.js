'use strict';

const config = require('../config');

const allowed = new Set([...config.ALLOWED_ORIGINS, ...config.DEV_ORIGINS]);

function isAllowed(origin) {
  if (!origin) return false;
  return allowed.has(origin);
}

module.exports = function corsMiddleware(req, res, next) {
  const origin = req.get('Origin');

  // Echo back the ALLOWED origin. Never '*' - browsers refuse that
  // when the request sends custom headers like X-API-Key.
  if (origin && isAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    // Preflight for POST /api/analyze with Content-Type, X-API-Key, and
    // the optional Authorization (Bearer Google OAuth token) header.
    if (origin && isAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-API-Key, Authorization'
      );
      res.setHeader('Access-Control-Max-Age', '600');
    }
    return res.status(204).end();
  }
  return next();
};
