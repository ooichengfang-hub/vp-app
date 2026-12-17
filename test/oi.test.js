'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const OI = require('../oi/js/oi.js');

test('klines split taker buy from the base volume and OI history aligns to the candle', () => {
  const parsed = OI.parseKlines([[1_700_000_040_000, '100', '110', '90', '105', '10', 0, '1000', 1, '7', '700']]);
  assert.equal(parsed.error, '');
  assert.equal(parsed.bars[0].buy, 7);
  assert.equal(parsed.bars[0].sell, 3);
  assert.equal(parsed.bars[0].quote, 1000);
  const oi = OI.parseOiHist([{ sumOpenInterest: '20', sumOpenInterestValue: '2100', timestamp: 1_700_000_040_000 }], 60);
  const merged = OI.merge(parsed.bars, oi.rows, 60);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].oiBtc, 20);
  assert.equal(merged[0].doi, null);
  const second = OI.parseKline([1_700_000_100_000, '105', '112', '100', '108', '4', 0, '400', 1, '1', '100']);
  const again = OI.merge([parsed.bars[0], second], oi.rows.concat([{ time: 1_700_000_100, btc: 25, usd: 2700 }]), 60);
  assert.equal(again[1].doi, 5);
  assert.equal(OI.parseKlines({ code: 0, msg: 'restricted location' }).error, 'restricted location');
  assert.match(OI.klineUrl('5m', 500), /interval=5m/);
  assert.match(OI.oiHistUrl('1h', 500, 1000), /endTime=1000/);
  assert.match(OI.klineWs('15m'), /\/market\/ws\/btcusdt@kline_15m$/);
  assert.equal(OI.pagesFor(300), 10);
  assert.equal(OI.pagesFor(86400), 1);
});

test('comparing two candles is B minus A, and is not computed for one candle', () => {
  assert.deepEqual(OI.volumeDelta(5, 10), { diff: -5, pct: -0.5 });
  assert.equal(OI.formatDelta('量', -5, -0.5, 'BTC'), '量 -5.00 BTC (-50.00%)');
  const a = { time: 1, close: 2, volume: 10, buy: 6, sell: 4, oiBtc: 100 };
  const b = { time: 2, close: 1, volume: 5, buy: 2, sell: 3, oiBtc: 90, closed: false };
  const cmp = OI.compareBars(a, b);
  assert.equal(cmp.volume.diff, -5);
  assert.equal(cmp.volume.pct, -0.5);
  assert.equal(cmp.buy.diff, -4);
  assert.equal(cmp.sell.diff, -1);
  assert.equal(cmp.oi.diff, -10);
  assert.equal(cmp.oi.pct, -0.1);
  assert.equal(cmp.close.diff, -1);
  assert.equal(cmp.close.pct, -0.5);
  assert.equal(OI.compareBars(a, a), null);
  assert.equal(OI.compareBars(a, null), null);
  const view = OI.analyze([
    { time: 1, open: 1, high: 2, low: 1, close: 2, volume: 10, buy: 6, sell: 4, oiBtc: 100, oiUsd: 200, doi: null, closed: true },
    { time: 2, open: 2, high: 2, low: 1, close: 1, volume: 5, buy: 2, sell: 3, oiBtc: 90, oiUsd: 180, doi: -10, closed: false }
  ], { flatFrac: 0.001, tail: 12 });
  assert.equal(view.bars[0].dVol, undefined);
  assert.equal(view.last.closed, false);
});

test('price and open-interest direction classify the bar, and a tiny change is flat', () => {
  assert.equal(OI.classify(110, 100, 5, 1000, 0.001), 'new-long');
  assert.equal(OI.classify(110, 100, -5, 1000, 0.001), 'short-cover');
  assert.equal(OI.classify(90, 100, 5, 1000, 0.001), 'new-short');
  assert.equal(OI.classify(90, 100, -5, 1000, 0.001), 'long-close');
  assert.equal(OI.classify(110, 100, 0.5, 1000, 0.001), 'flat');
  assert.equal(OI.classify(100, 100, 50, 1000, 0.001), 'flat');
  assert.equal(OI.KINDS['new-long'], '新多进场');
  assert.equal(OI.KIND_NOTE['long-close'], '下跌可能衰竭');
});

test('volume above 1.5x the previous 20 bars is strong, and a new high with falling OI is a divergence', () => {
  const bars = [];
  for (let i = 0; i < 25; i++) {
    bars.push({ time: i, open: 100, high: 110, low: 90, close: 100 + i, volume: 10, buy: 6, sell: 4, oiBtc: 1000 - i, oiUsd: 0, doi: i === 0 ? null : -1 });
  }
  bars[24].volume = 40;
  bars[24].high = 200;
  bars[24].doi = -5;
  bars[24].oiBtc = 900;
  assert.equal(OI.isStrong(bars, 24, 20, 1.5), true);
  assert.equal(OI.isStrong(bars, 10, 20, 1.5), false);
  assert.equal(OI.divergence(bars, 24, 20, 0.001), 'high-oi-down');
  bars[24].high = 100;
  bars[24].low = 10;
  assert.equal(OI.divergence(bars, 24, 20, 0.001), 'low-oi-down');
  bars[24].doi = 5;
  assert.equal(OI.divergence(bars, 24, 20, 0.001), null);
  const view = OI.analyze(bars, { flatFrac: 0.0001, tail: 12 });
  assert.equal(view.bars[24].strong, true);
  assert.ok(view.strongN >= 1);
  assert.equal(view.tail, 12);
});

function trendBar(volume, open, close, closed) {
  const buy = volume * 0.6;
  return { time: volume, open: open, high: Math.max(open, close), low: Math.min(open, close), close: close, volume: volume, buy: buy, sell: volume - buy, closed: closed !== false };
}

test('volume trend is a least-squares slope, splits the halves, and drops a live bar', () => {
  const up = [
    trendBar(10, 100, 101),
    trendBar(20, 101, 102),
    trendBar(30, 102, 104),
    trendBar(40, 104, 110)
  ];
  const rising = OI.volumeTrend(up, 0.03);
  assert.equal(rising.ok, true);
  assert.equal(rising.n, 4);
  assert.equal(rising.slope, 10);
  assert.equal(rising.r2, 1);
  assert.equal(rising.strength, '明显');
  assert.equal(rising.firstAvg, 15);
  assert.equal(rising.secondAvg, 35);
  assert.ok(Math.abs(rising.halfPct - (20 / 15)) < 1e-9);
  assert.equal(rising.slopePct, 10 / 25);
  assert.equal(rising.verdict, 'up');
  assert.equal(rising.verdictLabel, '放量趋势');
  assert.equal(rising.buyDir, '上升');
  assert.equal(rising.combo, '价涨量增');
  assert.equal(rising.priceDiff, 10);
  const down = OI.volumeTrend([
    trendBar(40, 110, 108),
    trendBar(30, 108, 106),
    trendBar(20, 106, 104),
    trendBar(10, 104, 100)
  ], 0.03);
  assert.equal(down.verdict, 'down');
  assert.equal(down.combo, '价跌量缩');
  assert.equal(down.comboNote, '下跌动能减弱');
  const mild = OI.volumeTrend([
    trendBar(100, 100, 100),
    trendBar(101, 100, 100),
    trendBar(102, 100, 100),
    trendBar(103, 100, 100)
  ], 0.03);
  assert.equal(mild.verdict, 'flat');
  assert.equal(mild.verdictLabel, '不明显');
  assert.equal(OI.volumeTrend([
    trendBar(100, 100, 100),
    trendBar(101, 100, 100),
    trendBar(102, 100, 100),
    trendBar(103, 100, 100)
  ], 0.005).verdict, 'up');
  const live = up.concat([trendBar(1, 110, 90, false)]);
  const kept = OI.volumeTrend(live, 0.03);
  assert.equal(kept.excludedLive, true);
  assert.equal(kept.n, 4);
  assert.equal(kept.slope, 10);
  assert.equal(kept.priceDiff, 10);
  assert.equal(OI.volumeTrend(live.slice(0, 2).concat([trendBar(1, 1, 1, false)]), 0.03).ok, false);
  const odd = OI.volumeTrend([
    trendBar(1, 1, 1),
    trendBar(2, 1, 1),
    trendBar(3, 1, 1),
    trendBar(4, 1, 1),
    trendBar(5, 1, 1)
  ], 0.03);
  assert.equal(odd.firstAvg, 1.5);
  assert.equal(odd.secondAvg, 4);
  const page = fs.readFileSync(path.join(__dirname, '..', 'oi', 'index.html'), 'utf8');
  assert.match(page, /量趋势/);
});

test('a live kline event keeps taker buy, and the main page links to this view', () => {
  const ev = OI.parseKlineEvent({ e: 'kline', s: 'BTCUSDT', k: { t: 1_700_000_000_000, o: '1', h: '2', l: '1', c: '1.5', v: '8', q: '12', V: '5', i: '5m', x: false } }, '5m');
  assert.equal(ev.bar.buy, 5);
  assert.equal(ev.bar.sell, 3);
  assert.equal(ev.closed, false);
  assert.equal(OI.parseKlineEvent({ e: 'kline', s: 'BTCUSDT', k: { t: 1, o: '1', h: '1', l: '1', c: '1', v: '1', q: '1', V: '0', i: '1h', x: true } }, '5m'), null);
  const oi = OI.parseOpenInterest({ openInterest: '123.5', symbol: 'BTCUSDT', time: 1_700_000_000_000 });
  assert.equal(oi.btc, 123.5);
  const fund = OI.parsePremium({ lastFundingRate: '0.0001', markPrice: '43000', nextFundingTime: 5 });
  assert.equal(fund.rate, 0.0001);
  const ls = OI.parseLongShort([{ longShortRatio: '1.5', longAccount: '0.6', shortAccount: '0.4' }]);
  assert.equal(ls.long, 0.6);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '..', 'oi', 'index.html'), 'utf8');
  assert.match(html, /href="oi\/index\.html"/);
  assert.match(page, /href="\.\.\/index\.html"/);
  assert.match(page, /持仓量/);
});
