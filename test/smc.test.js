'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('const VPC=');
const end = html.indexOf("if(typeof module!=='undefined')", start);
assert.ok(start > 0 && end > start, 'VPC block is in index.html');
const ctx = { module: { exports: {} } };
vm.runInNewContext(html.slice(start, end) + 'module.exports=VPC;', ctx);
const VPC = ctx.module.exports;

// 一根根写出高低收。成交量故意不均匀，好让 POC 落在能断言的地方。
function bars(rows) {
  return rows.map((b, i) => ({ ts: 1_700_000_000 + i * 300, o: b.o == null ? b.c : b.o, h: b.h, l: b.l, c: b.c, v: b.v == null ? 1000 : b.v }));
}
// 高点严格抬高，收盘停在高点下方，避免顺手突破。
function climb(from, to, n, v) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const h = from + (to - from) * (i / Math.max(1, n - 1));
    out.push({ h, l: h - 4, c: h - 1.2, v: v + i * 100 });
  }
  return out;
}
// 低点严格降低，高点留在天花板之下，这样不会把前高顶掉，也不会收盘突破。
function drop(ceil, to, n, v) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / Math.max(1, n - 1);
    const l = (ceil - 3) + (to - (ceil - 3)) * t;
    out.push({ h: ceil - 0.8 - t, l, c: l + 1.1, v: v + i * 80 });
  }
  return out;
}

function series() {
  // 低 → 高 H1 → 回调低 L2 → 停在 H1 下方确认摆动 → 收盘突破 H1（多头 BOS）
  // → 再创新高 H2 → 跌破 L2（空头 CHoCH）
  const rows = [
    ...drop(130, 100, 6, 500),
    ...climb(104, 120, 7, 900),
    ...drop(120, 108, 5, 700),
    // 两根确认回调低点，收盘仍低于 120
    { h: 116, l: 110, c: 114, v: 1000 },
    { h: 117, l: 111, c: 115, v: 1100 },
    // 影线刺破 120，收盘没有过去
    { h: 123, l: 112, c: 118, v: 1200 },
    // 收盘突破
    { h: 126, l: 116, c: 124, v: 4000 },
    ...climb(122, 132, 6, 1500),
    ...drop(132, 112, 4, 600),
    { h: 116, l: 106, c: 107, v: 2200 }
  ];
  return bars(rows);
}

test('bullish BOS profiles the impulse from the latest confirmed swing low', () => {
  const bs = series();
  const N = 2;
  const R = VPC.smc(bs, { N, fvgMin: 50 });
  const bos = R.breaks.find(b => b.dir === 1 && b.type === 'BOS');
  assert.ok(bos, 'expected a bullish BOS');
  const sw = VPC.swings(bs, N, N, bos.k + 1);
  const lows = sw.filter(s => s.t === 'L' && s.i < bos.k && s.i + N <= bos.k);
  assert.ok(lows.length, 'expected a confirmed swing low before the break');
  assert.equal(bos.leg, lows[lows.length - 1].i);
  assert.notEqual(bos.leg, bos.i);
  assert.ok(bos.leg < bos.k);
  assert.ok(bs[bos.k].c > bos.p);
  assert.ok(bs[bos.k - 1].h > bos.p && bs[bos.k - 1].c <= bos.p, 'a wick through the swing is not a break');
  const leg = bs.slice(bos.leg, bos.k + 1);
  const p = VPC.profile(leg, 24, 70);
  assert.ok(p);
  assert.ok(p.va + 1e-9 >= 0.7);
  assert.ok(p.pocP >= p.val - 1e-6 && p.pocP <= p.vah + 1e-6);
  assert.ok(p.pocP > Math.min(...leg.map(b => b.l)) && p.pocP < Math.max(...leg.map(b => b.h)));
  // 突破那根成交量最大，POC 应落在它的价格区间里
  assert.ok(p.pocP >= 116 && p.pocP <= 126);
});

test('bearish CHoCH after an uptrend uses the latest confirmed swing high', () => {
  const bs = series();
  const N = 2;
  const R = VPC.smc(bs, { N, fvgMin: 50 });
  const choch = R.breaks.find(b => b.dir === -1 && b.type === 'CHoCH');
  assert.ok(choch, 'expected a bearish CHoCH, got ' + R.breaks.map(b => b.type + (b.dir > 0 ? '+' : '-')).join(','));
  assert.ok(choch.prevBos >= 1);
  const sw = VPC.swings(bs, N, N, choch.k + 1);
  const highs = sw.filter(s => s.t === 'H' && s.i < choch.k && s.i + N <= choch.k);
  assert.equal(choch.leg, highs[highs.length - 1].i);
  assert.ok(bs[choch.k].c < choch.p);
  assert.equal(R.trend, -1);
});

test('a wider swing lookback ignores the tighter pivot', () => {
  const bs = series();
  const tight = VPC.smc(bs, { N: 2, fvgMin: 50 });
  const wide = VPC.smc(bs, { N: 5, fvgMin: 50 });
  assert.ok(tight.breaks.length > wide.breaks.length);
  const sw2 = VPC.swings(bs, 2, 2).length;
  const sw5 = VPC.swings(bs, 5, 5).length;
  assert.ok(sw2 > sw5);
});

test('an open last candle cannot confirm a break', () => {
  const bs = series();
  const full = VPC.smc(bs, { N: 2, fvgMin: 50 });
  const last = full.breaks[full.breaks.length - 1];
  const cut = VPC.smc(bs, { N: 2, fvgMin: 50 }, last.k);
  assert.ok(cut.breaks.every(b => b.k < last.k));
});
