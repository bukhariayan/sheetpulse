'use strict';

/**
 * GET /api/setup-info
 *
 * CORS-gated + rate-limited, but NOT auth-gated. Returns the
 * canonical column schema so the popup's "Getting Started" card
 * can show it inline.
 *
 * With Google OAuth there is no service-account email to share —
 * the user just clicks Analyze and grants read-only sheet access
 * through Google's consent screen. This endpoint exists only to
 * keep the schema in one place (server as source of truth).
 */
const express = require('express');

const router = express.Router();

// Canonical schema. Mirrored on the frontend in popup/cards/setup.js
// so the card can render inline without an extra round-trip - but the
// server is the source of truth in case the contract ever changes.
const SCHEMA_COLUMNS = [
  { letter: 'A', name: 'Order ID',         hint: 'unique id per row' },
  { letter: 'B', name: 'Date',             hint: 'ISO 8601 (YYYY-MM-DD)' },
  { letter: 'C', name: 'Product Name',     hint: 'free text' },
  { letter: 'D', name: 'Category',         hint: 'free text' },
  { letter: 'E', name: 'Quantity',         hint: 'integer' },
  { letter: 'F', name: 'Unit Price',       hint: 'number, no currency symbol' },
  { letter: 'G', name: 'Total Revenue',    hint: 'number (REQUIRED - drives every insight)' },
  { letter: 'H', name: 'Customer Segment', hint: 'free text, e.g. B2B / B2C' }
];

router.get('/', function (_req, res) {
  res.json({
    schemaColumns: SCHEMA_COLUMNS
  });
});

module.exports = router;
