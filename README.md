# SheetPulse

A Chrome extension that summarises sales data from a Google Sheet
(revenue totals, top orders, revenue by category and segment,
recent activity), plus a small Express backend that brokers Google
Sheets via a service account.

## Layout

    repo/
    +-- manifest.json           # Chrome MV3 manifest
    +-- popup.html              # Popup UI
    +-- popup.js                # Click handler; reads config, calls backend
    +-- config.example.js       # Template for config.js (real key file is git-ignored)
    +-- .gitignore              # Ignores config.js
    +-- README.md               # This file
    +-- backend/                # Express + Google Sheets service
        +-- server.js
        +-- package.json
        +-- README.md           # Backend-specific setup
        +-- .env.example
        +-- .gitignore
        +-- config/
        +-- middleware/
        +-- routes/
        +-- services/

## Deployment model (MVP)

One operator (you) runs the SheetPulse backend at a single URL. One
API key is generated server-side and bundled into every install of the
extension through `/config.js`. End users install the extension and
just click **Analyze Sheet Trends** - they never see or paste a key.

### Operator one-time setup

1. Generate a key and paste it into both `backend/.env` and the
   new `/config.js` (copy from `config.example.js` first).

       node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

2. In `backend/.env` set `ALLOWED_ORIGINS` to your installed
   extension's 32-letter ID (find it under `chrome://extensions` with
   Developer mode on).

3. Edit `/config.js` to set `API_BASE` to your deployed backend URL
   (`http://localhost:3000` for dev).

### End-user experience

Install the extension, open a Google Sheets tab, click the SheetPulse
icon, click **Analyze Sheet Trends**. Done.

## Security posture (defence layers)

Because the bundled key is visible to anyone willing to unzip the
extension `.crx`, real abuse resistance comes from layering, not key
secrecy:

- **CORS allowlist** locked to `chrome-extension://<your-id>` so only
  the real extension can hit the backend.
- **Google service account** with `spreadsheets.readonly` scope and
  per-sheet sharing -- a leaked key can only read sheets explicitly
  shared with the SA's `client_email`.
- **Row cap** (default 5000, configurable via `SHEETS_MAX_ROWS`).
- **Rate limit** of 30 req/min/IP on `/api/analyze`.
- **Centralized error handling** - clients never see stack traces or
  upstream internals.

Rotate the key (in both places) if you suspect abuse. See
`backend/README.md` for full backend details.
