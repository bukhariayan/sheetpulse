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

    const sheet = await googleSheets.fetchSheet(spreadsheetId, {
      maxRows: config.SHEETS_MAX_ROWS
    });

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

    // v2 protocol: narrower than v1. `topByStock` (per-order ranking)
    // was dropped in v2 because `byProduct` aggregates more usefully
    // at-a-glance. The shape now is: headline reads (title, summary,
    // totals, truncated flag), chart-friendly aggregations
    // (byProduct, byDate, byCategory, bySegment), worklist-style
    // lists (recent), and the `rowColors`/`colorScale` pair that
    // drives the "Color-code rows" feature - pre-binned server-side
    // so the popup doesn't have to re-rank on the client.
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
      rowColors: insights.rowColors,
      colorScale: insights.colorScale,
      notes: insights.notes
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
