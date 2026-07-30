'use strict';

// Centralised error handler. Logs full details server-side, returns a
// generic message to the client so we never leak upstream internals.
module.exports = function errorHandler(err, req, res, _next) {
  // eslint-disable-next-line no-console
  console.error(
    `[sheetpulse] ${req.method} ${req.originalUrl}:`,
    (err && err.stack) || err
  );
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal error' });
};
