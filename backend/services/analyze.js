'use strict';

/**
 * SheetPulse business-tracker analyzer (MVP).
 *
 * Designed for the canonical 8-column mock business tracker:
 *   Position 0: Order ID
 *   Position 1: Date
 *   Position 2: Product Name
 *   Position 3: Category
 *   Position 4: Quantity
 *   Position 5: Unit Price
 *   Position 6: Total Revenue
 *   Position 7: Customer Segment
 *
 * This is SALES data, not inventory. Revenue is read from column G
 * directly - the user's precomputed total - because the demo sheet
 * may include taxes, discounts, shipping, or rounding strategies
 * we can't replicate ourselves. We aggregate by Category and
 * Customer Segment because those are the dimensions that matter
 * for the demo. No "dead stock" or "last movement" heuristics -
 * this analyzer assumes the schema is fixed.
 *
 * INPUT
 *   { title?: string|null,
 *     headers: string[],
 *     rows:    string[][],            // every row matches headers.length
 *     truncated?: boolean }
 *
 * OUTPUT
 *   { summary,
 *     totals:     { 'Total Revenue': {sum,count,avg}, ... },
 *     byProduct:  [{name,revenue,quantity,orders}],   // for "Top Products" chart
 *     byDate:     [{date,revenue,quantity,orders}],   // for "Sales Over Time" chart
 *     byCategory: [{category,revenue,quantity,orders}],
 *     bySegment:  [{segment,revenue,quantity,orders}],
 *     recent:     [{row,label,product,revenue,quantity,date}],
 *     rowColors:  [{row,colorIndex,revenue}],         // pre-binned for "Color-code Sheet"
 *     colorScale: {min,max},                          // legend data for colorize card
 *     notes }
 *
 *   `topByStock` was removed in v2 - the per-order "Top by Revenue"
 *   list was superseded by the per-product `byProduct` aggregation
 *   which aggregates more usefully at-a-glance. If a future caller
 *   needs per-order rows again, it can be re-introduced and called
 *   out in routes/analyze.js the same way `byProduct` is.
 *
 *   deadStock is intentionally absent. Sales data has no inventory
 *   concept, and the popup check uses Array.isArray on body.deadStock
 *   which safely treats missing keys as falsy.
 *
 * DESIGN
 *   - Pure: no I/O, no LLM, no Google calls.
 *   - Defensive: never throws. Insufficient schema → return early with
 *     a `{summary:'...', notes:[...], totals:{}, ...}` shape.
 *   - Bounded: byProduct=8, byCategory=8, bySegment=8, byDate=30,
 *     recent=5, rowColors=5000 (the row cap).
 */

const MAX_CATEGORY_ROWS = 8;
const MAX_SEGMENT_ROWS = 8;
const MAX_RECENT_ROWS = 5;
const MAX_PRODUCT_ROWS  = 8;     // for the "Top Products by Revenue" chart
const MAX_DATE_ROWS     = 30;    // for the "Sales Over Time" chart (last N days)
const RECENT_WINDOW_DAYS = 30;

// Strict position-based mapping. The user guarantees this layout for
// the demo sheet, so we trust positions over header strings.
//
// The 8-column canonical sales-tracker layout:
//   A Order ID | B Date | C Product Name | D Category |
//   E Quantity | F Unit Price | G Total Revenue | H Customer Segment
//
// Note: column G is the user's *precomputed* total-revenue column.
// We trust it as the source of truth rather than multiplying
// Quantity × Unit Price ourselves - the user's sheet may include
// taxes, discounts, shipping, or rounding strategies we can't
// replicate. This keeps the analyzer simpler and matches the actual
// demo data exactly.
const POS = Object.freeze({
  ORDER_ID:      0,
  DATE:          1,
  PRODUCT:       2,
  CATEGORY:      3,
  QUANTITY:      4,
  PRICE:         5,
  TOTAL_REVENUE: 6,
  SEGMENT:       7
});

const POSITION_NAMES = [
  'Order ID', 'Date', 'Product Name', 'Category',
  'Quantity', 'Unit Price', 'Total Revenue', 'Customer Segment'
];

// Required columns for any insight to be useful. With Total Revenue
// owned by column G, the gateway "did the user pre-format the
// sheet" check is just one column - everything else becomes a
// helpful-not-required diagnostic in the popup notes.
const REQUIRED_POSITIONS = [POS.TOTAL_REVENUE];

// ----------------------------------------------------------------------------
// Parse helpers
// ----------------------------------------------------------------------------

/**
 * Parse a numeric cell. Strips $, comma, whitespace, percent, and
 * accounting-style (123)->-123. Returns null on anything unparseable.
 * Use this on every cell before treating its result as a number, so
 * downstream arithmetic never sees NaN from those characters
 * sneaking in.
 */
function parseMoney(raw) {
  if (raw == null) return null;
  const t = String(raw).trim();
  if (!t) return null;
  const stripped = t
    .replace(/^\(/, '-')     // (123) -> -123 prelude
    .replace(/\)$/, '')      // close paren
    .replace(/[$,\s%]/g, ''); // currency / thousands / percent
  if (!stripped || !/^-?\d+(\.\d+)?$/.test(stripped)) return null;
  const n = Number(stripped);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a date. ISO 8601 only (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS...).
 * Returns 'YYYY-MM-DD' or null. Cheap calendar-validation via Date.UTC
 * round-trip so e.g. 2024-02-30 is rejected.
 */
function parseDate(raw) {
  if (raw == null) return null;
  const t = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== mo ||
    dt.getUTCDate() !== d
  ) return null;
  return m[1] + '-' + m[2] + '-' + m[3];
}

function asString(raw) {
  return raw == null ? '' : String(raw).trim();
}

// Group rows by a string key, summing revenue/quantity/bumping order count.
function groupBy(rows, keyFn, maxRows) {
  const groups = Object.create(null);
  for (const r of rows) {
    const k = keyFn(r) || '(unspecified)';
    if (!groups[k]) groups[k] = { revenue: 0, quantity: 0, orders: 0 };
    groups[k].revenue += r.revenue || 0;
    groups[k].quantity += r.quantity || 0;
    groups[k].orders += 1;
  }
  return Object.keys(groups)
    .map(function (name) {
      return {
        name: name,
        revenue: groups[name].revenue,
        quantity: groups[name].quantity,
        orders: groups[name].orders
      };
    })
    .sort(function (a, b) { return b.revenue - a.revenue; })
    .slice(0, maxRows);
}

function formatCurrency(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return n.toFixed(2);
}

// ----------------------------------------------------------------------------
// Public entry point
// ----------------------------------------------------------------------------

/**
 * @param {{title?: string|null, headers: string[], rows: string[][], truncated?: boolean}} rawInput
 * @returns {{summary:string, totals:object, topByStock:Array, byCategory:Array, bySegment:Array, recent:Array, notes:string[]}}
 */  function analyze(rawInput) {
  const result = {
    summary: '',
    totals: {},
    byCategory: null,
    bySegment: null,
    recent: null,
    notes: []
  };

  if (!rawInput || typeof rawInput !== 'object') {
    result.notes.push('input invalid: not an object');
    return result;
  }

  const headers = Array.isArray(rawInput.headers) ? rawInput.headers : [];
  const rows = Array.isArray(rawInput.rows) ? rawInput.rows : [];

  // Friendly diagnostic if the user forgot a column - the popup
  // surfaces this in the notes section so a misnaming is loud.
  for (const pos of REQUIRED_POSITIONS) {
    if (headers.length <= pos) {
      const letter = String.fromCharCode(65 + pos);
      result.notes.push(
        'expected ' + POSITION_NAMES[pos] + ' at column ' + letter +
        ' (' + (pos + 1) + ')'
      );
    }
  }

  if (rows.length === 0) {
    result.notes.push('empty sheet (no rows)');
    result.summary = rawInput.title
      ? (rawInput.title + ' (empty)')
      : 'empty sheet';
    return result;
  }

  try {
    // 1. Per-row enrichment.
    const enriched = [];
    // Track separate parsed counts per metric so the averages in
    // totals divide by rows that ACTUALLY contributed, not by all rows
    // (which would include rows whose qty or price failed to parse).
    let totalRevenue = 0, totalQty = 0, priceSum = 0, priceCount = 0;
    let parsedRevenueCount = 0, parsedQtyCount = 0;

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!Array.isArray(row)) continue;

      const qty = parseMoney(row[POS.QUANTITY]);
      const price = parseMoney(row[POS.PRICE]);
      // Revenue comes from the user's precomputed column G. We do not
      // multiply Quantity × Unit Price ourselves; the user's sheet
      // owns the truth (tax / discount / shipping / rounding may
      // differ).
      const revenue = parseMoney(row[POS.TOTAL_REVENUE]);

      enriched.push({
        row: r,
        orderId:  asString(row[POS.ORDER_ID]) || ('#' + (r + 1)),
        date:     parseDate(row[POS.DATE]),
        product:  asString(row[POS.PRODUCT]),
        category: asString(row[POS.CATEGORY]) || '(uncategorized)',
        segment:  asString(row[POS.SEGMENT])  || '(unspecified)',
        quantity: qty,
        unitPrice: price,
        revenue: revenue
      });

      if (revenue != null) { totalRevenue += revenue; parsedRevenueCount++; }
      if (qty != null)     { totalQty += qty;        parsedQtyCount++; }
      if (price != null)   { priceSum += price;     priceCount++; }
    }

    const orderCount = enriched.length;

    // 2. Totals. Always populated - even all-zero is a useful signal.
    // Average divides by the parsed count for that metric, not by
    // orderCount, so it doesn't get diluted by rows with unparseable
    // values. Tile label matches the user's actual column name.
    result.totals = {
      'Total Revenue':    { sum: totalRevenue, count: parsedRevenueCount, avg: parsedRevenueCount ? totalRevenue / parsedRevenueCount : 0 },
      'Quantity sold':    { sum: totalQty,     count: parsedQtyCount,     avg: parsedQtyCount     ? totalQty     / parsedQtyCount     : 0 },
      'Unit Price (avg)': { sum: priceSum,     count: priceCount,         avg: priceCount         ? priceSum     / priceCount         : 0 }
    };

    // 3. Group by Product, Category and Segment. Sorted by revenue
    //    desc so the popup bars/charts land with the biggest at the
    //    top, matching the user's read-left-to-right, top-to-bottom
    //    pattern.
    const productGroups = groupBy(enriched, function (e) { return e.product; }, MAX_PRODUCT_ROWS);
    result.byProduct = productGroups.map(function (g) {
      return {
        name: g.name,
        revenue: g.revenue,
        quantity: g.quantity,
        orders: g.orders
      };
    });

    const catGroups = groupBy(enriched, function (e) { return e.category; }, MAX_CATEGORY_ROWS);
    result.byCategory = catGroups.map(function (g) {
      return {
        category: g.name,
        revenue: g.revenue,
        quantity: g.quantity,
        orders: g.orders
      };
    });

    const segGroups = groupBy(enriched, function (e) { return e.segment; }, MAX_SEGMENT_ROWS);
    result.bySegment = segGroups.map(function (g) {
      return {
        segment: g.name,
        revenue: g.revenue,
        quantity: g.quantity,
        orders: g.orders
      };
    });

    // 4. Recent activity. Only includes rows with a parseable date
    //    within the last RECENT_WINDOW_DAYS, sorted newest-first.
    if (enriched.some(function (e) { return !!e.date; })) {
      const todayMs = Date.now();
      const cutoff = todayMs - RECENT_WINDOW_DAYS * 86400000;
      const recent = enriched
        .filter(function (e) {
          if (!e.date) return false;
          const ms = Date.parse(e.date);
          return Number.isFinite(ms) && ms >= cutoff;
        })
        .sort(function (a, b) { return b.date.localeCompare(a.date); })
        .slice(0, MAX_RECENT_ROWS)
        .map(function (e) {
          return {
            row: e.row,
            label: e.orderId,
            product: e.product,
            revenue: e.revenue,
            quantity: e.quantity,
            date: e.date
          };
        });
      result.recent = recent.length ? recent : null;
    }

    // 4b. Time series (most recent MAX_DATE_ROWS distinct dates, asc
    //     by date). Drives the "Sales Over Time" area chart in the
    //     popup. We do NOT clip to RECENT_WINDOW_DAYS here - unlike
    //     `recent` which is explicitly a "last N days" view, the
    //     chart wants to surface ALL of the user's history so a
    //     dataset older than 30 days still gets a chart. Only days
    //     with at least one order appear (sparse-but-true > filled
    //     with zeros). Rows missing a parseable date are dropped so
    //     a malformed column doesn't poison the timeline.
    {
      const buckets = Object.create(null);
      for (const e of enriched) {
        if (!e.date) continue;
        if (!buckets[e.date]) {
          buckets[e.date] = { date: e.date, revenue: 0, quantity: 0, orders: 0 };
        }
        buckets[e.date].revenue += e.revenue || 0;
        buckets[e.date].quantity += e.quantity || 0;
        buckets[e.date].orders += 1;
      }
      const series = Object.values(buckets)
        .sort(function (a, b) { return a.date.localeCompare(b.date); })
        .slice(-MAX_DATE_ROWS);
      result.byDate = series.length ? series : null;
    }

    // 5. Color-coding bins. Per-sheet percentile rank into a 5-bin
    //    red→green palette so the popup can offer "Color-code rows
    //    by revenue" without recomputing the distribution in the
    //    browser. Sorted ascending by revenue so bin 0 = lowest,
    //    bin 4 = highest. Rows without a positive, parseable
    //    revenue are skipped (not binned) so a missing field reads
    //    visually as "no data" rather than "low revenue".
    {
      const ranked = enriched
        .filter(function (e) { return e.revenue != null && e.revenue > 0; })
        .slice()
        .sort(function (a, b) { return a.revenue - b.revenue; });
      const nR = ranked.length;
      if (nR > 0) {
        const bins = [];
        const minR = ranked[0].revenue;
        const maxR = ranked[nR - 1].revenue;
        for (let i = 0; i < nR; i++) {
          // Map i into [0,1] and bin into 5 equal-sized buckets.
          // For nR===1 we land in the middle bin so a single-row
          // sheet doesn't render as worst-case red.
          const rank = nR === 1 ? 0.5 : i / (nR - 1);
          const colorIndex = Math.min(4, Math.floor(rank * 5));
          bins.push({ row: ranked[i].row, colorIndex: colorIndex, revenue: ranked[i].revenue });
        }
        result.rowColors = bins;
        result.colorScale = { min: minR, max: maxR };
      } else {
        result.rowColors = null;
        result.colorScale = null;
      }
    }

    // 6. Summary. Sales-flavored (replaces the old "no qty/date
    //    columns detected" string that was stale for sales data).
    const parts = [];
    if (rawInput.title) parts.push(rawInput.title);
    parts.push('$' + formatCurrency(totalRevenue) + ' total revenue');
    parts.push(orderCount + ' orders');
    if (catGroups.length) parts.push('top category: ' + catGroups[0].name);
    if (segGroups.length) parts.push('top segment: ' + segGroups[0].name);
    result.summary = parts.join(' • ');
  } catch (err) {
    // Single safety net. The contract is "never throws".
    result.notes.push('analyzer error: ' + (err && err.message ? err.message : String(err)));
  }
  return result;
}

module.exports = {
  analyze: analyze,
  // exposed for tests / docs:
  parseMoney: parseMoney,
  parseDate: parseDate,
  POS: POS,
  POSITION_NAMES: POSITION_NAMES
};
