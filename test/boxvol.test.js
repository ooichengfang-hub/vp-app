'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('const VPC=');
const end = html.indexOf("if(typeof module!=='undefined')", start);
const ctx = { module: { exports: {} } };
vm.runInNewContext(html.slice(start, end) + 'module.exports=VPC;', ctx);
const VPC = ctx.module.exports;

test('a price box keeps only the part of each candle that sits inside the band', () => {
  const bars = [
    { ts: 1000, o: 10, h: 12, l: 8, c: 11, v: 100, b: 1 },
    { ts: 1060, o: 10, h: 10, l: 10, c: 10, v: 40, b: 0.4 },
    { ts: 1120, o: 20, h: 22, l: 18, c: 21, v: 80, b: 0.5 },
    { ts: 2000, o: 10, h: 11, l: 9, c: 10, v: 999, b: 9 }
  ];
  const s = VPC.boxVol(bars, 1000, 1300, 9, 11);
  assert.equal(s.n, 3);
  assert.equal(s.timeQ, 220);
  assert.ok(Math.abs(s.inQ - 90) < 1e-9);
  assert.ok(Math.abs(s.inB - 0.9) < 1e-9);
  assert.ok(Math.abs(s.pct - 90 / 220) < 1e-9);
  assert.ok(s.poc >= 9 && s.poc <= 11);
  assert.equal(VPC.boxVol(bars, 3000, 4000, 9, 11).n, 0);
  assert.equal(VPC.boxVol([], 1, 2, 3, 4), null);
});

test('without a base size, BTC is the quote volume divided by the close', () => {
  const bars = [{ ts: 100, o: 10, h: 10, l: 10, c: 20, v: 200 }];
  const s = VPC.boxVol(bars, 100, 160, 9, 11);
  assert.equal(s.inQ, 200);
  assert.ok(Math.abs(s.inB - 10) < 1e-9);
  assert.equal(s.pct, 1);
  assert.ok(html.includes('框选量'));
  assert.ok(html.includes("qv:2"));
});
