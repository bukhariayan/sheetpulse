'use strict';

const crypto = require('crypto');
const config = require('../config');

// Compare X-API-Key in constant time to the configured API_KEY.
// Reject mismatches without leaking timing differences.
module.exports = function auth(req, res, next) {
  const provided = req.get('X-API-Key');
  if (!provided || typeof provided !== 'string') {
    return res.status(401).json({ error: 'missing API key' });
  }

  const expected = config.API_KEY;
  // Length check is fine in plain time - length is fixed.
  if (provided.length !== expected.length) {
    return res.status(401).json({ error: 'invalid API key' });
  }

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (!crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'invalid API key' });
  }
  return next();
};
