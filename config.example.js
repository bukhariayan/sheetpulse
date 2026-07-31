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
 *  1. Primary auth is Google OAuth: the extension uses
 *     chrome.identity.getAuthToken() to get a user-scoped access token.
 *     The backend uses that token to read the user's sheet directly —
 *     no service-account sharing needed.
 *  2. The API key is a fallback gate. If the user declines OAuth (or
 *     runs an older extension version), the backend falls back to its
 *     service account.
 *  3. Real defence comes from layering:
 *       - CORS allowlist on the backend contains ONLY your specific
 *         chrome-extension://<id>, so non-extension browser contexts
 *         cannot make the request at all.
 *       - The Google OAuth scope is spreadsheets.readonly.
 *       - The backend caps responses at 5000 rows and 30 req/min/IP.
 *     Together these keep the blast radius small.
 *  4. Rotate the API key (in both `config.js` AND `backend/.env`) if
 *     you suspect abuse.
 */
window.SHEETPULSE_CONFIG = {
  // 32-byte hex. Replace with the same value as backend/.env.
  API_KEY: 'REPLACE_WITH_HEX_KEY_FROM_CRYPTO_RANDOM_BYTES_32',

  // Backend base URL.
  //   - Local dev:  http://localhost:3000
  //   - Production: https://your-backend.example.com  (HTTPS required)
  API_BASE: 'http://localhost:3000',
};
