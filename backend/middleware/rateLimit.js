'use strict';

const config = require('../config');

// In-memory IP -> timestamps[]. Trim entries older than 60s on each hit.
// TODO(scaling): replace with a Redis-backed limiter once we have
// multiple server instances.
const buckets = new Map();
const WINDOW_MS = 60 * 1000;
const CLEANUP_MS = 5 * 60 * 1000;

function clientIp(req) {
  // Single-operator MVP - the server has no proxy in front of it, so
  // req.ip (which reflects the socket peer by default) is fine.
  return req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
}

module.exports = function rateLimit(req, res, next) {
  const ip = clientIp(req);
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const cutoff = now - WINDOW_MS;
  while (arr.length && arr[0] < cutoff) arr.shift();

  if (arr.length >= config.RATE_LIMIT_PER_MIN) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'rate limit exceeded' });
  }
  arr.push(now);
  buckets.set(ip, arr);
  return next();
};

// Periodic cleanup so the Map cannot grow unbounded over time.
const cleanup = setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS;
  for (const [ip, arr] of buckets) {
    while (arr.length && arr[0] < cutoff) arr.shift();
    if (arr.length === 0) buckets.delete(ip);
  }
}, CLEANUP_MS);
cleanup.unref();
