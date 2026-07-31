# SheetPulse backend

A small Express server that brokers Google Sheets reads for the
SheetPulse Chrome extension.

## Quick start

```sh
cd backend
npm install
cp .env.example .env
# fill in API_KEY, GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY,
# and ALLOWED_ORIGINS (see below)
npm start
```

The server listens on `:3000` by default.

## Deploying on Render

Render keeps the backend always-on so the extension works when your
laptop is asleep, on the road, or rebooting. The repo ships with
`backend/render.yaml`, a Blueprint that creates the service for you.

### One-time: push to GitHub

Render deploys from a git repo. Create a GitHub repo, push this
project (the `.gitignore` already excludes `.env`, `node_modules`,
and the `config.js` extension file), and continue.

### One-time: sign up for Render

https://render.com -> sign up -> connect your GitHub account.

### Deploy via Blueprint (~3 minutes)

1. In the Render dashboard -> **New +** -> **Blueprint**.
2. Select your GitHub repo. Render finds `backend/render.yaml` and
   reads it.
3. Render pre-fills all env vars. For the two `sync: false` entries
   (`GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY`), paste the values
   from your downloaded service-account JSON key file.
4. Render shows a **generated API_KEY** -- copy it before clicking
   **Apply**; you'll paste it into the extension's `config.js`
   in the next step.
5. Click **Apply**. Build takes ~1-2 minutes. When the deploy log
   shows the `listening on :...` startup banner, the API is live at
   `https://sheetpulse-backend.onrender.com`.

### Post-deploy: wire up the extension

1. In the Google Cloud Console, create an **OAuth 2.0 Client ID**
   of type **Chrome App**. Set the Application ID to your
   extension's 32-character ID (visible at `chrome://extensions`
   with Developer mode on).
2. In the extension's `manifest.json`, replace
   `YOUR_OAUTH_CLIENT_ID.apps.googleusercontent.com` with the
   client ID from step 1.
3. Load the unpacked extension in Chrome (`chrome://extensions`,
   Developer mode on).
4. Copy the 32-letter extension id. Open Render -> your service ->
   **Environment** -> edit `ALLOWED_ORIGINS` -> set it to
   `chrome-extension://<your-id-here>` -> Save (triggers a redeploy).
5. In the extension's `config.js` (the file in the repo root that
   is git-ignored):
   - Set `API_KEY` to the value Render generated.
   - Set `API_BASE` to your Render URL.
6. In `manifest.json`, replace `https://YOUR_BACKEND_DOMAIN_HERE/*`
   in `host_permissions` with your Render URL, e.g.
   `https://sheetpulse-backend.onrender.com/*`.
7. Reload the extension (`chrome://extensions` -> refresh icon on
   the SheetPulse card).

### Free vs paid plan

Render's **free plan** spins the service down after ~15 minutes of
inactivity. The first request after that triggers a "cold start"
that takes 30-60 seconds. The popup's 28-second fetch timeout
surfaces this as a clear, retryable message instead of a frozen
button.

The **paid web service plan** ($7/month at time of writing) never
sleeps and is worth the upgrade once you start using the extension
day-to-day. Switch via Render -> your service -> **Plan**.

### Files this section relies on

| File | Purpose |
|---|---|
| `backend/render.yaml` | Service definition (plan, run command, env schema) |
| `backend/.nvmrc` | Pins Node 20 so Render uses a known-good version |
| `backend/server.js` | `app.set('trust proxy', true)` so the rate limiter sees the real client IP behind Render's TLS terminator |
| `popup.js` | 28s fetch timeout that surfaces Render cold starts |

## Endpoints

### `POST /api/analyze`

Reads the first sheet of a Google Sheets document and returns a
summary.

**Headers**

- `Content-Type: application/json`
- `X-API-Key: <API_KEY from .env>`
- `Authorization: Bearer <google_oauth_token>` (optional — uses the
  user's Google account to read the sheet; falls back to the SA if
  omitted)

**Body**

```json
{ "spreadsheetId": "..." }
```

**Response**

```json
{
  "title": "Sales 2026",
  "rowCount": 312,
  "columnCount": 8,
  "truncated": false,
  "summary": "Sales 2026 • $18.1k total revenue • 312 orders • top category: Electronics • top segment: Enterprise",
  "totals": {
    "Total Revenue":    { "sum": 18052.50, "count": 312, "avg": 57.86 },
    "Quantity sold":    { "sum": 8500,    "count": 312, "avg": 27.24 },
    "Unit Price (avg)": { "sum": 12800,   "count": 312, "avg": 41.03 }
  },
  "byProduct":  [ { "name": "Laptop Pro", "revenue": 5299.20, "quantity": 3, "orders": 3 } ],
  "byDate":     [ { "date": "2026-07-28", "revenue": 1499.50, "quantity": 40, "orders": 12 } ],
  "byCategory": [ { "category": "Electronics", "revenue": 9848.20, "quantity": 180, "orders": 4 } ],
  "bySegment":  [ { "segment":  "Enterprise",  "revenue": 8598.70, "quantity": 130, "orders": 3 } ],
  "recent":     [ { "row": 287, "label": "ORD-2026-04-174", "date": "2026-07-28", "revenue": 1499.50 } ],
  "notes": []
}
```

The analyzer assumes an 8-column sales-tracker layout:

    A Order ID | B Date | C Product Name | D Category |
    E Quantity | F Unit Price | G Total Revenue | H Customer Segment

`G Total Revenue` is trusted as the source of truth (the sheet may
include taxes, discounts, shipping). Mismatches surface as a warning
string inside `notes[]`.

## Authentication

SheetPulse uses **Google OAuth** as the primary authentication path.
The user clicks **Analyze**, Google shows a consent screen asking
for read-only sheet access, and from then on every sheet the user
opens can be analyzed instantly — no sharing with a service account
required.

The backend still keeps a service account as a **fallback** for
users who decline OAuth or run older extension versions. The SA
scope is `spreadsheets.readonly`.

Errors (400 / 401 / 403 / 404 / 429 / 500) all return
`{ "error": "<message>" }`. Stack traces and upstream internals are
never leaked.

### `GET /healthz`

Returns `{ "ok": true }` for uptime monitoring. No auth required.

### `GET /api/setup-info`

Returns the canonical schema columns. No auth required.

## Configuration

See `.env.example` for every variable with comments.

### Generating the API key

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Paste that 64-character hex string into **both**:

1. `backend/.env` -> `API_KEY=...`
2. the extension's `config.js` -> `window.SHEETPULSE_CONFIG.API_KEY`

### Service-account setup (fallback only)

With OAuth the SA is only a fallback. If you still want it:

1. Google Cloud Console -> IAM & Admin -> Service Accounts -> Create.
2. Generate a JSON key and download it.
3. From the JSON, paste `client_email` into `GOOGLE_CLIENT_EMAIL` and
   `private_key` into `GOOGLE_PRIVATE_KEY` in `.env`.
4. Share each Google Sheet you want to analyse with that
   `client_email` as **Viewer**.

### OAuth setup

1. Google Cloud Console -> APIs & Services -> Credentials -> Create
   Credentials -> OAuth client ID.
2. Application type: **Chrome App**.
3. Paste your extension's 32-character ID.
4. Copy the client ID and paste it into `manifest.json` under
   `oauth2.client_id`.
5. Configure the OAuth consent screen (scopes: …/auth/spreadsheets.readonly).

No service-account sharing is needed when the user authenticates
with OAuth — they just click **Analyze** and Google asks permission
once.

### CORS origin

After loading the unpacked extension, open `chrome://extensions`,
enable Developer mode, copy the extension's 32-character ID, then:

```
ALLOWED_ORIGINS=chrome-extension://<your-id-here>
```

`backend/.env.example` ships with a placeholder ID; replace it
before shipping.

## Defence layers

| Layer | Where |
|---|---|
| Google OAuth (user-scoped) | Extension `chrome.identity` |
| CORS allowlist (extension-only) | `middleware/cors.js` |
| X-API-Key (constant-time) | `middleware/auth.js` |
| Rate limit (default 30/min/IP) | `middleware/rateLimit.js` |
| Row cap (default 5000) | `services/googleSheets.js` |
| Centralised error handling | `middleware/errorHandler.js` |
| SA readonly scope (fallback) | `services/googleSheets.js` |

## Rotation

If the API key ever leaks:

1. Generate a new 32-byte hex string.
2. Update `API_KEY` in `backend/.env` and restart.
3. Update `API_KEY` in the extension's `config.js` and reload.
4. Update `ALLOWED_ORIGINS` in `backend/.env` if the extension ID
   changed (e.g. after re-installing unpacked).

Rotate the Google service-account JSON as well if that file ever
leaves `backend/`.
