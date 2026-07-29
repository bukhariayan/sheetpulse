'use strict';

/**
 * SheetPulse extension configuration template.
 *
 * Copy this file to `config.js` and fill in real values. `config.js` is
 * git-ignored so the real key never reaches the repo.
 *
 *   cp config.example.js config.js
 *
 * Generating the API key:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 * The value of API_KEY here MUST EXACTLY MATCH the `API_KEY=` line in
 * `backend/.env` — they are the one shared secret between server and client.
 *
 * Security model — read this before changing anything:
 *
 *  1. This key is shipped inside every install of the SheetPulse Chrome
 *     extension, so anyone who downloads the .crx can read it. Treat it as a
 *     low-trust secret, not a cryptographic secret.
 *  2. Real defence comes from layering, not the key itself:
 *       - CORS allowlist on the backend contains ONLY your specific
 *         chrome-extension://<id>, so non-extension browser contexts cannot
 *         make the request at all.
 *       - The Google service account has readonly Sheets scope and can only
 *         see sheets explicitly shared with its `client_email`.
 *       - The backend caps responses at 5000 rows and 30 req/min/IP.
 *     Together these keep the blast radius of a leaked key small.
 *  3. Rotate the key (in both `config.js` AND `backend/.env`) if you suspect
 *     abuse. There is no per-user key — one key ships to every user.
 */
window.SHEETPULSE_CONFIG = {
  // 32-byte hex. Replace with the same value as backend/.env.
  API_KEY: 'REPLACE_WITH_HEX_KEY_FROM_CRYPTO_RANDOM_BYTES_32',

  // Backend base URL.
  //   - Local dev:  http://localhost:3000
  //   - Production: https://your-backend.example.com  (HTTPS required)
  API_BASE: 'http://localhost:3000',
};
