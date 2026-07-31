'use strict';

const express = require('express');
const googleSheets = require('../services/googleSheets');
const analyzer = require('../services/analyze');
const config = require('../config');

const router = express.Router();

// Same shape the popup already accepts/checks - defence in depth.
const ID_RE = /^[a-zA-Z0-9_-]{20,80}$/;

router.post('/', async (req, res, next) => {
  try {
    const body = req.body || {};
    const { spreadsheetId } = body;
    if (
      !spreadsheetId ||
      typeof spreadsheetId !== 'string' ||
      !ID_RE.test(spreadsheetId)
    ) {
      return res.status(400).json({ error: 'invalid spreadsheetId' });
    }

    // If the extension sent a user OAuth token, read the sheet with
    // the user's own Google credentials. Otherwise fall back to the
    // service account (the user may have declined OAuth or may be
    // on a pre-OAuth version of the extension).
    var sheet;
    var authHeader = req.get('Authorization');
    try {
      if (authHeader && authHeader.startsWith('Bearer ')) {
        var accessToken = authHeader.slice(7);
        sheet = await googleSheets.fetchSheetWithUserToken(spreadsheetId, accessToken, {
          maxRows: config.SHEETS_MAX_ROWS
        });
      } else {
        sheet = await googleSheets.fetchSheet(spreadsheetId, {
          maxRows: config.SHEETS_MAX_ROWS
        });
      }
    } catch (err) {
      // Normalise Google API errors (GaxiosError) into user-facing
      // messages so every failure path gives a clear diagnostic
      // instead of a generic 500 "internal error".
      var gCode = err && (err.code || err.status);
      if (gCode === 401) {
        return res.status(401).json({
          error: 'Your Google login has expired. Click Analyze again to refresh.'
        });
      }
      if (gCode === 403) {
        return res.status(403).json({
          error: 'SheetPulse was denied access. Ensure this sheet exists and is shared with your Google account.'
        });
      }
      if (gCode === 404) {
        return res.status(404).json({
          error: 'Sheet not found. Make sure the spreadsheet URL is correct and accessible to your Google account.'
        });
      }
      if (gCode === 429) {
        return res.status(429).json({
          error: 'Google API rate limit reached. Please wait a moment and try again.'
        });
      }
      // Fallback: unexpected error — pass to the centralized error
      // handler which logs server-side and returns "internal error"
      // without leaking implementation details.
      return next(err);
    }

    // Run the deterministic analyzer over the (headers, rows) shape.
    // The analyzer is pure + defensive - it never throws and always
    // returns the standard schema-aware shape: {summary, totals,
    // byProduct, byDate, byCategory, bySegment, recent, notes} - so
    // we can trust its output here.
    const insights = analyzer.analyze({
      title: sheet.title,
      headers: sheet.headers || [],
      rows: sheet.rows || [],
      truncated: sheet.truncated
    });

    // Response shape: headline reads (title, summary, totals,
    // truncated), chart-friendly aggregations (byProduct, byDate,
    // byCategory, bySegment), and worklist-style lists (recent).
    return res.json({
      title: sheet.title,
      rowCount: sheet.rowCount,
      columnCount: sheet.columnCount,
      truncated: sheet.truncated,
      summary: insights.summary,
      totals: insights.totals,
      byProduct: insights.byProduct,
      byCategory: insights.byCategory,
      bySegment: insights.bySegment,
      byDate: insights.byDate,
      recent: insights.recent,
      notes: insights.notes
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
