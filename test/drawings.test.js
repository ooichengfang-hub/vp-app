'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../dom/js/drawings.js');

const map = {
  x: function (t) { return t; },
  y: function (p) { return p; }
};

test('fibonacci prices sit between the two anchors', () => {
  const levels = D.fibPrices({ time: 0, price: 100 }, { time: 10, price: 80 });
  assert.equal(levels[0].price, 80);
  assert.equal(levels[levels.length - 1].price, 100);
  const mid = levels.find((row) => row.level === 0.5);
  assert.equal(mid.price, 90);
  const r618 = levels.find((row) => row.level === 0.618);
  assert.ok(Math.abs(r618.price - (80 + 20 * 0.618)) < 1e-9);
});

test('magnet snaps to the nearest open high low or close', () => {
  const bar = { time: 100, open: 10, high: 14, low: 9, close: 11 };
  assert.equal(D.snapOHLC(bar, 11.2), 11);
  assert.equal(D.snapOHLC(bar, 13), 14);
  assert.equal(D.snapOHLC(bar, 9.2), 9);
  const bars = [{ time: 100, open: 1, high: 1, low: 1, close: 1 }, { time: 200, open: 2, high: 2, low: 2, close: 2 }, { time: 300, open: 3, high: 3, low: 3, close: 3 }];
  assert.equal(D.nearestBar(bars, 240).time, 200);
  assert.equal(D.nearestBar(bars, 260).time, 300);
  assert.equal(D.nearestBar([], 1), null);
});

test('drawings stay on their time and price when moved, and bad rows are dropped', () => {
  const trend = D.createDrawing('trend', '#4da3ff', { time: 10, price: 100 }, { time: 40, price: 110 }, true);
  assert.equal(trend.extend, true);
  const moved = D.translate(trend, 5, -2);
  assert.equal(moved.a.time, 15);
  assert.equal(moved.b.price, 108);
  assert.equal(trend.a.time, 10);
  const h = D.createDrawing('hline', '#ff5d67', { time: 3, price: 50 }, null, false);
  assert.equal(h.b, null);
  assert.equal(D.createDrawing('trend', '#fff', { time: 1, price: 1 }, { time: 1, price: 1 }, false), null);
  const restored = D.restore([h, { type: 'nope' }, { type: 'rect', a: { time: 1, price: 2 } }, moved]);
  assert.equal(restored.length, 2);
  assert.equal(restored[0].type, 'hline');
  assert.equal(restored[1].extend, true);
  assert.equal(D.STORAGE_KEY, 'dom-drawings-v1');
});

test('a time stays on the same candle when the scale is rebuilt from bar times', () => {
  const bars = [{ time: 1000 }, { time: 1060 }, { time: 1120 }];
  assert.equal(D.timeToLogical(bars, 1090), 1.5);
  assert.equal(D.logicalToTime(bars, 1.5), 1090);
  assert.equal(D.logicalToTime(bars, -1), 940);
  assert.equal(D.timeToLogical(bars, 940), -1);
  assert.equal(D.logicalToTime(bars, 3), 1180);
  const one = [{ time: 500 }];
  assert.equal(D.logicalToTime(one, 2), 620);
  assert.equal(D.timeToLogical(one, 620), 2);
});

test('hit testing picks handles, horizontal prices, and the inside of a rectangle', () => {
  const hline = D.createDrawing('hline', '#f5c451', { time: 20, price: 50 }, null, false);
  const onLine = D.hitTest([hline], 80, 52, map, 200, 100, 8);
  assert.equal(onLine.part, 'body');
  assert.equal(D.hitTest([hline], 80, 70, map, 200, 100, 8), null);
  const handle = D.hitTest([hline], 20, 50, map, 200, 100, 8);
  assert.equal(handle.part, 'a');
  const rect = D.createDrawing('rect', '#2ee59d', { time: 10, price: 10 }, { time: 40, price: 30 }, false);
  assert.equal(D.hitTest([rect], 25, 20, map, 200, 100, 8).part, 'body');
  assert.equal(D.hitTest([rect], 10, 10, map, 200, 100, 8).part, 'a');
  const ray = D.createDrawing('hray', '#4da3ff', { time: 30, price: 40 }, null, false);
  assert.equal(D.hitTest([ray], 90, 41, map, 200, 100, 8).part, 'body');
  assert.equal(D.hitTest([ray], 10, 40, map, 200, 100, 8), null);
  const fib = D.createDrawing('fib', '#c084fc', { time: 0, price: 100 }, { time: 50, price: 80 }, false);
  const hit = D.hitTest([fib], 20, 90, map, 200, 120, 8);
  assert.equal(hit.part, 'body');
});
