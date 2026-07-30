# SheetPulse

A Chrome extension that summarises sales data from a Google Sheet
(revenue totals, top orders, a sales-over-time chart, revenue by
category and segment, recent activity), plus a small Express
backend that brokers Google Sheets via a service account. The
extension can also paint row backgrounds red→yellow→green based
on per-row revenue.

## Layout

    repo/
    +-- manifest.json           # Chrome MV3 manifest
    +-- popup.html              # Popup UI shell (HTML + script tags)
    +-- popup.js                # Existing orchestrator + card renderers + click handler
    +-- config.example.js       # Template for config.js (real key file is git-ignored)
    +-- .gitignore              # Ignores config.js
    +-- README.md               # This file
    +-- popup/                  # Newer, narrower-scope modules
    |   +-- style.css           # All popup CSS extracted from the old inline <style>
    |   +-- features.js         # Add-on: Getting Started card + Color-code button
    +-- backend/                # Express + Google Sheets service
        +-- server.js
        +-- routes/
        |   +-- analyze.js      # POST /api/analyze - existing
        |   +-- colorize.js     # POST /api/colorize - new (auth-gated)
        |   +-- setupInfo.js    # GET  /api/setup-info - new (CORS-gated, unauth)
        +-- services/
        |   +-- analyze.js      # Pure analyzer (now also emits rowColors + colorScale)
        |   +-- googleSheets.js # JWT + batchUpdate helper for color-coding
        +-- package.json
        +-- README.md           # Backend-specific setup
        +-- .env.example
        +-- .gitignore
        +-- config/
        +-- middleware/

## Deployment model (MVP)

One operator (you) runs the SheetPulse backend at a single URL. One
API key is generated server-side and bundled into every install of the
extension through `/config.js`. End users install the extension and
just click **Analyze Sheet Trends** — they never see or paste a key.

### Operator one-time setup

1. Generate a key and paste it into both `backend/.env` and
   `/config.js` (copy from `config.example.js` first).

       node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

2. In `backend/.env` set `ALLOWED_ORIGINS` to your installed
   extension's 32-letter ID (find it under `chrome://extensions` with
   Developer mode on).

3. Edit `/config.js` to set `API_BASE` to your deployed backend URL
   (`http://localhost:3000` for dev).

### End-user experience

Install the extension, open a Google Sheets tab, click the SheetPulse
icon. On the first open, the popup shows a **Getting Started** card
explaining:

- The service-account email to share the sheet with
  (click-to-copy, fetched from `/api/setup-info`).
- A subtle reminder that the canonical 8-column schema applies, with
  column letter annotations inline.
- A single note that **Editor** permission on the sheet is required
  if you also want to use the **Color-code rows** feature below.

The card hides automatically after the first successful analyze. Click
**Analyze Sheet Trends** for the headline summary (totals, charts by
date and product, breakdowns), then optionally
**Apply revenue gradient to live sheet** to colour-code the row
backgrounds in your sheet.

## Features

### Headline summary (existing)

After analyze, the popup shows in order: sheet header → totals grid
(revenue / quantity / avg unit price) → sales-over-time area chart →
top products by revenue → revenue by category → revenue by segment
→ recent activity. Notes appear as a small admonition when the
analyzer ran but couldn't produce all sections (e.g. partial schema
mismatch or stale backend).

### Color-code rows by revenue (new)

A "Color-code rows" button card appears after each successful analyze.
On click it POSTs the pre-computed `rowColors` and the spreadsheet
id to `/api/colorize`. The backend issues a
`spreadsheets.batchUpdate` with an `updateCells` request per row,
setting only `userEnteredFormat.backgroundColor`. Cell values, number
formats, and every other format are untouched.

The colour bins are a per-sheet percentile rank into a 5-bin red→
yellow→green palette, so a $1k-revenue sheet shows a different
gradient than a $1M-revenue sheet, but the visual cue ("your top
sellers are green, your laggards are red") stays consistent.

The popup's colorize card also shows a small scale legend
(`$min ... $max`) so users can read which revenue range each band
corresponds to.

**Important.** This feature requires:

- The service account has the **Editor** permission on the sheet
  (Viewer is enough for read-only analysis, **Editor is required
  for color-coding**).
- The user clicked the button — there is no automatic write on page
  load, and no write happens during the analyze step.

### Editor permission prompt

The setup card explicitly states whether color-coding is enabled
based on the backend's `/api/setup-info` response. If a user with
Viewer-only access tries to color-code, they receive a generic
error path that calls out the Editor requirement through the
status pill.

## Architecture

The popup is split into two scripts so the post-analyze add-on
(setup card + colorize button) doesn't require touching the
existing orchestrator. This is partial modularisation — the data
cards (sheet header, totals, sales chart, products chart,
category, segment, recent activity, notes, empty state) still
live inside `popup.js`'s `renderResults()`.

- **`popup.js`** — orchestrator. Click handler, network (`analyze()`),
  config loader, every existing data-card renderer, plus a
  `renderResults()` that composes them in deterministic order.
  After a successful analyze it dispatches a `sheetpulse:analyzed`
  CustomEvent on `document` with detail `{ body, spreadsheetId }`.
- **`popup/features.js`** — post-analyze add-on. Listens for the
  CustomEvent and (1) removes the setup card after the first analyze,
  (2) inserts the "Color-code rows" button card that POSTs to
  `/api/colorize`. Adding a non-data card here doesn't touch
  `popup.js` at all.
- **`popup/style.css`** — extracted from the original inline
  `<style>` so the HTML stays small.

Adding a *data* card (something that consumes the analyzer's body
and shows up after Analyze is clicked) still requires editing
`popup.js`'s `renderResults()` to wire in the new renderer. The
planned next refactor extracts each of those renderers into its
own `popup/cards/*.js` file registered via a tiny registry — at
that point adding a data card also becomes one file. Until then,
treat `popup.js`'s renderers as the to-be-split candidates.

## Security posture (defence in depth)

Because the bundled key is visible to anyone willing to unzip the
extension `.crx`, real abuse resistance comes from layering, not
key secrecy:

- **CORS allowlist** locked to `chrome-extension://<your-id>` so only
  the real extension can hit the backend.
- **API key gate** (optional `X-API-Key`) on every write endpoint
  (`/api/analyze`, `/api/colorize`); `/api/setup-info` is
  intentionally unauth because it returns non-sensitive info (the SA
  email is a destination, not a credential).
- **Google service account** with the full `spreadsheets` scope, but
  only used by an **auth-gated** `/api/colorize` endpoint so the
  popup has to actively request a write. Per-sheet sharing still
  applies — the SA can only touch sheets explicitly shared with its
  `client_email`.
- **Per-row payload validation** in `/api/colorize` — batch size
  capped at 50,000; each row must have integer `row` and integer
  `colorIndex ∈ 0..4` or the request is rejected.
- **Only `backgroundColor` is ever written** by the
  `applyRowColors` Sheets call; cell text/values and other formats
  stay intact.
- **Row cap** (default 5000, configurable via `SHEETS_MAX_ROWS`).
- **Rate limit** of 30 req/min/IP on every `/api/*` path.
- **Centralized error handling** — clients never see stack traces or
  upstream internals.

Rotate the API key (in both `backend/.env` and `/config.js`) if you
suspect abuse. See `backend/README.md` for full backend details.

## Endpoints

| Method | Path             | Auth | Purpose                                              |
|--------|------------------|------|------------------------------------------------------|
| GET    | `/healthz`       | No   | Uptime probe.                                        |
| GET    | `/api/setup-info`| No\* | Returns `{clientEmail, schemaColumns, ...}` for the popup's Getting Started card. |
| POST   | `/api/analyze`   | Yes  | Returns the analyzer payload (totals, charts, top products, byDate, etc.). |
| POST   | `/api/colorize`  | Yes  | Paints row backgrounds based on pre-binned `rowColors`. |

\* `/api/setup-info` is rate-limited and CORS-gated but not
auth-gated because the SA email it returns is necessary for the user
to share their sheet with the SA — the spreadsheet still has to be
explicitly shared for any of this to do anything.
