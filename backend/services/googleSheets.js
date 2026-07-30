'use strict';

const { google } = require('googleapis');
const config = require('../config');

// Single JWT client reused across requests. `spreadsheets.readonly` is
// the only scope - even a total backend compromise cannot write.
const auth = new google.auth.JWT({
  email: config.GOOGLE_CLIENT_EMAIL,
  key: config.GOOGLE_PRIVATE_KEY,
  scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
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

module.exports = { fetchSheet };
