'use strict';

const { google } = require('googleapis');
const config = require('../config');

// Sheets-API scope. Reads were always here; we now also support an
// opt-in "Color-code rows" feature in the popup that paints row
// backgrounds (see /api/colorize). Switching to the full `spreadsheets`
// scope is the only way to do that without an OAuth dance, and the
// feature is gated:
//   1. The popup button explicitly sends a POST with rowColors.
//   2. The route validates auth + payload shape before any batchUpdate.
//   3. Only the row background is touched, never cell text/values.
// If we ever add additional write paths, gate each one the same way
// instead of relying on scope as a single-point-of-control.
const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

const auth = new google.auth.JWT({
  email: config.GOOGLE_CLIENT_EMAIL,
  key: config.GOOGLE_PRIVATE_KEY,
  scopes: SCOPES,
});
const sheets = google.sheets({ version: 'v4', auth });

// Trim trailing all-empty rows so we report a meaningful rowCount.
function trimEmptyRows(rows) {
  let n = rows.length;
  while (
    n > 0 &&
    rows[n - 1].every((c) => c === '' || c === null || c === undefined)
  ) {
    n--;
  }
  return rows.slice(0, n);
}

// Cap header width so a sheet with stray data past column Z doesn't
// make the response enormous. 52 = A..Z + AA..AZ.
const MAX_COLUMNS = 52;

// Pulls the first sheet's metadata + bounded values, split into a
// (headers, rows) rectangular shape so downstream consumers
// (services/analyze.js) can rely on a stable contract without
// having to know about Google Sheets' variable-width quirks.
async function fetchSheet(spreadsheetId, { maxRows }) {
  // 1. Metadata: title + first sheet name.
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    includeGridData: false,
  });
  const title = meta.data.properties && meta.data.properties.title;
  const firstSheet =
    (meta.data.sheets &&
      meta.data.sheets[0] &&
      meta.data.sheets[0].properties &&
      meta.data.sheets[0].properties.title) ||
    'Sheet1';

  // 2. Values: bounded by the row cap. The sheets API ignores columns
  //    beyond the last filled column, so reading A..Z is safe.
  const range = `${firstSheet}!A1:Z${maxRows}`;
  const valuesResp = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range,
  });
  const rawRows = valuesResp.data.values || [];

  const trimmed = trimEmptyRows(rawRows);
  const truncated = rawRows.length >= maxRows;

  // Empty sheet - return the safe empty shape.
  if (trimmed.length === 0) {
    return {
      title: title || null,
      rowCount: 0,
      columnCount: 0,
      headers: [],
      rows: [],
      truncated
    };
  }

  // First non-empty row is the header. Trim each cell; missing cells
  // become ''. Cap the loop at MAX_COLUMNS so `headers.length` stays
  // in lockstep with `columnCount` (and therefore with dataRows width)
  // even when the source sheet has stray data past column AZ.
  const rawHeaderRow = trimmed[0] || [];
  const headers = [];
  const headerLimit = rawHeaderRow.length > MAX_COLUMNS ? MAX_COLUMNS : rawHeaderRow.length;
  for (let i = 0; i < headerLimit; i++) {
    const c = rawHeaderRow[i];
    headers.push(c == null ? '' : String(c).trim());
  }
  const columnCount = headers.length;

  // Data rows start at index 1. Coerce every cell to a string so
  // numeric-ish cells don't accidentally become Number. Pad/trim to
  // columnCount so every downstream consumer sees a rectangular shape.
  const dataRows = [];
  for (let r = 1; r < trimmed.length; r++) {
    const raw = trimmed[r] || [];
    const out = [];
    for (let j = 0; j < columnCount; j++) {
      const c = raw[j];
      out.push(c == null ? '' : String(c));
    }
    dataRows.push(out);
  }

  return {
    title: title || null,
    // Preserve the existing semantics: rowCount is ALL non-empty rows
    // (header + data). The analyzer's `headers` + `rows` splits the
    // two, so this remains a backward-compatible contract.
    rowCount: trimmed.length,
    columnCount: columnCount,
    headers: headers,
    rows: dataRows,
    truncated: truncated
  };
}

// ----------------------------------------------------------------------------
// Color-coding for the popup's "Color-code rows" feature.
// ----------------------------------------------------------------------------

// 5-bin red→green palette. Floats 0..1 (the Sheets API expects RGB
// triples in this range). Bin 0 = lowest revenue, bin 4 = highest.
// Deliberately muted so the user's own text/values stay readable on top.
const COLOR_PALETTE = [
  { red: 0.86, green: 0.30, blue: 0.30 }, // 0: red
  { red: 0.96, green: 0.55, blue: 0.30 }, // 1: orange
  { red: 0.96, green: 0.85, blue: 0.30 }, // 2: yellow
  { red: 0.65, green: 0.85, blue: 0.40 }, // 3: yellow-green
  { red: 0.36, green: 0.74, blue: 0.45 }  // 4: green
];

/**
 * Paint background colors on rows of the spreadsheet based on
 * previously-computed rowColors. Pure write path - only backgroundColor
 * is touched; cell text/values, formatting, and other formats are
 * left intact.
 *
 * The caller (`routes/colorize.js`) must have already validated:
 *   - Auth (X-API-Key).
 *   - Payload shape: rowColors is [{row, colorIndex}], where `row`
 *     is the analyzer's 0-based data-row index (header excluded)
 *     and `colorIndex` is an integer 0..4.
 *
 * @param {string} spreadsheetId
 * @param {{rowColors: Array<{row:number,colorIndex:number}>, columnCount?: number}} payload
 * @returns {Promise<{updatedRows: number}>}
 */
async function applyRowColors(spreadsheetId, payload) {
  if (!payload || !Array.isArray(payload.rowColors)) {
    throw new Error('applyRowColors: rowColors must be an array');
  }
  // Cap the colored column range to the larger of the canonical 8
  // columns or the caller-provided columnCount. Defaulting to 8 keeps
  // the request count low while still covering the full canonical
  // (A..H) sales-tracker schema.
  const cols = Math.max(
    1,
    Math.min(52, payload.columnCount || 8)
  );

  // Sheets needs the numeric internal sheetId, NOT the sheet name and
  // NOT the spreadsheetId. We re-issue a cheap `get` (no grid data)
  // to discover it. If the user has multiple sheets we always color
  // sheet[0] - matches fetchSheet()'s "first sheet" semantics so the
  // user sees the same row highlighted regardless of which tab they
  // analyzed.
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    includeGridData: false,
  });
  const firstSheet = (meta.data.sheets || [])[0];
  const numericSheetId = firstSheet
    && firstSheet.properties
    && firstSheet.properties.sheetId;
  if (numericSheetId == null) {
    throw new Error('applyRowColors: could not resolve numeric sheetId');
  }

  // Build batchUpdate `updateCells` requests. The API bounds:
  //   - 50,000 requests per batchUpdate call - we cap defensively at
  //     10,000 to leave headroom and avoid surprise failures on big
  //     sheets.
  //   - Each row's value list length MUST equal (endColumnIndex -
  //     startColumnIndex). The Sheets API silently truncates an
  //     under-sized list, which would leave some columns uncoloured.
  const requests = [];    for (const item of payload.rowColors) {
      if (!item || item.row == null || item.colorIndex == null) continue;
      const colorIndex = Math.max(
        0,
        Math.min(COLOR_PALETTE.length - 1, item.colorIndex | 0)
      );
      const color = COLOR_PALETTE[colorIndex];

      requests.push({
        updateCells: {
          range: {
            sheetId: numericSheetId,
            // data row 0 → startRowIndex 1 (Sheets row 1 is the header).
            startRowIndex: item.row + 1,
            endRowIndex:   item.row + 2,
            startColumnIndex: 0,
            endColumnIndex:   cols
          },
          rows: [{
            values: Array.from({ length: cols }, () => ({
              userEnteredFormat: { backgroundColor: color }
            }))
          }],
          fields: 'userEnteredFormat.backgroundColor'
        }
      });

      // Sheets batchUpdate caps at 50k requests per call; we mirror
      // routes/colorize.js's body cap exactly so the route's
      // 50k-row guard and the helper's 50k-row guard agree.
      // Anything beyond this just gets dropped - the route will
      // respond `updatedRows` reflecting the actually-painted count.
      if (requests.length >= 50000) break;
    }

  if (requests.length === 0) {
    return { updatedRows: 0 };
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests }
  });

  return { updatedRows: requests.length };
}

module.exports = {
  fetchSheet,
  // Exported so tests / future callers can apply colorization without
  // going through the routes/colorize HTTP layer.
  applyRowColors,
  // Palette is exposed for the same reason - tests can pin the
  // exact RGB triples if a UI tweak ever changes them.
  COLOR_PALETTE,
};
