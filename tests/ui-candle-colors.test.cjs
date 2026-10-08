const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year, allTimeframesFixture } = require('./ui-fixture.cjs');

test('week and month colors, reference lines, legends and tooltips use the same aggregated baseline', async t => {
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    if (!['week', 'month'].includes(period)) return allTimeframesFixture(req);
    const prior = `${Number(year) - 1}-12-31`, start = `${year}-01-05`, end = `${year}-01-${period === 'week' ? '09' : '30'}`;
    const dailyPrior = `${year}-01-${period === 'week' ? '08' : '29'}`;
    return jsonResponse({ ...stocks[0], meta: { period },
      bars: [[prior, '15:00', 10, 20, 5, 12, 100], [end, '15:00', 13, 16, 11, 14, 200]],
      dailyBars: [[prior, '15:00', 11, 14, 10, 12, 100], [dailyPrior, '15:00', 15, 17, 14, 15, 100],
        [end, '15:00', 15, 16, 11, 14, 100]],
      periodStarts: { [prior]: `${Number(year) - 1}-12-29`, [end]: start },
      previousCloses: { [prior]: { date: `${Number(year) - 1}-12-30`, open: 10, high: 20, low: 5, close: 10 },
        [start]: { date: prior, open: 11, high: 14, low: 10, close: 12 },
        [end]: { date: dailyPrior, open: 15, high: 17, low: 14, close: 15 } } });
  };
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  for (const [period, previous, current] of [['week', '上周', '本周'], ['month', '上月', '本月']]) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    $('.range-preset[data-days="2"]').click();
    $('.candle-color-button[data-color-mode="previousClose"]').click();
    await waitFor(() => $('.zoom-size').textContent.startsWith('2 / 2') && $('[data-candle-body-index="0"]')
      && $('[data-candle-body-index="1"]').dataset.colorReferenceKind === 'previousClose');
    const body = index => $(`[data-candle-body-index="${index}"]`);
    assert.equal($('[data-previous-close-value]').dataset.previousCloseValue, '12');
    assert.match($('.chart-legend').textContent, new RegExp(`高于${previous}收盘`));
    const volumeColors = {};
    for (const [mode, value, label] of [['previousClose', 12, previous + '收盘'], ['previousLow', 5, previous + '最低'],
      ['previousHigh', 20, previous + '最高'], ['previousOpen', 10, previous + '开盘'],
      ['todayOpen', 13, current + '开盘'], ['firstHigh', 12, previous + '收盘'], ['firstLow', 12, previous + '收盘']]) {
      $(`.candle-color-button[data-color-mode="${mode}"]`).click();
      await waitFor(() => body(1).dataset.colorReferenceValue === String(value));
      assert.equal(body(0).dataset.colorReferenceValue, mode === 'todayOpen' ? '10' : '');
      assert.equal(body(0).getAttribute('fill') === '#91a1b8', mode !== 'todayOpen');
      assert.match($('.candle-color-rule').textContent, new RegExp(mode === 'todayOpen' ? current : previous));
      $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
      assert.match($('.tooltip').textContent, new RegExp(`${previous}收盘 12.00`));
      if (mode !== 'previousClose') assert.match($('.tooltip').textContent, new RegExp(`配色基准：${label} ${value.toFixed(2)}`));
      if (mode === 'todayOpen') assert.equal($('[data-today-open-reference-value="13"]').querySelector('title').textContent, label + ' 13.00');
      if (mode.startsWith('previous') && mode !== 'previousClose') {
        assert.equal($(`[data-previous-price-reference-value="${value}"]`).querySelector('title').textContent, label + ' ' + value.toFixed(2));
      }
      if (!mode.startsWith('first')) assert.equal($(`.candle-color-button[data-color-mode="${mode}"]`).textContent, label + (mode === 'previousClose' ? '' : '价'));
      volumeColors[mode] = $('[data-volume-bar-index="1"]').getAttribute('stroke');
    }
    assert.notEqual(volumeColors.previousHigh, volumeColors.previousLow);
    assert.equal(volumeColors.firstHigh, volumeColors.previousClose);
    assert.equal(volumeColors.firstLow, volumeColors.previousClose);
    $('.range-preset[data-days="1"]').click();
    await waitFor(() => $('.zoom-size').textContent.startsWith('1 / 2'));
    $('.candle-color-button[data-color-mode="previousHigh"]').click();
    await waitFor(() => body(1).dataset.colorReferenceValue === '20');
    assert.equal($('[data-volume-bar-index="1"]').getAttribute('stroke'), volumeColors.previousHigh);
  }
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  assert.equal($('.candle-color-button[data-color-mode="previousClose"]').textContent, '昨日收盘');
  assert.match($('.candle-color-rule').textContent, /昨日最高价/);
  assert.deepEqual(ui.errors, []);
});
