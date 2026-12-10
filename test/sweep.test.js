'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../sweep/js/sweep.js');

function bars(rows) {
  return rows.map(function (row, i) {
    return { time: 1_700_000_000 + i * 60, open: row[2], high: row[0], low: row[1], close: row[2] };
  });
}

test('a pivot high is confirmed len bars later, and a wick back through it is a bearish sweep', () => {
  const series = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [15, 9, 13],
    [16, 12, 16]
  ]);
  assert.equal(S.pivotHigh(series, 2, 2), true);
  assert.equal(S.pivotHigh(series, 2, 2) && series.length > 4, true);
  const wick = S.detect(series, { mode: 'wicks', len: 2, extend: true, maxBars: 300 });
  assert.equal(wick.sweeps.length, 1);
  assert.equal(wick.sweeps[0].bias, 'bear');
  assert.equal(wick.sweeps[0].kind, 'wick');
  assert.equal(wick.sweeps[0].level, 14);
  assert.equal(wick.sweeps[0].extreme, 15);
  assert.equal(wick.sweeps[0].top, 15);
  assert.equal(wick.sweeps[0].bottom, 14);
  assert.equal(wick.sweeps[0].mitigated, true);
  assert.equal(wick.sweeps[0].boxEnd, 6);
  assert.equal(wick.sweeps[0].pivotIndex, 2);
  const untouched = S.detect(series.slice(0, 5), { mode: 'wicks', len: 2 });
  assert.equal(untouched.sweeps.length, 0);
  assert.equal(untouched.levels.length, 1);
});

test('a wick sweep of a pivot low is bullish, and a flat top is not a pivot', () => {
  const series = bars([
    [12, 10, 11],
    [11, 8, 9],
    [10, 5, 7],
    [11, 7, 9],
    [12, 8, 10],
    [13, 4, 8]
  ]);
  const found = S.detect(series, { mode: 'wicks', len: 2, extend: false, maxBars: 300 });
  assert.equal(found.sweeps.length, 1);
  assert.equal(found.sweeps[0].bias, 'bull');
  assert.equal(found.sweeps[0].kind, 'wick');
  assert.equal(found.sweeps[0].bottom, 4);
  assert.equal(found.sweeps[0].top, 5);
  assert.equal(found.sweeps[0].boxEnd, 5);
  const flat = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [14, 8, 10]
  ]);
  assert.equal(S.pivotHigh(flat, 2, 2), false);
});

test('only wicks drops a level once it closes through, without drawing a retest', () => {
  const series = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [16, 13, 15],
    [16, 13, 15],
    [16, 12, 15]
  ]);
  const found = S.detect(series, { mode: 'wicks', len: 2 });
  assert.equal(found.sweeps.length, 0);
  assert.equal(found.levels.some(function (level) { return level.side === 'high'; }), false);
  assert.equal(found.pending.length, 0);
});

test('an outbreak that later wicks back and closes on the breakout side is a retest', () => {
  const up = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [16, 13, 15],
    [17, 14.5, 16],
    [16, 13, 15]
  ]);
  const bull = S.detect(up, { mode: 'retest', len: 2, extend: true, maxBars: 300 });
  assert.equal(bull.sweeps.length, 1);
  assert.equal(bull.sweeps[0].kind, 'retest');
  assert.equal(bull.sweeps[0].bias, 'bull');
  assert.equal(bull.sweeps[0].level, 14);
  assert.equal(bull.sweeps[0].extreme, 13);
  assert.equal(bull.sweeps[0].top, 14);
  assert.equal(bull.sweeps[0].bottom, 13);
  const down = bars([
    [12, 10, 11],
    [11, 8, 9],
    [10, 5, 7],
    [11, 7, 9],
    [12, 8, 10],
    [6, 3, 4],
    [6, 3, 4.5]
  ]);
  const bear = S.detect(down, { mode: 'retest', len: 2 });
  assert.equal(bear.sweeps.length, 1);
  assert.equal(bear.sweeps[0].kind, 'retest');
  assert.equal(bear.sweeps[0].bias, 'bear');
  assert.equal(bear.sweeps[0].top, 6);
  assert.equal(bear.sweeps[0].bottom, 5);
  const wickOnly = S.detect(up, { mode: 'wicks', len: 2 });
  assert.equal(wickOnly.sweeps.length, 0);
  const ignored = S.detect(bars([
    [10, 8, 9], [11, 9, 10], [14, 10, 12], [12, 9, 11], [11, 8, 10], [15, 9, 13]
  ]), { mode: 'retest', len: 2 });
  assert.equal(ignored.sweeps.length, 0);
  assert.equal(ignored.levels.some(function (level) { return level.price === 14; }), true);
});

test('a close back through a broken level cancels the retest, and both modes can see either pattern', () => {
  const failed = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [16, 13, 15],
    [14, 12, 13]
  ]);
  const gone = S.detect(failed, { mode: 'retest', len: 2 });
  assert.equal(gone.sweeps.length, 0);
  assert.equal(gone.pending.length, 0);
  const wick = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [15, 9, 13]
  ]);
  assert.equal(S.detect(wick, { mode: 'both', len: 2 }).sweeps[0].kind, 'wick');
  const retest = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [16, 13, 15],
    [16, 13, 15]
  ]);
  assert.equal(S.detect(retest, { mode: 'both', len: 2 }).sweeps[0].kind, 'retest');
});

test('sweep boxes stop at max bars and a green box is mitigated by a close under its bottom', () => {
  const rows = [
    [12, 10, 11],
    [11, 8, 9],
    [10, 5, 7],
    [11, 7, 9],
    [12, 8, 10],
    [13, 4, 8]
  ];
  for (let i = 0; i < 10; i++) rows.push([12, 6, 9]);
  const capped = S.detect(bars(rows), { mode: 'wicks', len: 2, extend: true, maxBars: 10 });
  assert.equal(capped.sweeps.length, 1);
  assert.equal(capped.sweeps[0].mitigated, false);
  assert.equal(capped.sweeps[0].boxEnd, 5 + 10);
  rows.push([12, 3, 3.5]);
  const hit = S.detect(bars(rows), { mode: 'wicks', len: 2, extend: true, maxBars: 300 });
  assert.equal(hit.sweeps[0].mitigated, true);
  assert.equal(hit.sweeps[0].boxEnd, rows.length - 1);
  const open = S.detect(bars(rows), { mode: 'wicks', len: 2, extend: true, maxBars: 300, openLast: true });
  assert.equal(open.sweeps[0].provisional, false);
  const live = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 10, 12],
    [12, 9, 11],
    [11, 8, 10],
    [15, 9, 13]
  ]);
  assert.equal(S.detect(live, { mode: 'wicks', len: 2, openLast: true }).sweeps[0].provisional, true);
});

test('nearest unswept levels sit just above and below the price, and the page is linked', () => {
  const series = bars([
    [10, 8, 9],
    [11, 9, 10],
    [14, 7, 12],
    [12, 9, 11],
    [11, 8, 10]
  ]);
  const found = S.detect(series, { len: 2, mode: 'wicks' });
  const near = S.nearest(found.levels, 11);
  assert.equal(near.high.price, 14);
  assert.equal(near.low.price, 7);
  assert.equal(S.settings({ len: 0, maxBars: 5000, mode: 'nope' }).len, 5);
  assert.equal(S.settings({ len: 99, maxBars: 3 }).maxBars, 300);
  assert.equal(S.settings({ len: 99, maxBars: 3 }).len, 30);
  assert.match(S.wsUrl('15m'), /fstream\.binance\.com\/market\/ws\/btcusdt@kline_15m$/);
  assert.match(S.perpUrl('1d', 500), /fapi\.binance\.com\/fapi\/v1\/klines/);
  assert.match(S.visionUrl('30m', 500), /data-api\.binance\.vision\/api\/v3\/klines/);
  assert.equal(S.perpUrl('1h', 10).includes('api_key'), false);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '..', 'sweep', 'index.html'), 'utf8');
  assert.match(html, /href="sweep\/index\.html"/);
  assert.match(page, /扫流动性/);
  assert.match(page, /仅插针/);
});
