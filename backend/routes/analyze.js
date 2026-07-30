'use strict';

const express = require('express');
const googleSheets = require('../services/googleSheets');
const config = require('../config');

const router = express.Router();

// Same shape the popup already accepts/checks - defence in depth.
const ID_RE = /^[a-zA-Z0-9_-]{20,80}$/;

router.post('/analyze', async (req, res, next) => {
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

    const result = await googleSheets.fetchSheet(spreadsheetId, {
      maxRows: config.SHEETS_MAX_ROWS,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
