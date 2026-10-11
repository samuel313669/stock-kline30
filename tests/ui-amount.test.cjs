const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, currentBarDefaults, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

function amountFixture(req) {
  const response = allTimeframesFixture(req);
  if (!response) return;
  return response.json().then(data => {
    data.bars = data.bars.map((bar, i) => [...bar.slice(0, 6), 999999, i === 1 ? null : i === 2 ? 0 : i === 3 ? 123.25 : (i + 1) * 1e6]);
    return new Response(JSON.stringify(data));
  });
}

test('amount selection renders raw bars, synchronized controls, cursor values and saved parameters', async t => {
  const ui = setup(t, amountFixture, null, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const reads = ui.requests.length;
  $('[data-chart-sub="amount"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'amount');
  assert.equal($('.sub-indicator-select').value, 'amount');
  assert.equal($('.sub-indicator-button[data-sub-mode="amount"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('.sub-indicator-select option[value="amount"]').parentElement.label, '成交量与资金');
  assert.equal(window.document.querySelectorAll('[data-amount-bar-index]').length, 79);
  assert.equal($('[data-volume-bar-index]'), null);
  const first = $('[data-amount-bar-index="0"]');
  assert.equal(first.getAttribute('fill'), 'none');
  assert.ok(Number(first.getAttribute('height')) > 0);
  assert.equal($('[data-amount-bar-index="2"]').getAttribute('height'), '0');
  assert.equal($('[data-amount-bar-index="1"]'), null);
  assert.match($('.sub-indicator-legend').textContent, /成交额 AMOUNT.*元.*成交额 8000\.00万元/s);
  assert.ok($('[data-sub-series="amountMa5"]'));
  const hit = i => $(`[data-bar-index="${i}"]`);
  hit(1).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('[data-sub-reading="amount"]').textContent, /成交额 —/);
  hit(3).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.sub-information-groups').textContent, /成交额 123\.25元/);
  assert.match($('[data-sub-reading="amount"]').textContent, /成交额 123\.25元/);
  assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
  $('[data-parameter-group="amount"]').value = '2,4';
  $('.indicator-apply').click();
  await waitFor(() => $('[data-sub-series="amountMa2"]'));
  const preferences = savedPreferences(ui);
  const settings = JSON.parse(preferences['kline30.chart-indicators.v3']);
  assert.equal(settings.subIndicator, 'amount');
  assert.deepEqual(settings.subPanes[settings.activeSubPane - 1].periodOverrides['30'].amount.periods, [2, 4]);
  assert.deepEqual(settings.periodOverrides['30'].volume.periods, [5, 10, 20]);
  assert.equal(ui.requests.length, reads);
  $('.scheme-name').value = '成交额方案';
  $('.scheme-save').click();
  $('[data-chart-sub="volume"]').click();
  await waitFor(() => $('[data-volume-bar-index]'));
  assert.equal($('[data-amount-bar-index]'), null);
  $('.scheme-restore').click();
  await waitFor(() => $('[data-amount-bar-index]'));
  assert.equal($('[data-parameter-group="amount"]').value, '2,4');
  const restored = setup(t, amountFixture, null, preferences);
  await waitFor(() => restored.$('[data-amount-bar-index]'));
  assert.equal(restored.$('[data-chart-sub="amount"]').getAttribute('aria-pressed'), 'true');
  assert.equal(restored.$('[data-parameter-group="amount"]').value, '2,4');
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(restored.errors, []);
});

test('amount remains selectable with correctly aligned bars across all eight timeframes', async t => {
  const ui = setup(t, amountFixture, null), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-chart-sub="amount"]').click();
  await waitFor(() => $('[data-amount-bar-index]'));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('[data-amount-bar-index]'));
    assert.equal($('[data-sub-indicator]').dataset.subIndicator, 'amount');
    assert.equal(window.document.querySelectorAll('[data-amount-bar-index]').length,
      window.document.querySelectorAll('[data-bar-index]').length - Number(Boolean($('[data-bar-index="1"]'))));
    assert.ok($('.sub-indicator-legend').textContent.includes(' / 元'));
    assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
  }
  assert.deepEqual(ui.errors, []);
});

test('legacy bars leave missing amount blank and show an explicit message', async t => {
  const ui = setup(t), { $ } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.sub-indicator-button[data-sub-mode="amount"]').click();
  await waitFor(() => $('[data-sub-empty="amount"]'));
  assert.match($('[data-sub-empty="amount"]').textContent, /成交额数据缺失/);
  assert.match($('[data-sub-reading="amount"]').textContent, /成交额 —/);
  assert.equal($('[data-amount-bar-index]'), null);
  assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});
