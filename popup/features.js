'use strict';

/**
 * popup/features.js
 *
 * Add-on for popup.js. Loaded AFTER popup.js in popup.html.
 *
 *   1. "Getting Started" card shown on the popup's first open,
 *      before any Analyze click. Shows the canonical schema so
 *      the user knows how to format their sheet. Auto-hides
 *      after the first successful analyze.
 *
 *   With Google OAuth there is no service-account email to share —
 *   the user just clicks Analyze and grants read-only sheet access
 *   through Google's consent screen.
 */

(function () {
  // ---- DOM helpers --------------------------------------------------------

  function $(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[c];
    });
  }

  // ---- Schema (mirrored from backend/routes/setupInfo.js) -----------------

  var SCHEMA_COLUMNS = [
    { letter: 'A', name: 'Order ID' },
    { letter: 'B', name: 'Date' },
    { letter: 'C', name: 'Product Name' },
    { letter: 'D', name: 'Category' },
    { letter: 'E', name: 'Quantity' },
    { letter: 'F', name: 'Unit Price' },
    { letter: 'G', name: 'Total Revenue' },
    { letter: 'H', name: 'Customer Segment' }
  ];

  // ---- Setup card --------------------------------------------------------

  var SETUP_CARD_ID = 'setup-card';

  function buildSetupCardHtml() {
    return (
      '<div class="card setup-card" id="' + SETUP_CARD_ID + '">' +
        '<div class="card-header">' +
          '<div class="card-title"><span class="label">Getting started</span></div>' +
        '</div>' +
        '<div class="setup-step">' +
          '<span class="setup-step-num">1</span>' +
          '<div class="setup-step-content">' +
            'Format your sheet with these 8 columns (column <strong>G</strong> must be Total Revenue):' +
            '<div class="setup-schema-row">' +
              SCHEMA_COLUMNS.map(function (c) {
                return '<div><span class="col-letter">' + escapeHtml(c.letter) +
                  '</span> ' + escapeHtml(c.name) + '</div>';
              }).join('') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="setup-step">' +
          '<span class="setup-step-num">2</span>' +
          '<div class="setup-step-content">' +
            'Click <strong>Analyze Sheet Trends</strong>. ' +
            'Google will ask to let SheetPulse read your spreadsheet — approve once and it works for every sheet you open.' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function insertSetupCard() {
    var html = buildSetupCardHtml();
    if (!html) return;
    var container = $('results-container');
    if (!container) return;
    container.insertAdjacentHTML('afterbegin', html);
    container.className = (container.className || '') + ' show';
  }

  function removeSetupCard() {
    var existing = $(SETUP_CARD_ID);
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  // ---- Event handling ---------------------------------------------------

  function onAnalyzed() {
    removeSetupCard();
  }

  // ---- Bootstrap --------------------------------------------------------

  function init() {
    // 1. Show schema reference card on first open.
    insertSetupCard();

    // 2. Hide after first successful analyze.
    document.addEventListener('sheetpulse:analyzed', onAnalyzed);

    // 3. If popup.js already analyzed before this script loaded
    //    (race condition), suppress the card immediately so it
    //    doesn't flash on subsequent popup opens.
    if (window.__sheetpulseLastBody && window.__sheetpulseLastSpreadsheetId) {
      onAnalyzed();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
