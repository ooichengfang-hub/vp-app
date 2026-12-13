'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../dom/js/alerts.js');
const D = require('../dom/js/drawings.js');

function line(over) {
  return Object.assign({
    alertEnabled: true,
    alertMode: 'once',
    alertTriggered: false,
    alertTriggeredAt: 0
  }, over);
}

test('a horizontal line crosses up, down, and still fires when price jumps over it', () => {
  const up = A.evaluate(line(), 99, 101, 1000, 100);
  assert.equal(up.fire, true);
  assert.equal(up.direction, 'up');
  assert.equal(up.alert.alertTriggered, true);
  const down = A.evaluate(line(), 105, 95, 1000, 100);
  assert.equal(down.fire, true);
  assert.equal(down.direction, 'down');
  const jump = A.evaluate(line(), 90, 130, 1000, 100);
  assert.equal(jump.fire, true);
  assert.equal(jump.direction, 'up');
  const touch = A.evaluate(line(), 100.2, 100.05, 1000, 100);
  assert.equal(touch.fire, true);
  assert.equal(touch.direction, 'touch');
  const away = A.evaluate(line(), 110, 111, 1000, 100);
  assert.equal(away.fire, false);
});

test('the first price has no previous price, so loading a line does not alert', () => {
  const first = A.evaluate(line(), null, 100, 5000, 100);
  assert.equal(first.fire, false);
  assert.equal(first.alert.alertTriggered, false);
  assert.equal(A.crossDirection(undefined, 100, 100), '');
  const sitting = A.evaluate(line(), null, 100.05, 5000, 100);
  assert.equal(sitting.fire, false);
});

test('a ray is flat and only live after its start, and a trendline interpolates', () => {
  const ray = { type: 'hray', a: { time: 1000, price: 50 } };
  assert.equal(A.priceAt(ray, 999), null);
  assert.equal(A.priceAt(ray, 1000), 50);
  assert.equal(A.priceAt(ray, 5000), 50);
  const trend = { type: 'trend', extend: false, a: { time: 0, price: 100 }, b: { time: 10, price: 110 } };
  assert.equal(A.priceAt(trend, 5), 105);
  assert.equal(A.priceAt(trend, -1), null);
  assert.equal(A.priceAt(trend, 11), null);
  const extended = { type: 'trend', extend: true, a: { time: 0, price: 100 }, b: { time: 10, price: 110 } };
  assert.equal(A.priceAt(extended, 20), 120);
  assert.equal(A.priceAt(extended, -10), 90);
  const h = { type: 'hline', a: { time: 0, price: 80 } };
  assert.equal(A.priceAt(h, -100), 80);
  const early = A.evaluate(line(), 40, 60, 1000, A.priceAt(ray, 500));
  assert.equal(early.fire, false);
  const live = A.evaluate(line(), 40, 60, 2000, A.priceAt(ray, 1000));
  assert.equal(live.fire, true);
  assert.equal(live.direction, 'up');
});

test('once stays quiet after it fires, and repeat waits out the cooldown unless price moves away', () => {
  const once = A.evaluate(line(), 9990, 10010, 0, 10000);
  assert.equal(once.fire, true);
  const again = A.evaluate(once.alert, 10010, 9990, 1000, 10000);
  assert.equal(again.fire, false);
  assert.equal(again.alert.alertTriggered, true);
  const reset = line(once.alert);
  reset.alertTriggered = false;
  reset.alertTriggeredAt = 0;
  const afterReset = A.evaluate(reset, 10010, 9990, 2000, 10000);
  assert.equal(afterReset.fire, true);
  assert.equal(afterReset.direction, 'down');

  const repeat = line({ alertMode: 'repeat' });
  const hit = A.evaluate(repeat, 9990, 10005, 0, 10000, { buffer: 0.0015 });
  assert.equal(hit.fire, true);
  const soon = A.evaluate(hit.alert, 10005, 10006, 1000, 10000, { buffer: 0.0015, cooldownMs: 15000 });
  assert.equal(soon.fire, false);
  assert.equal(soon.alert.alertTriggered, true);
  const cooled = A.evaluate(hit.alert, 10005, 10006, 15000, 10000, { buffer: 0.0015, cooldownMs: 15000 });
  assert.equal(cooled.fire, false);
  assert.equal(cooled.alert.alertTriggered, false);
  const back = A.evaluate(cooled.alert, 10006, 9990, 16000, 10000, { buffer: 0.0015 });
  assert.equal(back.fire, true);
  assert.equal(back.direction, 'down');
  const left = A.evaluate(hit.alert, 10005, 10040, 2000, 10000, { buffer: 0.0015, cooldownMs: 15000 });
  assert.equal(left.fire, false);
  assert.equal(left.alert.alertTriggered, false);
});

test('new lines remember the alert fields, and older saved lines stay off', () => {
  const fresh = D.createDrawing('hline', '#f5c451', { time: 10, price: 50 }, null, false);
  assert.equal(fresh.alertEnabled, true);
  assert.equal(fresh.alertMode, 'once');
  const quiet = D.createDrawing('trend', '#4da3ff', { time: 1, price: 10 }, { time: 5, price: 12 }, true, 24, false);
  assert.equal(quiet.alertEnabled, false);
  assert.equal(quiet.extend, true);
  const old = { id: 'old', type: 'hline', color: '#f5c451', a: { time: 1, price: 20 } };
  const restored = D.restore([old, fresh]);
  assert.equal(restored[0].alertEnabled, false);
  assert.equal(restored[1].alertEnabled, true);
  const moved = D.translate(fresh, 2, 1);
  assert.equal(moved.alertEnabled, true);
  assert.equal(moved.a.price, 51);
  const page = fs.readFileSync(path.join(__dirname, '..', 'dom', 'index.html'), 'utf8');
  assert.match(page, /alerts\.js/);
  assert.equal(A.label('hray', 'down'), '射线 下穿');
  assert.match(A.clock8(Date.UTC(2026, 11, 13, 0, 5, 9)), /12-13 08:05:09/);
});
