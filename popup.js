'use strict';

(function () {
  // SheetPulse popup script.
  //
  // Wiring:
  //   1. On click, look up the active tab.
  //   2. If its URL is a Google Sheets URL, extract the spreadsheetId.
  //   3. POST that id to `${API_BASE}/api/analyze` with the bundled X-API-Key.
  //   4. Render the analyzer's response - sheet card + top revenue
  //      orders + category bars + segment bars + recent activity +
  //      totals + notes - into #results-container cards.
  //
  // The analyzer assumes a canonical 7-column sales-tracker layout
  // (Order ID / Date / Product Name / Category / Quantity / Unit
  // Price / Customer Segment). Mismatches surface in the notes card.

  // Hard cap for one analyze request. Slightly under the worst-case
  // Render free-tier cold start (~30s after a ~15min idle spin-down).
  var REQUEST_TIMEOUT_MS = 28000;

  // ---- DOM helpers ---------------------------------------------------------

  function $(id) { return document.getElementById(id); }

  function setStatusPill(text, kind) {
    var el = $('status-pill');
    if (!el) return;
    el.textContent = text;
    el.className = 'show' + (kind ? ' ' + kind : '');
  }

  function hideStatusPill() {
    var el = $('status-pill');
    if (el) el.className = '';
  }

  function setStatusDot(state) {
    var dot = $('status-dot');
    if (!dot) return;
    dot.className = 'status-dot' + (state ? ' ' + state : '');
  }

  function showSkeleton(show) {
    var el = $('skeleton');
    if (el) el.className = show ? 'show' : '';
  }

  function clearResults() {
    var container = $('results-container');
    if (container) {
      container.innerHTML = '';
      container.className = '';
    }
  }

  function showResults() {
    var container = $('results-container');
    if (container) container.className = 'show';
  }

  // ---- config + URL helpers -----------------------------------------------

  function getConfig() {
    var cfg = window.SHEETPULSE_CONFIG;
    if (!cfg || typeof cfg !== 'object') return null;
    if (!cfg.API_KEY || typeof cfg.API_KEY !== 'string') return null;
    if (cfg.API_KEY.indexOf('REPLACE') === 0) return null;
    if (!cfg.API_BASE || typeof cfg.API_BASE !== 'string') return null;
    return cfg;
  }

  function extractSpreadsheetId(url) {
    if (typeof url !== 'string') return null;
    var m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,80})/);
    return m ? m[1] : null;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[c];
    });
  }

  function formatNumber(n) {
    if (n == null || !Number.isFinite(n)) return '-';
    var abs = Math.abs(n);
    if (abs >= 1e9) return (n / 1e9).toFixed(1) + 'B';
    if (abs >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (abs >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    if (abs >= 1000) return n.toLocaleString();
    return (Math.round(n * 100) / 100).toString();
  }

  function formatMoney(n) {
    if (n == null || !Number.isFinite(n)) return '-';
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
    return '$' + n.toFixed(2);
  }

  // Round `n` up to the next "nice" axis max so the y-axis lands on a
  // round milestone (..., 200, 500, 1000, 2000, 5000, ...) rather
  // than e.g. $1.87k which forces the tallest bar to look 87% filled.
  // Matches the snap-to-1/2/5/10 pattern that human eyes expect on a
  // chart axis.
  function niceCeiling(n) {
    if (!n || !Number.isFinite(n) || n <= 0) return 10;
    var power = Math.pow(10, Math.floor(Math.log10(n)));
    var fraction = n / power;
    var mult;
    if (fraction <= 1)      mult = 1;
    else if (fraction <= 2) mult = 2;
    else if (fraction <= 5) mult = 5;
    else                    mult = 10;
    return power * mult;
  }

  // ---- card sections -------------------------------------------------------

  function renderSheetCard(body) {
    var sheetName = body.title || 'Untitled sheet';
    var meta = body.rowCount + ' rows \u00D7 ' + body.columnCount + ' cols';
    if (body.truncated) meta += ' (truncated)';

    var summaryLine = '';
    if (body.summary) {
      var trimmed = body.summary;
      // Drop a leading "Title \u2022 " prefix so we don't duplicate the
      // sheet name shown above.
      if (body.title && trimmed.indexOf(body.title) === 0) {
        trimmed = trimmed.slice(body.title.length).replace(/^\s*[\u2022\u00B7]\s*/, '');
      }
      if (trimmed) {
        summaryLine = '<div class="summary-line">' + escapeHtml(trimmed) + '</div>';
      }
    }

    return (
      '<div class="card sheet-card">' +
        '<div class="sheet-name" title="' + escapeHtml(sheetName) + '">' + escapeHtml(sheetName) + '</div>' +
        '<div class="sheet-meta">' + escapeHtml(meta) + '</div>' +
        summaryLine +
      '</div>'
    );
  }

  // Top revenue orders. Each row shows the order id, the product name
  // (sub-line), and the revenue formatted as currency.
  function renderTopRevenueCard(items) {
    var html = '<div class="card"><div class="card-header">';
    html += '<div class="card-title"><span class="label">Top by Revenue</span></div>';
    html += '<span class="card-count">' + items.length + '</span>';
    html += '</div>';
    for (var i = 0; i < items.length; i++) {
      var t = items[i];
      var subParts = [];
      if (t.product) subParts.push(t.product);
      if (t.category) subParts.push(t.category);
      var subHtml = subParts.length
        ? '<span class="label-sub">' + escapeHtml(subParts.join(' \u00B7 ')) + '</span>'
        : '';
      html += '<div class="item">';
      html += '<div class="item-label">' + escapeHtml(t.label) + subHtml + '</div>';
      html += '<div class="item-value">' + formatMoney(t.Revenue) + '</div>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  // Totals grid (Revenue / Quantity sold / Unit Price avg). The popup
  // shows "Revenue" with the $ format prefix because money.
  function renderTotalsCard(totals) {
    var html = '<div class="card"><div class="card-header">';
    html += '<div class="card-title"><span class="label">Totals</span></div>';
    var keys = Object.keys(totals);
    html += '<span class="card-count">' + keys.length + '</span>';
    html += '</div>';
    html += '<div class="totals-grid">';
    for (var i = 0; i < keys.length; i++) {
      var name = keys[i];
      var t = totals[name];
      var isMoney = (name === 'Total Revenue');
      var sumDisplay = isMoney ? formatMoney(t.sum) : formatNumber(t.sum);
      html += '<div class="total-tile">';
      html += '<div class="col-name" title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</div>';
      html += '<div class="col-sum">' + sumDisplay + '</div>';
      html += '<div class="col-meta">' + t.count + ' rows \u00B7 avg ' +
        (isMoney ? formatMoney(t.avg) : formatNumber(t.avg)) + '</div>';
      html += '</div>';
    }
    html += '</div></div>';
    return html;
  }

  // Generic horizontal-bar renderer (used by Category + Segment).
  // items is an array of objects with a name-shaped key, a revenue,
  // a quantity, and an orders count. We render bars proportional to
  // the highest revenue so the chart is self-normalising.
  function renderBarCard(title, items) {
    var html = '<div class="card"><div class="card-header">';
    html += '<div class="card-title"><span class="label">' + escapeHtml(title) + '</span></div>';
    html += '<span class="card-count">' + items.length + '</span>';
    html += '</div>';
    html += '<div class="bar-list">';
    var maxRev = 0;
    for (var j = 0; j < items.length; j++) {
      if (items[j].revenue > maxRev) maxRev = items[j].revenue;
    }
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var pct = maxRev > 0 ? Math.max(4, Math.round((it.revenue / maxRev) * 100)) : 4;
      html += '<div class="bar-row">';
      html += '<div class="bar-row-header">';
      html += '<div class="bar-row-label" title="' + escapeHtml(it.name) + '">' + escapeHtml(it.name) + '</div>';
      html += '<div class="bar-row-value">' + formatMoney(it.revenue) + '</div>';
      html += '</div>';
      html += '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>';
      html += '<div class="bar-row-meta">' + it.orders + ' orders \u00B7 ' +
        formatNumber(it.quantity) + ' units</div>';
      html += '</div>';
    }
    html += '</div></div>';
    return html;
  }

  function renderCategoryCard(items) {
    var normalised = items.map(function (e) {
      return { name: e.category, revenue: e.revenue, quantity: e.quantity, orders: e.orders };
    });
    return renderBarCard('Revenue by Category', normalised);
  }

  function renderSegmentCard(items) {
    var normalised = items.map(function (e) {
      return { name: e.segment, revenue: e.revenue, quantity: e.quantity, orders: e.orders };
    });
    return renderBarCard('Revenue by Segment', normalised);
  }

  // Sales Over Time as an SVG area chart. With up to 30 daily bars
  // packed into the popup's 360px chart area, an area+line chart
  // reads better than vertical bars (no anti-alias muddiness on
  // ~8px-wide columns). Pure SVG - no Chart.js dependency - so the
  // extension bundle stays tiny.
  function renderSalesChartCard(items) {
    if (!Array.isArray(items) || items.length === 0) return '';
    var n = items.length;

    // Find the data peak so we can highlight it with a dot.
    var maxRev = 0;
    var peakIdx = 0;
    for (var i = 0; i < n; i++) {
      if (items[i].revenue > maxRev) {
        maxRev = items[i].revenue;
        peakIdx = i;
      }
    }
    // Bail out when the chart would render as a flat line at the
    // bottom (every row's revenue failed to parse, or every revenue
    // is genuinely zero) - niceCeiling(0) returns 10 as a sentinel
    // and a flat-line chart with "peak $0.00 on " is misleading.
    // Also bail out on a single data point - the area path would
    // collapse to a zero-width triangle that adds no insight.
    if (maxRev <= 0 || n < 2) return '';

    // Snap y-axis to a round milestone so the chart tops out cleanly
    // instead of e.g. clipping at 87% of the frame.
    var yMax = niceCeiling(maxRev);

    // Fixed viewBox 360 × 130. Padding: 40 left for $ labels, 22
    // bottom for date labels, 14 top, 12 right.
    var VW = 360, VH = 130;
    var padL = 40, padR = 12, padT = 14, padB = 22;
    var chartW = VW - padL - padR;
    var chartH = VH - padT - padB;

    // For a single data point, centre it horizontally; otherwise
    // distribute points evenly.
    var stepX = n > 1 ? chartW / (n - 1) : 0;
    var points = [];
    for (var j = 0; j < n; j++) {
      var px = n > 1 ? (padL + stepX * j) : (padL + chartW / 2);
      var py = padT + chartH - (items[j].revenue / yMax) * chartH;
      points.push({ x: px, y: py });
    }

    function fnum(v) { return v.toFixed(1); }

    // Build the polyline path. Rounded so the SVG reads clean at any
    // rendered size.
    var pathLine = 'M' + fnum(points[0].x) + ',' + fnum(points[0].y);
    for (var k = 1; k < n; k++) {
      pathLine += 'L' + fnum(points[k].x) + ',' + fnum(points[k].y);
    }
    var baselineY = padT + chartH;
    var pathArea = pathLine +
      'L' + fnum(points[n - 1].x) + ',' + fnum(baselineY) +
      'L' + fnum(points[0].x) + ',' + fnum(baselineY) + 'Z';

    function fmtDate(s) {
      if (!s) return '';
      var parts = s.split('-');
      if (parts.length !== 3) return s;
      var months = ['Jan','Feb','Mar','Apr','May','Jun',
                    'Jul','Aug','Sep','Oct','Nov','Dec'];
      var m = parseInt(parts[1], 10) - 1;
      if (m < 0 || m > 11) return parts[1] + '/' + parts[2];
      return months[m] + ' ' + parseInt(parts[2], 10);
    }

    var firstIdx = 0;
    var midIdx   = Math.floor((n - 1) / 2);
    var lastIdx  = n - 1;

    var GRADIENT_ID = 'sp-sales-area';
    var svg =
      '<svg class="chart-svg" viewBox="0 0 ' + VW + ' ' + VH + '"' +
      ' preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="' + GRADIENT_ID + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="var(--accent)" stop-opacity="0.32"/>' +
          '<stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>' +
        '</linearGradient>' +
      '</defs>';

    // Three horizontal grid lines (top, mid, baseline). The baseline
    // gets a slightly stronger stroke so it reads as the x-axis.
    svg += '<line class="chart-grid" x1="' + padL + '" x2="' + (VW - padR) +
           '" y1="' + padT + '" y2="' + padT + '"/>';
    svg += '<line class="chart-grid" x1="' + padL + '" x2="' + (VW - padR) +
           '" y1="' + fnum(padT + chartH / 2) + '" y2="' + fnum(padT + chartH / 2) + '"/>';
    svg += '<line class="chart-grid chart-x-axis" x1="' + padL + '" x2="' + (VW - padR) +
           '" y1="' + fnum(baselineY) + '" y2="' + fnum(baselineY) + '"/>';

    // Y-axis labels: $yMax at top, $yMax/2 mid, $0 baseline.
    svg += '<text class="chart-axis-y" x="' + (padL - 6) + '" y="' + (padT + 3) +
           '" text-anchor="end">' + escapeHtml(formatMoney(yMax)) + '</text>';
    svg += '<text class="chart-axis-y" x="' + (padL - 6) + '" y="' + fnum(padT + chartH / 2 + 3) +
           '" text-anchor="end">' + escapeHtml(formatMoney(yMax / 2)) + '</text>';
    svg += '<text class="chart-axis-y" x="' + (padL - 6) + '" y="' + (baselineY + 3) +
           '" text-anchor="end">$0</text>';

    // Area fill + line on top.
    svg += '<path class="chart-area" d="' + pathArea + '" fill="url(#' + GRADIENT_ID + ')"/>';
    svg += '<path class="chart-line" d="' + pathLine + '"/>';

    // Highlight the peak day with a slightly larger dot.
    svg += '<circle class="chart-dot chart-dot-peak" cx="' + fnum(points[peakIdx].x) +
           '" cy="' + fnum(points[peakIdx].y) + '" r="3.5"/>';

    // Three date markers along the x-axis (start / middle / end). The
    // middle one is hidden if it would collide with the endpoints in
    // a small dataset.
    svg += '<text class="chart-axis-x" x="' + fnum(points[firstIdx].x) +
           '" y="' + (VH - 6) + '" text-anchor="start">' +
           escapeHtml(fmtDate(items[firstIdx].date)) + '</text>';
    if (midIdx !== firstIdx && midIdx !== lastIdx) {
      svg += '<text class="chart-axis-x" x="' + fnum(points[midIdx].x) +
             '" y="' + (VH - 6) + '" text-anchor="middle">' +
             escapeHtml(fmtDate(items[midIdx].date)) + '</text>';
    }
    svg += '<text class="chart-axis-x" x="' + fnum(points[lastIdx].x) +
           '" y="' + (VH - 6) + '" text-anchor="end">' +
           escapeHtml(fmtDate(items[lastIdx].date)) + '</text>';

    svg += '</svg>';

    // Caption. Don't say "last" - byDate now spans however many
    // distinct dates exist in the user's data (up to the MAX_DATE_ROWS
    // cap), not necessarily the most recent N calendar days.
    var caption = n + (n === 1 ? ' day' : ' days') +
      ' \u00B7 peak ' + formatMoney(items[peakIdx].revenue) +
      ' on ' + fmtDate(items[peakIdx].date);

    var html =
      '<div class="card chart-card">' +
        '<div class="card-header">' +
          '<div class="card-title"><span class="label">Sales Over Time</span></div>' +
          '<span class="card-count">' + n + (n === 1 ? ' day' : ' days') + '</span>' +
        '</div>' +
        svg +
        '<div class="chart-caption">' + escapeHtml(caption) + '</div>' +
      '</div>';
    return html;
  }

  function renderRecentCard(items) {
    var html = '<div class="card"><div class="card-header">';
    html += '<div class="card-title"><span class="label">Recent Activity</span></div>';
    html += '<span class="card-count">' + (items.length > 0 ? 'last ' + items.length : '0') + '</span>';
    html += '</div>';
    for (var i = 0; i < items.length; i++) {
      var r = items[i];
      var subParts = [];
      if (r.product) subParts.push(r.product);
      if (r.date) subParts.push(r.date);
      html += '<div class="item">';
      html += '<div class="item-label">';
      html += escapeHtml(r.label);
      if (subParts.length) {
        html += '<span class="label-sub">' + escapeHtml(subParts.join(' \u00B7 ')) + '</span>';
      }
      html += '</div>';
      html += '<div class="item-value">' + formatMoney(r.revenue) + '</div>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderNotes(notes) {
    if (!Array.isArray(notes) || notes.length === 0) return '';
    var html = '<div class="notes">';
    for (var i = 0; i < notes.length; i++) {
      html += '<div class="note-item">' + escapeHtml(notes[i]) + '</div>';
    }
    html += '</div>';
    return html;
  }

  // Empty state fires only when NONE of the analyzer's primary
  // sections produced data. We then distinguish three failure modes
  // so the user gets a real diagnostic instead of a misleading
  // static hint:
  //   1. Stale backend - the response is missing byProduct /
  //      byCategory / bySegment / byDate / recent entirely, which
  //      means the deployed / local backend is still running the
  //      pre-rewrite analyzer. (totals may still come back empty
  //      because the older analyzer's keyword lists didn't match
  //      the new column names.)
  //   2. Sheet has no rows - the analyzer reached the early-return
  //      path and pushed 'empty sheet (no rows)'.
  //   3. Schema mismatch - REQUIRED column missing. The note names
  //      exactly which column to add/move.
  //   4. Fallback - no notes but somehow still empty. Show the
  //      canonical column-position hint.
  function renderEmptyState(body) {
    var hasTop     = Array.isArray(body.topByStock) && body.topByStock.length > 0;
    var hasProduct = Array.isArray(body.byProduct) && body.byProduct.length > 0;
    var hasDate    = Array.isArray(body.byDate)    && body.byDate.length > 0;
    var hasCats    = Array.isArray(body.byCategory) && body.byCategory.length > 0;
    var hasSegs    = Array.isArray(body.bySegment)  && body.bySegment.length > 0;
    var hasTotals  = !!body.totals && Object.keys(body.totals).length > 0;
    if (hasTop || hasProduct || hasDate || hasCats || hasSegs || hasTotals) return '';

    var isStaleBackend =
      body.byProduct === undefined ||
      body.byCategory === undefined ||
      body.bySegment  === undefined ||
      body.byDate     === undefined ||
      body.recent     === undefined;

    var mainText, detail;
    if (isStaleBackend) {
      mainText = 'Backend is running an older analyzer build.';
      detail =
        'The popup is up to date, but this response is missing the v2 ' +
        'insights (byProduct / byCategory / bySegment / byDate / ' +
        'recent). Push your repo to Render or restart npm start in ' +
        'the backend/ folder, then reload this extension.';
    } else if (Array.isArray(body.notes) && body.notes.length) {
      mainText = 'Analyzer ran but produced no insights.';
      detail = body.notes.join(' \u2022 ');
    } else {
      mainText = 'No insights for this sheet.';
      detail =
        'Expected columns: A Order ID, B Date, C Product Name, ' +
        'D Category, E Quantity, F Unit Price, G Total Revenue, ' +
        'H Customer Segment.';
    }
    return (
      '<div class="empty-state">' +
        '<span class="icon">\uD83D\uDCCA</span>' +
        escapeHtml(mainText) +
        '<div class="empty-state-hint">' + escapeHtml(detail) + '</div>' +
      '</div>'
    );
  }

  function renderResults(body) {
    var container = $('results-container');
    if (!container) return;
    // Card order is the "money-first read" for the demo video:
    // headline revenue number, then the trend chart (big picture),
    // then the ranked insights that explain the trend (top
    // products), the supporting breakdowns (category / segment),
    // then recency. The order-level "Top by Revenue" list is
    // dropped because the new Top Products chart aggregates more
    // usefully for at-a-glance reading; order-level rows remain
    // available in the analyzer payload (`topByStock`) for any
    // future caller that wants them.
    var sections = '';
    sections += renderSheetCard(body);
    if (body.totals && Object.keys(body.totals).length > 0) {
      sections += renderTotalsCard(body.totals);
    }
    if (Array.isArray(body.byDate) && body.byDate.length > 0) {
      sections += renderSalesChartCard(body.byDate);
    }
    if (Array.isArray(body.byProduct) && body.byProduct.length > 0) {
      sections += renderBarCard('Top Products by Revenue', body.byProduct);
    }
    if (Array.isArray(body.byCategory) && body.byCategory.length > 0) {
      sections += renderCategoryCard(body.byCategory);
    }
    if (Array.isArray(body.bySegment) && body.bySegment.length > 0) {
      sections += renderSegmentCard(body.bySegment);
    }
    if (Array.isArray(body.recent) && body.recent.length > 0) {
      sections += renderRecentCard(body.recent);
    }
    var emptyStateHtml = renderEmptyState(body);
    sections += emptyStateHtml;
    // Skip the standalone notes card when the empty-state already
    // displayed the notes inline (or used a different diagnostic).
    // Showing them twice would make the popup noisier without adding
    // signal. The standalone notes path is reserved for the case
    // where some data sections populated AND notes carry an
    // additional diagnostic (e.g. partial schema mismatch).
    if (!emptyStateHtml && Array.isArray(body.notes) && body.notes.length > 0) {
      sections += renderNotes(body.notes);
    }
    container.innerHTML = sections;
    showResults();
  }

  // ---- network -------------------------------------------------------------

  function analyze(spreadsheetId, cfg, oauthToken) {
    var url = cfg.API_BASE.replace(/\/+$/, '') + '/api/analyze';
    var controller = (typeof AbortController !== 'undefined')
      ? new AbortController()
      : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
    }
    var headers = {
      'Content-Type': 'application/json',
      'X-API-Key': cfg.API_KEY
    };
    if (oauthToken) {
      headers['Authorization'] = 'Bearer ' + oauthToken;
    }
    return fetch(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ spreadsheetId: spreadsheetId }),
      signal: controller ? controller.signal : undefined
    }).then(function (resp) {
      if (timer) clearTimeout(timer);
      return resp.json().then(function (body) {
        return { ok: resp.ok, status: resp.status, body: body };
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      var aborted = err && err.name === 'AbortError';
      if (aborted) {
        var msg = 'Request timed out after ' +
          Math.round(REQUEST_TIMEOUT_MS / 1000) + 's. ' +
          'If the server is on Render free tier it may be waking up from sleep ' +
          '(first request after ~15 min idle takes ~30s). Wait a few seconds and try again.';
        var e = new Error(msg);
        e.isTimeout = true;
        throw e;
      }
      throw err;
    });
  }

  // ---- OAuth-aware click handler ------------------------------------------

  /**
   * Perform the actual analysis once we have a spreadsheet id and an
   * OAuth token (or null if the user declined / OAuth is unavailable).
   * Extracted so the getAuthToken callback nesting stays readable.
   */
  function performAnalysis(id, cfg, oauthToken, analyzeBtn) {
    analyzeBtn.disabled = true;
    setStatusDot('live');
    hideStatusPill();
    clearResults();
    showSkeleton(true);
    setStatusPill('Reading "' + id.slice(0, 12) + '..."');

    analyze(id, cfg, oauthToken)
      .then(function (res) {
        showSkeleton(false);
        if (res.ok) {
          renderResults(res.body || {});
          // Publish the analyzed body so add-on scripts
          // (popup/features.js) can react - the Getting Started
          // card is hidden after the first successful analyze.
          try {
            document.dispatchEvent(new CustomEvent('sheetpulse:analyzed', {
              detail: { body: res.body || {}, spreadsheetId: id }
            }));
          } catch (_) { /* CustomEvent unavailable */ }
          window.__sheetpulseLastBody = res.body || {};
          window.__sheetpulseLastSpreadsheetId = id;
          setStatusPill(
            (res.body && res.body.summary) ? res.body.summary : 'Loaded.',
            'ok'
          );
          setStatusDot('idle');
        } else {
          var msg = (res.body && res.body.error) || ('HTTP ' + res.status);
          setStatusPill('Error: ' + msg, 'error');
          setStatusDot('error');
        }
      })
      .catch(function (err) {
        showSkeleton(false);
        if (err && err.isTimeout) {
          setStatusPill(err.message, 'error');
        } else {
          setStatusPill('Network error: ' + (err && err.message || 'unknown'), 'error');
        }
        setStatusDot('error');
      })
      .then(function () {
        analyzeBtn.disabled = false;
      });
  }

  var btn = $('analyze-btn');
  if (btn) {
    btn.addEventListener('click', function () {
      var cfg = getConfig();
      if (!cfg) {
        clearResults();
        hideStatusPill();
        setStatusPill(
          'Setup needed: copy config.example.js to config.js and paste a\n' +
          'hex key (must match backend/.env). See extension README.',
          'error'
        );
        setStatusDot('error');
        return;
      }

      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var tab = tabs && tabs[0];
        var tabUrl = tab && tab.url;
        var id = extractSpreadsheetId(tabUrl);

        if (!id) {
          btn.disabled = false;
          setStatusPill('Open a Google Sheets tab first, then click again.', 'error');
          setStatusDot('error');
          return;
        }

        // Get an OAuth token for the user's Google account.
        // First try the cached token (no prompt). If there isn't
        // one, trigger the interactive consent flow — the popup
        // may close during this, but on the next open + click the
        // cached token will be used instantly.
        chrome.identity.getAuthToken({ interactive: false }, function (token) {
          if (chrome.runtime.lastError || !token) {
            // No cached token — prompt the user. The popup may close
            // when Google's consent dialog opens; on the next open
            // the token will be cached and getAuthToken (non-
            // interactive) will return it instantly.
            chrome.identity.getAuthToken({ interactive: true }, function (token) {
              if (chrome.runtime.lastError || !token) {
                // OAuth declined or unavailable. Fall back to the
                // service-account path (the backend will use its SA).
                performAnalysis(id, cfg, null, btn);
              } else {
                performAnalysis(id, cfg, token, btn);
              }
            });
          } else {
            performAnalysis(id, cfg, token, btn);
          }
        });
      });
    });
  }
})();
