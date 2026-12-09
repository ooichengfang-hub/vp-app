'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../flow/js/flow.js');

function bar(time, high, low, close, buy, sell) {
  const volume = buy + sell;
  return { time: time, open: close, high: high, low: low, close: close, volume: volume, buy: buy, sell: sell, quote: volume * close };
}

test('CVD is taker buy minus taker sell, cumulative, and can restart at an anchor', () => {
  const bars = [
    bar(60, 2, 1, 2, 7, 3),
    bar(120, 2, 1, 2, 2, 6),
    bar(180, 2, 1, 2, 5, 1)
  ];
  const full = F.cvd(bars, null);
  assert.deepEqual(full.map(function (p) { return p.value; }), [4, 0, 4]);
  const anchored = F.cvd(bars, 120);
  assert.equal(anchored[0].value, null);
  assert.equal(anchored[1].value, -4);
  assert.equal(anchored[2].value, 0);
  assert.match(F.perpWs('5m'), /fstream\.binance\.com\/market\/ws\/btcusdt@kline_5m$/);
  assert.match(F.spotWs('1h'), /stream\.binance\.com:9443\/ws\/btcusdt@kline_1h$/);
  assert.equal(F.LIQ_WS, 'wss://fstream.binance.com/market/ws/btcusdt@forceOrder');
  assert.match(F.spotVisionUrl('15m', 500), /data-api\.binance\.vision/);
});

test('a higher high with a lower perp CVD is bearish, and the reverse is bullish', () => {
  const bars = [];
  for (let i = 0; i < 25; i++) bars.push(bar(i, 100, 90, 95, 6, 4));
  bars[20] = bar(20, 130, 90, 120, 6, 4);
  bars[24] = bar(24, 150, 90, 140, 1, 9);
  const series = F.cvd(bars, null);
  series[20].value = 50;
  series[24].value = 40;
  const flags = F.divergences(bars, series, 20);
  assert.equal(flags[24], 'bear');
  const lows = [];
  for (let i = 0; i < 25; i++) lows.push(bar(i, 100, 90, 95, 4, 6));
  lows[20] = bar(20, 100, 70, 80, 4, 6);
  lows[24] = bar(24, 100, 50, 60, 9, 1);
  const lowSeries = F.cvd(lows, null);
  lowSeries[20].value = 10;
  lowSeries[24].value = 30;
  assert.equal(F.divergences(lows, lowSeries, 20)[24], 'bull');
});

test('perp CVD up and spot CVD down is leverage-led', () => {
  const perp = [];
  const spot = [];
  for (let i = 0; i < 6; i++) {
    perp.push({ time: i, value: i * 2 });
    spot.push({ time: i, value: 20 - i });
  }
  assert.equal(F.leadFlag(perp, spot, 5, 4), 'perp-up-spot-down');
  spot[5].value = 30;
  assert.equal(F.leadFlag(perp, spot, 5, 4), null);
});

test('SELL liquidates a long, BUY liquidates a short, and only z times ap counts', () => {
  const sell = F.parseForceOrder({ e: 'forceOrder', o: { s: 'BTCUSDT', S: 'SELL', z: '0.2', ap: '50000', p: '50100', T: 1_700_000_040_000 } });
  assert.equal(sell.side, 'long');
  assert.equal(sell.usd, 10000);
  assert.equal(sell.price, 50000);
  const buy = F.parseForceOrder({ stream: 'btcusdt@forceOrder', data: { e: 'forceOrder', o: { s: 'BTCUSDT', S: 'BUY', z: '1', ap: '40000', T: 1_700_000_100_000 } } });
  assert.equal(buy.side, 'short');
  assert.equal(F.parseForceOrder({ e: 'forceOrder', o: { s: 'ETHUSDT', S: 'SELL', z: '1', ap: '1', T: 10 } }), null);
  const kept = F.rememberLiq([sell], buy);
  assert.equal(kept.length, 2);
  assert.equal(F.rememberLiq(kept, buy).length, 2);
  const rows = F.bucketLiqs(kept, [1_700_000_040, 1_700_000_100], 60);
  assert.equal(rows[0].longBtc, 0.2);
  assert.equal(rows[0].longUsd, 10000);
  assert.equal(rows[1].shortBtc, 1);
  const cz = F.parseCoinalyze([{ symbol: 'BTCUSDT_PERP.A', history: [{ t: 1_700_000_040, l: 1.5, s: 0.5 }, { t: 1_700_000_100, l: 0, s: 2 }] }]);
  assert.equal(cz.error, '');
  const usd = F.parseCoinalyze([{ symbol: 'BTCUSDT_PERP.A', history: [{ t: 1_700_000_040, l: 100, s: 40 }] }]);
  const merged = F.mergeCoinalyze(cz.rows, usd.rows, 60);
  assert.equal(merged[0].longBtc, 1.5);
  assert.equal(merged[0].longUsd, 100);
  assert.equal(merged[1].shortBtc, 2);
  assert.equal(merged[1].shortUsd, 0);
  const joined = F.mergeHist(merged.slice(0, 1), [Object.assign({}, merged[1], { shortBtc: 3 })]);
  assert.equal(joined.length, 2);
  assert.equal(joined[1].shortBtc, 3);
  assert.match(F.coinalyzeUrl('1h', 10, 20, true), /interval=1hour/);
  assert.match(F.coinalyzeUrl('5m', 10, 20, false), /BTCUSDT_PERP\.A/);
  assert.equal(F.coinalyzeUrl('4h', 10, 20, true).includes('convert_to_usd=true'), true);
  assert.equal(F.coinalyzeUrl('1m', 10, 20, false).includes('api_key'), false);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '..', 'flow', 'index.html'), 'utf8');
  assert.match(html, /href="flow\/index\.html"/);
  assert.match(page, /多交易所合计/);
  assert.match(page, /Binance 即时样本/);
  assert.match(page, /forceOrder/);
});
