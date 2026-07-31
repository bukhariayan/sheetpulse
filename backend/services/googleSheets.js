'use strict';

const { google } = require('googleapis');
const config = require('../config');

// Sheets API scope. read-only is sufficient for the analyzer.
// (The color-code feature that required full `spreadsheets` scope
// was removed in v1.1 when we switched to user OAuth for reads.)
const SCOPES = ['https://www.googleapis.com/auth/spreadsheets.readonly'];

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

// ----------------------------------------------------------------------------
// Private: shared fetch logic (used by both SA and OAuth paths).
// ----------------------------------------------------------------------------

async function _fetchSheetWithClient(sheetsClient, spreadsheetId, maxRows) {
  // 1. Metadata: title + first sheet name.
  const meta = await sheetsClient.spreadsheets.get({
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

  // 2. Values: bounded by the row cap.
  const range = `${firstSheet}!A1:Z${maxRows}`;
  const valuesResp = await sheetsClient.spreadsheets.values.get({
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

  // First non-empty row is the header.
  const rawHeaderRow = trimmed[0] || [];
  const headers = [];
  const headerLimit = rawHeaderRow.length > MAX_COLUMNS ? MAX_COLUMNS : rawHeaderRow.length;
  for (let i = 0; i < headerLimit; i++) {
    const c = rawHeaderRow[i];
    headers.push(c == null ? '' : String(c).trim());
  }
  const columnCount = headers.length;

  // Data rows start at index 1.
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
    // rowCount = header + data rows (backward-compatible contract).
    rowCount: trimmed.length,
    columnCount: columnCount,
    headers: headers,
    rows: dataRows,
    truncated: truncated
  };
}

// Pulls the first sheet's metadata + bounded values, split into a
// (headers, rows) rectangular shape so downstream consumers
// (services/analyze.js) can rely on a stable contract without
// having to know about Google Sheets' variable-width quirks.
async function fetchSheet(spreadsheetId, { maxRows }) {
  return _fetchSheetWithClient(sheets, spreadsheetId, maxRows);
}

// ----------------------------------------------------------------------------
// OAuth-backed fetch (user's own token, not the service account).
// ----------------------------------------------------------------------------

/**
 * Same contract as fetchSheet(), but uses the user's Google OAuth
 * access token instead of the service-account JWT. This means the
 * user does NOT need to share their sheet with a service-account
 * email — they just grant read-only sheet access through the
 * Chrome extension's OAuth consent flow.
 */
async function fetchSheetWithUserToken(spreadsheetId, accessToken, { maxRows }) {
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  const userSheets = google.sheets({ version: 'v4', auth: oauth2Client });
  return _fetchSheetWithClient(userSheets, spreadsheetId, maxRows);
}

// ----------------------------------------------------------------------------
// Exports
// ----------------------------------------------------------------------------

module.exports = {
  fetchSheet,
  fetchSheetWithUserToken,
};
