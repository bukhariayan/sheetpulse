'use strict';

(function () {
  // SheetPulse popup script.
  //
  // Wiring:
  //   1. On click, look up the active tab tab.
  //   2. If its URL is a Google Sheets URL, extract the spreadsheetId.
  //   3. POST that id to `${API_BASE}/api/analyze` with the bundled X-API-Key.
  //   4. Render a one-line summary into #status.
  //
  // Security notes:
  //   - The API key is read from window.SHEETPULSE_CONFIG (loaded by config.js).
  //   - We never echo the key into the DOM or any error message.
  //   - We never accept a spreadsheetId from user input — only from the
  //     active tab's URL — so the popup can't be tricked into using someone
  //     else's key against an attacker's spreadsheet.

  function setStatus(text, kind) {
    var el = document.getElementById('status');
    if (!el) return;
    el.textContent = text;
    el.className = kind || '';
  }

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

  // Hard cap for one analyze request. Chosen slightly below the
  // worst-case Render free-tier cold start (~30s after a ~15min idle
  // spin-down) so the user sees a clear message instead of a frozen popup.
  // 28s is short enough that the popup feels responsive on the timeout
  // path; 30s would technically catch the cold start but leaves no slack
  // for normal Sheets API latency.
  var REQUEST_TIMEOUT_MS = 28000;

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
        'X-API-Key': cfg.API_KEY,
      },
      body: JSON.stringify({ spreadsheetId: spreadsheetId }),
      signal: controller ? controller.signal : undefined,
    }).then(function (resp) {
      if (timer) clearTimeout(timer);
      return resp.json().then(function (body) {
        return { ok: resp.ok, status: resp.status, body: body };
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      // DOMException with name 'AbortError' is what fetch rejects with
      // when the AbortController fires. Surface it as a distinct,
      // actionable message instead of a generic "Network error".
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

  var btn = document.getElementById('analyze-btn');
  if (btn) {
    btn.addEventListener('click', function () {
      var cfg = getConfig();
      if (!cfg) {
        setStatus(
          'Setup needed: copy config.example.js to config.js and paste a\n' +
          'hex key (must match backend/.env). See extension README.',
          'error'
        );
        return;
      }

      btn.disabled = true;
      setStatus('Reading current tab...');

      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var tab = tabs && tabs[0];
        var tabUrl = tab && tab.url;
        var id = extractSpreadsheetId(tabUrl);

        if (!id) {
          btn.disabled = false;
          setStatus('Open a Google Sheets tab first, then click again.', 'error');
          return;
        }

        setStatus('Analyzing "' + id.slice(0, 12) + '..."');

        analyze(id, cfg)
          .then(function (res) {
            if (res.ok) {
              var b = res.body || {};
              var title = b.title ? '"' + b.title + '"' : id;
              var trunc = b.truncated ? ' (truncated)' : '';
              setStatus(
                'Loaded ' + (b.rowCount || 0) + ' rows x ' +
                (b.columnCount || 0) + ' cols from ' + title + trunc,
                'ok'
              );
            } else {
              var msg = (res.body && res.body.error) || ('HTTP ' + res.status);
              setStatus('Error: ' + msg, 'error');
            }
          })
          .catch(function (err) {
            if (err && err.isTimeout) {
              setStatus(err.message, 'error');
            } else {
              setStatus('Network error: ' + (err && err.message || 'unknown'), 'error');
            }
          })
          .then(function () {
            btn.disabled = false;
          });
      });
    });
  }
})();
