const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const styles = ['triangle', 'line', 'circle', 'diamond', 'square', 'arrow', 'bar'];
const options = { x: 30, y: 60, top: 20, bottom: 120, size: 4, color: '#123456' };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('common-index line roots identify their source and keep the trigger color across direction and 科创 fallback', () => {
  const marks = { 'sh:000001': '上', 'sz:399001': '深', 'sz:399006': '创', 'sh:000680': '科', 'sh:000688': '科', 'bj:899050': '北' };
  for (const [boardId, mark] of Object.entries(marks)) for (const change of [-7, 0, 7]) {
    const shape = indicators.referenceEventShape('line', { ...options, boardId, change, sourceType: 'index' });
    assert.equal(shape.rootMark.text, mark);
    assert.equal(shape.labelMark.text, mark);
    assert.equal(shape.rootMark.attrs['data-reference-root-board'], boardId);
    assert.equal(shape.rootMark.attrs.fill, shape.attrs.stroke);
    assert.equal(shape.rootMark.attrs.x, shape.attrs.x1);
    assert.ok(shape.rootMark.attrs.y < shape.attrs.y2 && shape.rootMark.attrs.y > shape.attrs.y2 - 16);
    for (const style of styles.filter(style => style !== 'line')) {
      assert.equal(indicators.referenceEventShape(style, { ...options, boardId, change: 7, sourceType: 'index' }).rootMark, undefined);
    }
  }
  const other = indicators.referenceEventShape('line', { ...options, boardId: 'sh:000300', change: 7, sourceType: 'index' });
  assert.equal(other.rootMark.text, '沪000300');
  assert.equal(other.rootMark.attrs['data-reference-root-type'], 'index');
  for (const change of [-7, 7]) {
    const industry = indicators.referenceEventShape('line', { ...options, panelBottom: 80, boardId: 'sh:881001', change, sourceType: 'industry' });
    assert.equal(industry.rootMark.text, '行');
    assert.equal(industry.rootMark.attrs['data-reference-root-type'], 'industry');
    assert.equal(industry.rootMark.attrs.fill, industry.attrs.stroke);
    assert.equal(industry.rootMark.attrs.x, other.rootMark.attrs.x);
    assert.equal(industry.rootMark.attrs.y, other.rootMark.attrs.y - 14);
    assert.ok(industry.attrs.y2 <= 80, 'bottom labels do not extend industry lines into subpanes');
  }
  assert.equal(indicators.referenceEventShape('line', { ...options, sourceType: 'index' }).rootMark, undefined);
});

test('other index roots show their name and retain market-qualified codes when the name is missing', () => {
  for (const [boardId, indexName, mark] of [
    ['sh:000300', '沪深300', '沪深300'],
    ['sz:399005', '深证100', '深证100'],
    ['bj:899051', '北证样本指数', '北证样本指数'],
    ['sh:880501', '较长的概念指数名称', '较长的概念指…'],
    ['sh:000300', undefined, '沪000300'],
    ['sz:399005', undefined, '深399005'],
    ['bj:899051', undefined, '北899051']
  ]) {
    const shape = indicators.referenceEventShape('line', { ...options, boardId, indexName, sourceType: 'index' });
    assert.equal(shape.rootMark.text, mark);
    assert.match(shape.rootMark.attrs['aria-label'], new RegExp(indexName || boardId));
    assert.equal(shape.rootMark.attrs['data-reference-root-board'], boardId);
    assert.equal(shape.rootMark.attrs.fill, shape.attrs.stroke);
  }
});

test('index abbreviations follow the marker edge and stay within chart edges', () => {
  for (const style of styles.filter(style => style !== 'bar')) for (const x of [20, 100, 195]) {
    const shape = indicators.referenceEventShape(style, { ...options, x, y: 30, panelBottom: 80, change: 7,
      boardId: 'sh:000680', indexName: '科创综指', labelLeft: 20, labelRight: 200, sourceType: 'index' });
    assert.equal(shape.labelMark.text, '科');
    assert.match(shape.labelMark.attrs['aria-label'], /科创综指/);
    assert.match(shape.labelMark.attrs.title, /科创综指/);
    assert.equal(shape.labelMark.side, 'top');
    assert.ok(shape.labelMark.attrs.y >= options.top + 12 && shape.labelMark.attrs.y < 80);
    assert.equal(shape.labelMark.attrs.fill, shape.attrs.stroke);
    const labelX = shape.labelMark.attrs.x;
    assert.equal(shape.labelMark.attrs['text-anchor'], 'middle');
    assert.ok(labelX >= 20 + 6 && labelX <= 200 - 6);
  }
  const above = indicators.referenceEventShape('triangle', { ...options, y: 30, panelBottom: 80, change: 7,
    boardId: 'sh:000680', sourceType: 'index' }).labelMark;
  const below = indicators.referenceEventShape('triangle', { ...options, y: 70, panelBottom: 80, change: 7,
    boardId: 'sh:000680', sourceType: 'index' }).labelMark;
  assert.equal(above.attrs.y, 30 + 4 + 4 + 12);
  assert.equal(below.side, 'bottom'); assert.equal(below.attrs.y, 70 - 4 - 4);
  for (const [change, side] of [[7, 'bottom'], [-7, 'top']]) {
    const label = indicators.referenceEventShape('bar', { ...options, panelBottom: 80, change,
      boardId: 'sh:000680', sourceType: 'index' }).labelMark;
    assert.equal(label.side, side);
    assert.ok(label.attrs.y >= options.top + 12 && label.attrs.y < 80);
  }
  const industry = indicators.referenceEventShape('line', { ...options, change: 7, boardId: 'sh:881001', sourceType: 'industry' });
  assert.equal(industry.labelMark, undefined);
  assert.equal(indicators.referenceEventShape('triangle', { ...options, boardId: undefined, sourceType: 'index' }).labelMark, undefined);
  for (const change of [0, undefined, null, NaN]) {
    assert.equal(indicators.referenceEventShape('bar', { ...options, panelBottom: 80, change,
      boardId: 'sh:000680', sourceType: 'index' }), null);
  }
});

test('index abbreviation collision rows move down from top markers and up from bottom markers', () => {
  const label = y => indicators.referenceEventShape('triangle', { ...options, x: 30, y, panelBottom: 80, change: 7,
    boardId: 'sh:000680', sourceType: 'index' }).labelMark;
  const [topA, topB, bottomA, bottomB] = indicators.layoutReferenceLabels([label(30), { ...label(30), attrs: { ...label(30).attrs, x: 32 } },
    label(70), { ...label(70), attrs: { ...label(70).attrs, x: 32 } }]);
  assert.deepEqual([topA.attrs.y, topB.attrs.y], [50, 66]);
  assert.deepEqual([bottomA.attrs.y, bottomB.attrs.y], [62, 46]);
  for (const item of [topA, topB, bottomA, bottomB]) assert.ok(item.attrs.y >= 32 && item.attrs.y < 80);
});

test('marker styles share one catalog and accept independent persisted styles without accepting invalid values', () => {
  assert.deepEqual(Object.keys(indicators.markerStyleNames), styles);
  const html = indicators.markerStyleOptions();
  assert.equal((html.match(/<option /g) || []).length, 7);
  for (const style of styles) assert.ok(html.includes(`value="${style}">${indicators.markerStyleNames[style]}`));
  assert.ok(indicators.markerStyleOptions(true).includes('<option value="mixed" disabled>按分类设置</option>'));
  for (const style of styles) {
    const markerStyles = Object.fromEntries(Object.keys(indicators.markerKinds).map(kind => [kind, style]));
    const settings = indicators.normalizeSettings({ ...indicators.defaults(), markerStyle: style, markerStyles });
    assert.deepEqual(settings.markerStyles, markerStyles);
    assert.equal(indicators.sharedMarkerStyle(settings), style);
    assert.deepEqual(indicators.normalizeSettings(settings), settings);
  }
  for (const style of ['mixed', 'unknown', ['circle'], { style: 'bar' }, 1, false]) {
    assert.throws(() => indicators.normalizeSettings({ ...indicators.defaults(), markerStyle: style }), /事件标记样式/);
    assert.throws(() => indicators.normalizeSettings({ ...indicators.defaults(), markerStyles: { statisticsRecords: style } }), /分类事件标记样式/);
  }
});

test('added shapes retain hollow and filled colors and arrows reverse direction', () => {
  const tags = { circle: 'circle', diamond: 'path', square: 'rect', arrow: 'path', bar: 'rect' };
  for (const [style, tag] of Object.entries(tags)) {
    const filled = indicators.eventShape(style, options), hollow = indicators.eventShape(style, { ...options, hollow: true });
    assert.equal(filled.tag, tag);
    assert.equal(filled.attrs.fill, options.color);
    assert.equal(hollow.attrs.fill, 'none');
    assert.equal(hollow.attrs.stroke, options.color);
  }
  assert.deepEqual(indicators.eventShape('circle', options).attrs, { cx: 30, cy: 60, r: 4, fill: '#123456', stroke: '#123456', 'stroke-width': 1 });
  assert.equal(indicators.eventShape('square', options).attrs.width, 8);
  assert.equal(indicators.eventShape('square', options).attrs.height, 8);
  assert.equal(indicators.eventShape('diamond', options).attrs.d, 'M30,56L34,60L30,64L26,60Z');
  assert.ok(indicators.eventShape('arrow', { ...options, up: true }).attrs.d.startsWith('M30,56'));
  assert.ok(indicators.eventShape('arrow', { ...options, up: false }).attrs.d.startsWith('M30,64'));
  assert.throws(() => indicators.eventShape('unknown', options), /样式无效/);
});

test('small marker shapes shrink to candle slots and remain within their pane', () => {
  for (const style of ['triangle', 'circle', 'diamond', 'square', 'arrow', 'bar']) {
    for (const y of [-100, 1000]) {
      const shape = indicators.eventShape(style, { ...options, y, slotWidth: 2 });
      if (shape.tag === 'path') {
        const coordinates = shape.attrs.d.match(/-?\d+(?:\.\d+)?/g).map(Number);
        for (let i = 0; i < coordinates.length; i += 2) {
          assert.ok(coordinates[i] >= 29.2 && coordinates[i] <= 30.8, style);
          assert.ok(coordinates[i + 1] >= 20 && coordinates[i + 1] <= 120, style);
        }
      } else if (shape.tag === 'circle') {
        near(shape.attrs.r, .8);
        assert.ok(shape.attrs.cy - shape.attrs.r >= 20 && shape.attrs.cy + shape.attrs.r <= 120);
      } else {
        assert.ok(shape.attrs.width <= 1.6);
        assert.ok(shape.attrs.y >= 20 && shape.attrs.y + shape.attrs.height <= 120);
      }
    }
  }
});

test('bars encode signed percentages logarithmically up to half the pane, with fixed event bars when no value is provided', () => {
  for (const value of [1, -1, 5, -5, 10, -10, 25, -25, .000001]) {
    const shape = indicators.eventShape('bar', { ...options, value, slotWidth: 8 });
    const height = 50 * Math.log1p(Math.min(Math.abs(value), 10)) / Math.log1p(10);
    near(shape.attrs.height, height);
    near(shape.attrs.y, value > 0 ? 120 - height : 20);
    assert.ok(shape.attrs.width <= 4 && shape.attrs.width <= 8 * .35);
  }
  const fixed = indicators.eventShape('bar', options);
  assert.equal(fixed.attrs.y, 56); assert.equal(fixed.attrs.height, 8);
  for (const value of [null, NaN, Infinity, 0]) assert.equal(indicators.eventShape('bar', { ...options, value }), null);
});

test('reference bars use the price pane and share scaling across charts while preserving category appearance', () => {
  for (const sourceType of ['index', 'industry']) for (const change of [1, -5, 10, -20]) {
    const shape = indicators.referenceEventShape('bar', { ...options, bottom: 500, panelBottom: 120, sourceType, change });
    const expected = indicators.signedMarkerSpan(change, { top: 20, bottom: 120 });
    near(shape.attrs.height, expected.bottom - expected.top); near(shape.attrs.y, expected.top);
    assert.equal(shape.attrs.fill, sourceType === 'industry' ? options.color : 'none');
    if (sourceType === 'industry') assert.equal(shape.attrs['fill-opacity'], .5);
    const comparison = indicators.referenceEventShape('bar', { ...options, top: 12, bottom: 212, sourceType, change });
    near(comparison.attrs.height, shape.attrs.height * 2);
  }
  for (const sourceType of ['index', 'industry']) for (const change of [undefined, null, NaN, Infinity, 0]) {
    assert.equal(indicators.referenceEventShape('bar', { ...options, sourceType, change }), null);
  }
  for (const change of [1, -1]) {
    const shape = indicators.referenceEventShape('arrow', { ...options, sourceType: 'index', change });
    assert.equal(shape.attrs.fill, 'none');
    assert.ok(shape.attrs.d.startsWith(`M30,${change > 0 ? 56 : 64}`));
  }
});
