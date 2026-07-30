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

function columnCount(rows) {
  let max = 0;
  for (const r of rows) {
    if (Array.isArray(r) && r.length > max) max = r.length;
  }
  return max;
}

// Pulls metadata + bounded values for the first sheet.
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

  return {
    title: title || null,
    rowCount: trimmed.length,
    columnCount: columnCount(trimmed),
    truncated,
  };
}

module.exports = { fetchSheet };
