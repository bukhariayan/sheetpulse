'use strict';

const fs = require('fs');
const path = require('path');

// Tiny .env parser. We avoid a hard dep on `dotenv` so contributors can
// see exactly how env values are loaded. Quoted values have their
// surrounding quotes stripped; everything else is treated literally.
(function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
})();

function fail(msg) {
  // eslint-disable-next-line no-console
  console.error(`[sheetpulse] config error: ${msg}`);
  process.exit(1);
}

const API_KEY = (process.env.API_KEY || '').trim();
if (!/^[a-f0-9]{64}$/i.test(API_KEY)) {
  fail('API_KEY must be exactly 64 hex characters (32 bytes). '
    + 'Generate with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
}

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const DEV_ORIGINS = (process.env.DEV_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

const GOOGLE_CLIENT_EMAIL = (process.env.GOOGLE_CLIENT_EMAIL || '').trim();
if (!GOOGLE_CLIENT_EMAIL || !GOOGLE_CLIENT_EMAIL.includes('@')) {
  fail('GOOGLE_CLIENT_EMAIL must be set to the service account\'s client_email.');
}

let GOOGLE_PRIVATE_KEY = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
// .env files often store multi-line keys as "\n" (two characters). The
// real PEM has actual newlines. Normalise both representations so the
// operator can paste either form.
GOOGLE_PRIVATE_KEY = GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n');
if (
  !GOOGLE_PRIVATE_KEY.includes('BEGIN PRIVATE KEY') ||
  !GOOGLE_PRIVATE_KEY.includes('END PRIVATE KEY')
) {
  fail('GOOGLE_PRIVATE_KEY does not look like a PEM key (missing BEGIN/END markers after newline normalisation).');
}

const PORT = parseInt(process.env.PORT || '3000', 10);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  fail('PORT must be an integer 1..65535.');
}

const SHEETS_MAX_ROWS = parseInt(process.env.SHEETS_MAX_ROWS || '5000', 10);
if (!Number.isInteger(SHEETS_MAX_ROWS) || SHEETS_MAX_ROWS < 1) {
  fail('SHEETS_MAX_ROWS must be a positive integer.');
}

const RATE_LIMIT_PER_MIN = parseInt(process.env.RATE_LIMIT_PER_MIN || '30', 10);
if (!Number.isInteger(RATE_LIMIT_PER_MIN) || RATE_LIMIT_PER_MIN < 1) {
  fail('RATE_LIMIT_PER_MIN must be a positive integer.');
}

const ANALYZE_DEAD_DAYS = parseInt(process.env.ANALYZE_DEAD_DAYS || '90', 10);
if (!Number.isInteger(ANALYZE_DEAD_DAYS) || ANALYZE_DEAD_DAYS < 1) {
  fail('ANALYZE_DEAD_DAYS must be a positive integer.');
}

module.exports = {
  API_KEY,
  ALLOWED_ORIGINS,
  DEV_ORIGINS,
  GOOGLE_CLIENT_EMAIL,
  GOOGLE_PRIVATE_KEY,
  PORT,
  SHEETS_MAX_ROWS,
  RATE_LIMIT_PER_MIN,
  ANALYZE_DEAD_DAYS,
};
