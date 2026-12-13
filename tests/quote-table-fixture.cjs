const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { waitFor } = require('./ui-fixture.cjs');

const target = '2026-10-16', previous = '2026-10-15';
const stockList = count => Array.from({ length: count }, (_, i) => ({ key: String(i + 1).padStart(6, '0'), code: String(i + 1).padStart(6, '0') + '.SZ', name: '股票' + i }));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const quote = (key, values = {}) => ({ key, date: target, asOf: target + 'T15:00:00+08:00', missing: {}, ...values });

function setup(t, { count = 7, saved, intercept = () => undefined, quoteValues = () => ({}), analysisValues = () => ({}) } = {}) {
  const dom = new JSDOM('<section id="quotes"></section>', { url: 'http://localhost', runScripts: 'outside-only' });
  t.after(() => { table.activate(false); dom.window.close(); });
  const { window } = dom, root = window.document.querySelector('#quotes'), requests = [];
  window.KlineQuoteAnalysis = require('../frontend/quote-analysis-core.js');
  window.KlineIndicatorStats = require('../frontend/indicator-stats-core.js');
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.eval(fs.readFileSync(path.join(__dirname, '../frontend/quotes.js'), 'utf8'));
  let scope = { stocks: stockList(count), label: '当前筛选名单' }, adjustment = 'qfq', job = 0;
  const jobs = new Map();
  const table = window.createQuoteTable({ root, saved, escapeHTML: value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]),
    getScope: () => scope, getAnalysisContext: () => ({ adjust: adjustment, parameters: {} }), onAdjustment: value => { adjustment = value; },
    getGroups: () => ({ names: ['自选1'], active: 0 }), getMembership: () => ({ included: true, label: scope.label }),
    onGroup() {}, onSelect() {}, onProgress() {}, onOpen() {}, onManage() {}, onSave() {},
    request: async (route, options = {}) => {
      if (options.body) options = { ...options, body: JSON.parse(JSON.stringify(options.body)) };
      const req = { route, ...options }; requests.push(req);
      const result = intercept(req); if (result !== undefined) return await result;
      if (route === '/api/quotes/calendar') return { dates: [previous, target], asOf: '2026-10-17T16:00:00+08:00' };
      if (route === '/api/quotes/query') return { rows: options.body.codes.map(({ key }) => quote(key, quoteValues(key, options.body))) };
      if (route === '/api/quotes/analysis/jobs') { const id = 'job-' + ++job; jobs.set(id, options.body); return { id, background: !!options.body.background }; }
      if (route.endsWith('/cancel')) return {};
      const id = route.match(/jobs\/([^/]+)/)?.[1], body = jobs.get(id), params = new URL(route, 'http://localhost').searchParams;
      const offset = Number(params.get('offset')), limit = Number(params.get('limit') || 300);
      return { status: 'complete', total: body.codes.length, date: body.date === 'latest' ? target : body.date,
        rows: body.codes.slice(offset, offset + limit).map(({ key }) => quote(key, analysisValues(key, body))) };
    }
  });
  const $ = selector => root.querySelector(selector);
  return { table, root, window, requests, $, summary: (field, stat = 'mean') => $(`[data-quote-summary="${stat}"] [data-quote-summary-field="${field}"]`),
    activate: () => table.activate(true), settled: () => waitFor(() => root.getAttribute('aria-busy') === 'false'),
    scope(stocks) { scope = { stocks, label: '新名单' }; table.syncScope(); },
    change(selector, value) { const node = $(selector); node.value = value; node.dispatchEvent(new window.Event('change', { bubbles: true })); }
  };
}

module.exports = { setup, target, previous, stockList, deferred, quote, waitFor };
