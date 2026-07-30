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
  //   1. Stale backend - the response is missing byCategory /
  //      bySegment / recent entirely, which means the deployed /
  //      local backend is still running the pre-rewrite heuristic
  //      analyzer (totals came back empty because its keyword lists
  //      didn't match the new column names).
  //   2. Sheet has no rows - the analyzer reached the early-return
  //      path and pushed 'empty sheet (no rows)'.
  //   3. Schema mismatch - REQUIRED column missing. The note names
  //      exactly which column to add/move.
  //   4. Fallback - no notes but somehow still empty. Show the
  //      canonical column-position hint.
  function renderEmptyState(body) {
    var hasTop = Array.isArray(body.topByStock) && body.topByStock.length > 0;
    var hasCats = Array.isArray(body.byCategory) && body.byCategory.length > 0;
    var hasSegs = Array.isArray(body.bySegment) && body.bySegment.length > 0;
    var hasTotals = !!body.totals && Object.keys(body.totals).length > 0;
    if (hasTop || hasCats || hasSegs || hasTotals) return '';

    var isStaleBackend =
      body.byCategory === undefined ||
      body.bySegment === undefined ||
      body.recent === undefined;

    var mainText, detail;
    if (isStaleBackend) {
      mainText = 'Backend is running an older analyzer build.';
      detail =
        'The popup is up to date, but this response is missing the v2 ' +
        'insights (byCategory / bySegment / recent). Push your repo to ' +
        'Render or restart npm start in the backend/ folder, then ' +
        'reload this extension.';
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
    // headline revenue number, then the ranked insights that explain
    // it, then detail rows (top orders, recency), then diagnostics.
    var sections = '';
    sections += renderSheetCard(body);
    if (body.totals && Object.keys(body.totals).length > 0) {
      sections += renderTotalsCard(body.totals);
    }
    if (Array.isArray(body.byCategory) && body.byCategory.length > 0) {
      sections += renderCategoryCard(body.byCategory);
    }
    if (Array.isArray(body.bySegment) && body.bySegment.length > 0) {
      sections += renderSegmentCard(body.bySegment);
    }
    if (Array.isArray(body.topByStock) && body.topByStock.length > 0) {
      sections += renderTopRevenueCard(body.topByStock);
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

  function analyze(spreadsheetId, cfg) {
    var url = cfg.API_BASE.replace(/\/+$/, '') + '/api/analyze';
    var controller = (typeof AbortController !== 'undefined')
      ? new AbortController()
      : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
    }
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': cfg.API_KEY
      },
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

  // ---- click handler -------------------------------------------------------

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

      btn.disabled = true;
      setStatusDot('live');
      hideStatusPill();
      clearResults();
      showSkeleton(true);

      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var tab = tabs && tabs[0];
        var tabUrl = tab && tab.url;
        var id = extractSpreadsheetId(tabUrl);

        if (!id) {
          btn.disabled = false;
          showSkeleton(false);
          hideStatusPill();
          setStatusPill('Open a Google Sheets tab first, then click again.', 'error');
          setStatusDot('error');
          return;
        }

        setStatusPill('Reading "' + id.slice(0, 12) + '..."');

        analyze(id, cfg)
          .then(function (res) {
            showSkeleton(false);
            if (res.ok) {
              renderResults(res.body || {});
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
            btn.disabled = false;
          });
      });
    });
  }
})();
