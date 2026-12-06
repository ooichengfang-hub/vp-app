'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../dom/js/heatmap.js');

test('aggTrades url, pages, and the buyer-is-maker flag', () => {
  assert.match(H.aggTradesUrl(1000, 2000), /startTime=1000/);
  assert.match(H.aggTradesUrl(1000, 2000), /endTime=2000/);
  assert.match(H.aggTradesUrl(1000, 2000), /fapi\/v1\/aggTrades/);
  assert.match(H.aggTradesUrl(null, null, 50), /fromId=50/);
  assert.equal(H.aggTradesUrl(null, null, 50).includes('startTime'), false);
  const parsed = H.parseAggTrades([
    { a: 10, p: '100.1', q: '1.5', T: 1000, m: false },
    { a: 11, p: '100.0', q: '0.2', T: 1100, m: true },
    { a: 12, p: '0', q: '1', T: 1200, m: false }
  ]);
  assert.equal(parsed.error, '');
  assert.equal(parsed.trades.length, 2);
  assert.equal(parsed.trades[0].side, 'buy');
  assert.equal(parsed.trades[1].side, 'sell');
  assert.equal(parsed.trades[0].id, '10');
  assert.equal(H.parseAggTrades('{"code":-1,"msg":"restricted"}').error, 'restricted');
  assert.equal(H.parseAggTrades('nope').error.includes('JSON'), true);
  assert.equal(H.nextFromId(parsed.trades, 2000), '12');
  assert.equal(H.nextFromId(parsed.trades, 1100), null);
  assert.equal(H.nextFromId([], 2000), null);
  assert.equal(H.MAX_PAGES <= 30, true);
  assert.equal(H.WINDOW_MS, 2 * 60 * 60 * 1000);
});

test('prints accumulate on a 15s price grid and a repeated id is ignored', () => {
  const heat = H.createHeat();
  assert.equal(H.addPrint(heat, { id: '7', tick: 1001, time: 1_700_000_010_000, qty: 1.5, side: 'buy' }, 1_700_000_010_000), true);
  assert.equal(H.addPrint(heat, { id: '7', tick: 1001, time: 1_700_000_012_000, qty: 9, side: 'sell' }, 1_700_000_012_000), false);
  assert.equal(H.addPrint(heat, { id: '8', tick: 1001, time: 1_700_000_020_000, qty: 0.25, side: 'sell' }, 1_700_000_020_000), true);
  const slot = H.slotOf(1_700_000_010_000);
  assert.equal(slot % 15, 0);
  const cell = heat.slots.get(slot).get(1001);
  assert.equal(cell.buy, 1.5);
  assert.equal(cell.sell, 0.25);
  assert.equal(H.addPrint(heat, { tick: 0, time: 1_700_000_010_000, qty: 1, side: 'buy' }, 0), false);
});

test('old slots drop, and display buckets follow the candle and the ladder group', () => {
  const heat = H.createHeat();
  const now = 1_700_000_000_000;
  H.addPrint(heat, { tick: 1000, time: now - 3 * 60 * 60 * 1000, qty: 4, side: 'buy' }, now);
  H.addPrint(heat, { tick: 1004, time: now - 1000, qty: 1, side: 'buy' }, now);
  H.addPrint(heat, { tick: 1055, time: now - 1000, qty: 2, side: 'sell' }, now);
  H.addPrint(heat, { tick: 1004, time: now - 5 * 1000, qty: 0.5, side: 'sell' }, now);
  H.prune(heat, now);
  assert.equal(heat.slots.has(H.slotOf(now - 3 * 60 * 60 * 1000)), false);
  const from = H.slotOf(now - 120 * 1000);
  const to = H.slotOf(now) + 15;
  const rows = H.project(heat, from, to, 60, 10);
  assert.equal(rows.length, 2);
  const low = rows.find(function (r) { return r.tick === 1000; });
  const high = rows.find(function (r) { return r.tick === 1060; });
  assert.ok(low);
  assert.equal(low.buy, 1);
  assert.equal(low.sell, 0.5);
  assert.equal(low.t % 60, 0);
  assert.equal(high.sell, 2);
  assert.equal(H.displayStepSec('1m', 8), 60);
  assert.equal(H.displayStepSec('1m', 40), 30);
  assert.equal(H.displayStepSec('1m', 80), 15);
  assert.equal(H.displayStepSec('5m', 70), 75);
  assert.equal(H.intervalSec('15m'), 900);
});

test('the color scale uses a high percentile so one outlier does not wash the rest out', () => {
  const cells = [
    { buy: 1, sell: 0 },
    { buy: 2, sell: 0 },
    { buy: 3, sell: 0 },
    { buy: 4, sell: 0 },
    { buy: 100, sell: 0 }
  ];
  const cap = H.intensityCap(cells);
  assert.equal(cap, 4);
  assert.equal(H.heatAlpha(100, cap), 1);
  const quiet = H.heatAlpha(1, cap);
  assert.ok(quiet < 0.6);
  assert.ok(quiet > 0);
  const buy = H.cellInk({ buy: 3, sell: 0.2 }, 'delta', cap);
  assert.equal(buy.side, 'buy');
  const sell = H.cellInk({ buy: 0.1, sell: 3 }, 'delta', cap);
  assert.equal(sell.side, 'sell');
  const mix = H.cellInk({ buy: 2, sell: 2 }, 'delta', cap);
  assert.equal(mix.side, 'mix');
  assert.equal(H.cellInk({ buy: 2, sell: 1 }, 'total', cap).side, 'total');
  assert.equal(H.heatAlpha(0, cap), 0);
  const rects = [{ x: 10, y: 20, w: 8, h: 6, buy: 1, sell: 2 }];
  assert.equal(H.hitCell(rects, 12, 22), rects[0]);
  assert.equal(H.hitCell(rects, 0, 0), null);
  assert.match(H.formatBucket(1_700_000_000, 60), /^\d{2}:\d{2}$/);
  assert.match(H.formatBucket(1_700_000_000, 15), /^\d{2}:\d{2}:\d{2}$/);
});
