'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../dom/js/drawings.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('const VPC=');
const end = html.indexOf("if(typeof module!=='undefined')", start);
const ctx = { module: { exports: {} } };
vm.runInNewContext(html.slice(start, end) + 'module.exports=VPC;', ctx);
const VPC = ctx.module.exports;

const map = {
  x: function (t) { return t; },
  y: function (p) { return p; }
};

test('fixed-range profile matches the main page VPC.profile and marks a 70% value area', () => {
  const candles = [
    { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 10 },
    { time: 160, open: 11, high: 18, low: 11, close: 17, volume: 50 },
    { time: 220, open: 17, high: 19, low: 14, close: 15, volume: 8 },
    { time: 280, open: 15, high: 16, low: 13, close: 14, volume: 4 }
  ];
  const ours = D.fixedProfile(candles, 100, 220, 12);
  const vpcBars = candles.filter((b) => b.time >= 100 && b.time <= 220).map((b) => ({ l: b.low, h: b.high, o: b.open, c: b.close, v: b.volume }));
  const main = VPC.profile(vpcBars, 12, 70);
  assert.ok(ours && main);
  assert.equal(ours.n, 3);
  assert.equal(ours.poc, main.poc);
  assert.equal(ours.a, main.a);
  assert.equal(ours.z, main.z);
  assert.equal(ours.pocP, main.pocP);
  assert.equal(ours.vah, main.vah);
  assert.equal(ours.val, main.val);
  assert.ok(ours.va + 1e-9 >= 0.7);
  assert.ok(ours.poc >= ours.a && ours.poc <= ours.z);
  assert.ok(ours.pocP >= ours.val - 1e-6 && ours.pocP <= ours.vah + 1e-6);
  for (let i = 0; i < ours.rows; i++) assert.ok(Math.abs(ours.vol[i] - main.vol[i]) < 1e-9);
  assert.equal(D.fixedProfile(candles, 1000, 2000, 24), null);
  assert.equal(D.clampRows(4), 8);
  assert.equal(D.clampRows(200), 80);
  assert.equal(D.clampRows(null), 24);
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
  const oldFib = { id: 'old', type: 'fib', color: '#f5c451', a: { time: 1, price: 2 }, b: { time: 3, price: 4 } };
  const oldRect = { id: 'box', type: 'rect', color: '#f5c451', a: { time: 1, price: 2 }, b: { time: 3, price: 4 } };
  const restored = D.restore([h, { type: 'nope' }, oldRect, oldFib, moved]);
  assert.equal(restored.length, 3);
  assert.equal(restored[0].type, 'hline');
  assert.equal(restored[1].type, 'rect');
  assert.equal(restored[1].b.price, 4);
  assert.equal(restored[2].extend, true);
  assert.equal(D.restore([oldFib]).length, 0);
  assert.equal(D.restore([oldRect])[0].type, 'rect');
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
  const ray = D.createDrawing('hray', '#4da3ff', { time: 30, price: 40 }, null, false);
  assert.equal(D.hitTest([ray], 90, 41, map, 200, 100, 8).part, 'body');
  assert.equal(D.hitTest([ray], 10, 40, map, 200, 100, 8), null);
  const vp = D.createDrawing('vp', '#f5c451', { time: 100, price: 10 }, { time: 220, price: 12 }, false, 12);
  const candles = [
    { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 10 },
    { time: 160, open: 11, high: 18, low: 11, close: 17, volume: 50 },
    { time: 220, open: 17, high: 19, low: 14, close: 15, volume: 8 }
  ];
  const prof = D.fixedProfile(candles, vp.a.time, vp.b.time, vp.rows);
  const inside = D.hitTest([vp], 150, (prof.lo + prof.hi) / 2, map, 400, 40, 8, { [vp.id]: prof });
  assert.equal(inside.part, 'body');
  const rect = D.createDrawing('rect', '#2ee59d', { time: 10, price: 10 }, { time: 40, price: 30 }, false);
  assert.equal(D.hitTest([rect], 25, 20, map, 200, 100, 8).part, 'body');
  assert.equal(D.hitTest([rect], 10, 10, map, 200, 100, 8).part, 'a');
  assert.equal(D.hitTest([rect], 40, 30, map, 200, 100, 8).part, 'b');
  assert.equal(D.hitTest([rect], 10, 30, map, 200, 100, 8).part, 'c');
  assert.equal(D.hitTest([rect], 40, 10, map, 200, 100, 8).part, 'd');
  assert.equal(D.hitTest([rect], 80, 20, map, 200, 100, 8), null);
  const geom = D.screenGeom(rect, map, 200, 100);
  assert.equal(geom.fills[0].x, 10);
  assert.equal(geom.fills[0].y, 10);
  assert.equal(geom.fills[0].w, 30);
  assert.equal(geom.fills[0].h, 20);
  assert.equal(geom.lines.length, 4);
  const zoomed = D.screenGeom(rect, { x: map.x, y: function (p) { return p * 2; } }, 200, 200);
  assert.equal(zoomed.fills[0].y, 20);
  assert.equal(zoomed.fills[0].h, 40);
  const corner = D.setCorner(rect, 'c', { time: 12, price: 36 });
  assert.equal(corner.a.time, 12);
  assert.equal(corner.a.price, 10);
  assert.equal(corner.b.time, 40);
  assert.equal(corner.b.price, 36);
  assert.equal(rect.a.time, 10);
  const dragged = D.translate(rect, 5, -1);
  assert.equal(dragged.a.time, 15);
  assert.equal(dragged.b.price, 29);
  assert.equal(D.TOOLS.indexOf('fib'), -1);
  assert.ok(D.TOOLS.indexOf('rect') > D.TOOLS.indexOf('trend'));
  assert.ok(D.TOOLS.indexOf('vp') >= 0);
});
