const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year, dates, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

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
    for (const [mode, basis, value, change] of [['openVsPreviousOpen', '开盘', 10, '30.00'], ['openVsPreviousClose', '收盘', 12, '8.33']]) {
      $(`.candle-color-button[data-color-mode="${mode}"]`).click();
      await waitFor(() => body(1).dataset.colorReferenceKind === mode);
      assert.equal(body(0).getAttribute('fill'), '#91a1b8');
      assert.equal(body(1).dataset.colorReferenceValue, String(value));
      assert.equal(body(1).dataset.colorComparisonValue, '13');
      const openColor = body(1).getAttribute('fill');
      assert.ok(parseInt(openColor.slice(1, 3), 16) > parseInt(openColor.slice(3, 5), 16));
      assert.equal($('[data-candle-wick-index="1"]').getAttribute('stroke'), openColor);
      assert.equal($('[data-volume-bar-index="1"]').getAttribute('stroke'), openColor);
      assert.match($('.candle-color-rule').textContent, new RegExp(`${current}开盘价比较${previous}${basis}价`));
      assert.match($('.chart-legend').textContent, new RegExp(`开盘高于${previous}${basis}`));
      $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
      assert.match($('.tooltip').textContent, new RegExp(`${previous}${basis} ${value.toFixed(2)} · ${current}开盘 13.00 · 开盘较基准 \\+${change}%`));
      if (mode === 'openVsPreviousOpen') assert.equal($('[data-previous-price-reference-value="10"]').querySelector('title').textContent, previous + '开盘 10.00');
      else assert.equal($('[data-previous-price-reference-value]'), null);
      $('.range-preset[data-days="1"]').click();
      await waitFor(() => $('.zoom-size').textContent.startsWith('1 / 2'));
      assert.equal(body(1).getAttribute('fill'), openColor);
      $('.range-preset[data-days="2"]').click();
    }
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

for (const [mode, basis] of [['openVsPreviousOpen', '开盘'], ['openVsPreviousClose', '收盘']]) {
  test(`${mode} shares daily colors across prices and turnover and survives hidden openings, schemes and preferences`, async t => {
    const openingPrices = [11, 9, 10, 11, 11], closingPrices = [9, 12, 12, 9, 9];
    const fixture = req => {
      if (req.route !== '/api/stocks/000001') return;
      const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
      const slots = period === 'day' ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, i) => {
        const end = start + (i + 1) * Number(period);
        return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
      }));
      const bars = dates.slice(0, 5).flatMap((date, day) => slots.filter((time, i) => period === 'day' || day !== 3 || i !== 0).map(time => {
        // Later candles can lie wholly on the baseline or close in the opposite direction.
        const flat = period !== 'day' && day === 0 && time === slots.at(-1);
        const open = time === slots[0] ? openingPrices[day] : 12;
        return [date, time, flat ? 10 : open, flat ? 10 : 14, flat ? 10 : 8, flat ? 10 : closingPrices[day], 100, 1000];
      }));
      const previousCloses = Object.fromEntries(dates.slice(0, 5).map((date, i) => [date, {
        date: dates[i - 1] || `${Number(year) - 1}-12-31`, close: mode === 'openVsPreviousClose' && i === 4 ? null : 10,
        high: 14, low: 8, open: i === 4 ? null : mode === 'openVsPreviousClose' ? 20 : 10
      }]));
      return jsonResponse({ ...stocks[0], bars, previousCloses, meta: { period } });
    };
    const ui = setup(t, fixture, null), { $, window } = ui;
    await waitFor(() => $('[data-candle-body-index="0"]'));
    $('.candle-color-select').value = mode;
    $('.candle-color-select').dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === mode);
    assert.equal($(`.candle-color-button[data-color-mode="${mode}"]`).getAttribute('aria-pressed'), 'true');
    assert.match($('.candle-color-rule').textContent, new RegExp('今日开盘价比较昨日' + basis + '价'));
    for (const period of ['30', '5', '15', '60', '120', 'day']) {
      $(`.chart-period-button[data-period="${period}"]`).click();
      await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
      const dailyColors = new Map();
      for (const hit of window.document.querySelectorAll('[data-bar-index]')) {
        const index = hit.dataset.barIndex, day = dates.indexOf(hit.dataset.date);
        const body = $(`[data-candle-body-index="${index}"]`), color = body.getAttribute('fill');
        assert.equal(body.dataset.colorReferenceKind, mode);
        assert.equal(body.dataset.colorReferenceValue, day === 4 ? '' : '10');
        assert.equal(body.dataset.colorComparisonValue, day === 3 && period !== 'day' ? '' : String(openingPrices[day]));
        if (dailyColors.has(day)) assert.equal(color, dailyColors.get(day));
        dailyColors.set(day, color);
        assert.equal($(`[data-candle-wick-index="${index}"]`).getAttribute('stroke'), color);
        const volume = $(`[data-volume-bar-index="${index}"]`);
        assert.equal(volume.getAttribute('fill') === 'none' ? volume.getAttribute('stroke') : volume.getAttribute('fill'), color);
        if (day === 2 || day === 4 || day === 3 && period !== 'day') assert.equal(color, '#91a1b8');
        else {
          const red = parseInt(color.slice(1, 3), 16), green = parseInt(color.slice(3, 5), 16);
          assert.ok(day === 1 ? green > red : red > green);
        }
      }
      const firstHit = $(`[data-date="${dates[0]}"]`);
      firstHit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
      assert.match($('.tooltip').textContent, new RegExp('昨日' + basis + ' 10\\.00 · 今日开盘 11\\.00 · 开盘较基准 \\+10\\.00%'));
      assert.match($('.chart-legend').textContent, mode === 'openVsPreviousClose' ? /开盘高于昨收/ : /开盘高于昨日开盘/);
      if (period !== 'day') {
        $('.slot-toggle').click();
        assert.equal($('[data-candle-body-index="1"]').getAttribute('fill'), dailyColors.get(0));
        $('.slot-toggle').click();
        const missingHit = $(`[data-date="${dates[3]}"]`);
        missingHit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
        assert.match($('.tooltip').textContent, /今日开盘缺失 · 缺失（灰色）/);
      }
      $('[data-chart-sub="amount"]').click();
      await waitFor(() => $('[data-amount-bar-index]'));
      for (const amount of window.document.querySelectorAll('[data-amount-bar-index]')) {
        const color = $(`[data-candle-body-index="${amount.dataset.amountBarIndex}"]`).getAttribute('fill');
        assert.equal(amount.getAttribute('fill') === 'none' ? amount.getAttribute('stroke') : amount.getAttribute('fill'), color);
      }
      $('[data-chart-sub="volume"]').click();
    }
    $('.scheme-name').value = '开盘比较'; $('.scheme-save').click();
    $('.candle-color-button[data-color-mode="previousOpen"]').click();
    $('.scheme-restore').click();
    await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.candle-color-select').value === mode);
    const restored = setup(t, fixture, null, savedPreferences(ui));
    await waitFor(() => restored.$('[data-candle-body-index="0"]')?.dataset.colorReferenceKind === mode);
    assert.equal(restored.$('.candle-color-select').value, mode);
    assert.deepEqual([...ui.errors, ...restored.errors], []);
  });
}
