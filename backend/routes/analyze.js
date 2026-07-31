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
    if (authHeader && authHeader.startsWith('Bearer ')) {
      var accessToken = authHeader.slice(7);
      try {
        sheet = await googleSheets.fetchSheetWithUserToken(spreadsheetId, accessToken, {
          maxRows: config.SHEETS_MAX_ROWS
        });
      } catch (err) {
        // If the OAuth token is expired or the user doesn't have
        // access, Google returns a 401/403. Surface a clear message
        // so the user knows to re-authenticate.
        if (err && (err.code === 401 || err.code === 403)) {
          return res.status(401).json({
            error: 'Your Google session expired or you don\'t have access to this sheet. Click Analyze again to refresh your login.'
          });
        }
        throw err;
      }
    } else {
      sheet = await googleSheets.fetchSheet(spreadsheetId, {
        maxRows: config.SHEETS_MAX_ROWS
      });
    }

    // Run the deterministic analyzer over the (headers, rows) shape.
    // The analyzer is pure + defensive - it never throws and always
    // returns the standard v2 schema-aware shape: {summary, totals,
    // topByStock, byCategory, bySegment, recent, notes} - so we can
    // trust its output here. (The legacy `deadStockDays` option was
    // dropped when the inventory/dead-stock heuristics were removed.)
    const insights = analyzer.analyze({
      title: sheet.title,
      headers: sheet.headers || [],
      rows: sheet.rows || [],
      truncated: sheet.truncated
    });

    // v2 protocol: `topByStock` (per-order ranking) was dropped because
    // `byProduct` aggregates more usefully at-a-glance. Shape:
    // headline reads (title, summary, totals, truncated), chart-
    // friendly aggregations (byProduct, byDate, byCategory,
    // bySegment), and worklist-style lists (recent).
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
