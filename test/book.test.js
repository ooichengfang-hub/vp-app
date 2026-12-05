'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../dom/js/book.js');

function ev(o) {
  return B.parseDepthMessage(JSON.stringify(Object.assign({
    e: 'depthUpdate', E: 1, s: 'BTCUSDT', U: 1, u: 1, pu: 0, b: [], a: []
  }, o)));
}
function bookAt(bidPx, bidQty, askPx, askQty) {
  const book = B.createBook();
  book.bids.set(B.toTick(bidPx), bidQty);
  book.asks.set(B.toTick(askPx), askQty);
  return book;
}

test('public routes stay on fapi snapshot and the split 2026 sockets', () => {
  assert.equal(B.depthRestUrl(), 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000');
  assert.equal(B.klineRestUrl('5m'), 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=300');
  assert.equal(B.klineRestUrl('2h'), 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=300');
  assert.equal(B.depthWsUrl(), 'wss://fstream.binance.com/public/ws/btcusdt@depth@100ms');
  assert.equal(B.partialWsUrl(), 'wss://fstream.binance.com/public/ws/btcusdt@depth20@100ms');
  assert.equal(B.tradeWsUrl(), 'wss://fstream.binance.com/market/ws/btcusdt@aggTrade');
  assert.equal(B.klineWsUrl('15m'), 'wss://fstream.binance.com/market/ws/btcusdt@kline_15m');
  const joined = [B.depthRestUrl(), B.klineRestUrl('1m'), B.depthWsUrl(), B.partialWsUrl(), B.tradeWsUrl(), B.klineWsUrl('1m')].join('\n');
  assert.doesNotMatch(joined, /fapi1\.binance|fapi2\.binance|\/fapi\/v1\/order|allForceOrders/i);
  assert.equal(B.backoffMs(1), 500);
  assert.equal(B.backoffMs(2), 1000);
  assert.equal(B.backoffMs(6), 15000);
  assert.equal(B.backoffMs(9), 15000);
  assert.equal(B.rowsEachSide(1300), 40);
  assert.equal(B.rowsEachSide(800), 28);
  assert.equal(B.rowsEachSide(200), 20);
});

test('snapshot ids past MAX_SAFE_INTEGER stay exact and error bodies stay errors', () => {
  const snap = B.parseSnapshot('{"lastUpdateId":9007199254740993,"bids":[["10.0","1"]],"asks":[["10.1","2.5"]]}');
  assert.equal(snap.error, '');
  assert.equal(snap.lastUpdateId, 9007199254740993n);
  const bad = B.parseSnapshot('{"code":0,"msg":"restricted location"}');
  assert.equal(bad.error, 'restricted location');
  assert.equal(bad.lastUpdateId, null);
  const evBig = B.parseDepthMessage('{"e":"depthUpdate","s":"BTCUSDT","U":9007199254740993,"u":9007199254740995,"pu":9007199254740992,"b":[["10.0","1"]],"a":[]}');
  assert.equal(evBig.U, 9007199254740993n);
  assert.equal(evBig.u, 9007199254740995n);
  assert.equal(B.parseDepthMessage('{"e":"aggTrade"}'), null);
  assert.equal(B.parseDepthMessage('{"e":"depthUpdate","s":"ETHUSDT","U":1,"u":2,"pu":0,"b":[],"a":[]}'), null);
});

test('diff book drops old events, bridges on overlap, replaces qty, and deletes zeros', () => {
  const book = B.createBook();
  assert.equal(B.pushDepth(book, ev({ U: 1, u: 2, pu: 0, b: [['100', '1']], a: [['101', '1']] })).action, 'buffer');
  assert.equal(B.pushDepth(book, ev({ U: 3, u: 5, pu: 2, b: [['100', '2']], a: [] })).action, 'buffer');
  assert.equal(book.bids.size, 0);
  const synced = B.applySnapshot(book, {
    lastUpdateId: 4n,
    bids: [['100', '9'], ['99', '3']],
    asks: [['101', '4']]
  });
  assert.equal(synced.action, 'synced');
  assert.equal(book.synced, true);
  assert.equal(book.bids.get(B.toTick('100')), 2);
  assert.equal(book.bids.get(B.toTick('99')), 3);
  assert.equal(book.asks.get(B.toTick('101')), 4);
  const applied = B.pushDepth(book, ev({ U: 6, u: 8, pu: 5, b: [['100', '0']], a: [['101', '1']] }));
  assert.equal(applied.action, 'apply');
  assert.equal(book.bids.has(B.toTick('100')), false);
  assert.equal(book.asks.get(B.toTick('101')), 1);
  assert.equal(book.bids.get(B.toTick('99')), 3);
});

test('pu chain can bridge a snapshot when U jumps, and a broken pu resyncs without applying', () => {
  const book = B.createBook();
  B.pushDepth(book, ev({ U: 110, u: 120, pu: 100, b: [['50', '1']], a: [['51', '1']] }));
  const ok = B.applySnapshot(book, { lastUpdateId: 100n, bids: [['50', '3']], asks: [['51', '3']] });
  assert.equal(ok.action, 'synced');
  assert.equal(book.bids.get(B.toTick('50')), 1);

  const gapped = B.createBook();
  B.pushDepth(gapped, ev({ U: 110, u: 120, pu: 105, b: [['50', '8']], a: [['51', '1']] }));
  const bad = B.applySnapshot(gapped, { lastUpdateId: 100n, bids: [['50', '3']], asks: [['51', '3']] });
  assert.equal(bad.action, 'resync');
  assert.equal(bad.reason, 'bridge');
  assert.equal(gapped.synced, false);
  assert.equal(gapped.hasSnapshot, false);
  assert.equal(gapped.bids.get(B.toTick('50')), 3);
  assert.equal(gapped.buffer.length, 1);
  assert.equal(gapped.buffer[0].u, 120n);

  const live = B.createBook();
  B.applySnapshot(live, { lastUpdateId: 10n, bids: [['50', '1']], asks: [['51', '1']] });
  B.pushDepth(live, ev({ U: 10, u: 12, pu: 9, b: [], a: [] }));
  assert.equal(live.synced, true);
  const gap = B.pushDepth(live, ev({ U: 30, u: 32, pu: 20, b: [['50', '9']], a: [] }));
  assert.equal(gap.action, 'resync');
  assert.equal(gap.reason, 'pu');
  assert.equal(live.hasSnapshot, false);
  assert.equal(live.bids.get(B.toTick('50')), 1);
  assert.equal(B.pushDepth(live, ev({ U: 33, u: 34, pu: 32, b: [['50', '7']], a: [] })).action, 'buffer');
  assert.equal(live.bids.get(B.toTick('50')), 1);
});

test('a later snapshot recovers a gapped buffer', () => {
  const book = B.createBook();
  B.pushDepth(book, ev({ U: 110, u: 120, pu: 105, b: [['50', '8']], a: [['51', '1']] }));
  B.applySnapshot(book, { lastUpdateId: 100n, bids: [['50', '3']], asks: [['51', '3']] });
  const waited = B.applySnapshot(book, { lastUpdateId: 130n, bids: [['50', '4']], asks: [['51', '2']] });
  assert.equal(waited.action, 'wait');
  assert.equal(book.bids.get(B.toTick('50')), 4);
  const bridged = B.pushDepth(book, ev({ U: 131, u: 140, pu: 130, b: [['50', '6']], a: [] }));
  assert.equal(bridged.action, 'synced');
  assert.equal(book.synced, true);
  assert.equal(book.bids.get(B.toTick('50')), 6);
});

test('price ticks and grouping stay on the 0.1 grid', () => {
  assert.equal(B.toTick('44622.3'), B.toTick(44622.3));
  assert.equal(B.toTick('44622.30'), B.toTick('44622.3'));
  assert.equal(B.fmtTick(B.toTick('44622.3')), '44622.3');
  assert.equal(B.fmtTick(B.toTick('100')), '100.0');
  assert.equal(B.fmtQty(0), '');
  assert.equal(B.fmtQty(1.234), '1.234');
  const book = B.createBook();
  book.bids.set(B.toTick('100.0'), 1);
  book.bids.set(B.toTick('99.9'), 2);
  book.asks.set(B.toTick('100.1'), 4);
  book.asks.set(B.toTick('100.3'), 5);
  const fine = B.buildLadder(book, 0.1, 20);
  assert.equal(fine.eachSide, 20);
  assert.equal(fine.rows.length, 41);
  assert.equal(fine.spreadTicks, 1);
  assert.equal(B.fmtTick(fine.spreadTicks), '0.1');
  assert.ok(fine.rows.some((r) => r.bestBid && r.bid === 1));
  assert.ok(fine.rows.some((r) => r.bestAsk && r.ask === 4));
  const coarse = B.buildLadder(book, 1, 20);
  const bidRow = coarse.rows.find((r) => r.bestBid);
  const askRow = coarse.rows.find((r) => r.bestAsk);
  assert.ok(bidRow);
  assert.ok(askRow);
  assert.equal(B.fmtTick(askRow.tick), '101.0');
  assert.equal(askRow.ask, 9);
  assert.equal(B.buildLadder(book, 0.1, 100).eachSide, 40);
  assert.equal(B.buildLadder(B.createBook(), 0.1, 20), null);
  const partial = B.bookFromLevels([['100.0', '2']], [['100.1', '3']]);
  assert.equal(partial.partial, true);
  assert.equal(partial.synced, false);
  assert.equal(B.bookTouch(partial).askQty, 3);
});

test('aggTrade side follows the buyer-is-maker flag and the tape window expires', () => {
  const buy = B.parseAggTrade({ e: 'aggTrade', s: 'BTCUSDT', p: '100.1', q: '1.5', m: false, T: 10 });
  const sell = B.parseAggTrade({ e: 'aggTrade', s: 'BTCUSDT', p: '100.0', q: '0.25', m: true, T: 11 });
  assert.equal(buy.side, 'buy');
  assert.equal(sell.side, 'sell');
  assert.equal(B.parseAggTrade({ e: 'aggTrade', s: 'ETHUSDT', p: '1', q: '1', m: false }), null);
  assert.equal(B.parseAggTrade({ e: 'aggTrade', p: '1', q: '1' }), null);
  const tape = B.createTape(1000);
  B.pushTrade(tape, { price: 100.1, qty: 1.5, side: 'buy', t: 1000 }, 1000);
  B.pushTrade(tape, { price: 100, qty: 0.25, side: 'sell', t: 1500 }, 1500);
  assert.equal(B.tapeSummary(tape, 1500).buyN, 1);
  const buckets = B.tapeByBucket(tape, 0.1, 2000);
  assert.equal(buckets.get('bid:' + B.toTick('100')).qty, 0.25);
  assert.equal(B.tapeSummary(tape, 2501).buyN, 0);
  assert.equal(B.tapeSummary(tape, 2501).sellQty, 0);
});

test('absorption labels a wall that is hit harder than its displayed size', () => {
  const abs = B.createAbsorb();
  const group = 0.1;
  let now = 1_000_000;
  const held = bookAt('99.9', 10, '100', 10);
  B.absorbOnBook(abs, held, group, now);
  B.absorbOnTrade(abs, { price: '100', qty: 8, side: 'buy', t: now + 10 }, held, group, now + 10);
  B.absorbOnTrade(abs, { price: '100', qty: 8, side: 'buy', t: now + 20 }, held, group, now + 20);
  B.absorbOnTrade(abs, { price: '100', qty: 9, side: 'buy', t: now + 30 }, held, group, now + 30);
  B.absorbOnBook(abs, held, group, now + 40);
  const view = B.absorbAt(abs, 'ask', B.toTick('100'), now + 40);
  assert.ok(view);
  assert.equal(view.absorbed, true);
  assert.equal(view.label, '大单吸收');
  assert.equal(view.refills, 0);
  assert.equal(view.refillText, '');
  assert.ok(view.aggQty > view.seenRest);
  assert.equal(B.absorbAt(abs, 'ask', B.toTick('100'), now + 40 + B.ABSORB_IDLE_MS + 1), null);
});

test('three refills count while the ask is not traded through', () => {
  const abs = B.createAbsorb();
  const group = 0.1;
  const askTick = B.toTick('100');
  let now = 5_000_000;
  function at(askQty) { return bookAt('99.9', 10, '100', askQty); }
  B.absorbOnBook(abs, at(10), group, now);
  B.absorbOnTrade(abs, { price: '100', qty: 6, side: 'buy' }, at(10), group, now + 10);
  B.absorbOnBook(abs, at(4), group, now + 100);
  B.absorbOnBook(abs, at(10), group, now + 200);
  B.absorbOnTrade(abs, { price: '100', qty: 8, side: 'buy' }, at(10), group, now + 300);
  B.absorbOnBook(abs, at(2), group, now + 400);
  B.absorbOnBook(abs, at(10), group, now + 500);
  B.absorbOnTrade(abs, { price: '100', qty: 9, side: 'buy' }, at(10), group, now + 600);
  B.absorbOnBook(abs, at(1), group, now + 700);
  B.absorbOnBook(abs, at(10), group, now + 800);
  const view = B.absorbAt(abs, 'ask', askTick, now + 800);
  assert.equal(view.refills, 3);
  assert.equal(view.refillText, '补单 3x');
  assert.equal(view.label, '大单吸收');
  const higher = bookAt('99.9', 10, '100.2', 10);
  B.absorbOnBook(abs, higher, group, now + 900);
  assert.equal(B.absorbAt(abs, 'ask', askTick, now + 900), null);
});

test('dust does not become absorption, and a bid wall clears when price trades down through it', () => {
  const abs = B.createAbsorb();
  const book = bookAt('100', 0.01, '100.1', 0.02);
  B.absorbOnBook(abs, book, 0.1, 100);
  B.absorbOnTrade(abs, { price: '100.1', qty: 0.03, side: 'buy' }, book, 0.1, 120);
  assert.equal(B.absorbAt(abs, 'ask', B.toTick('100.1'), 120), null);
  const wall = B.createAbsorb();
  const bid = bookAt('100', 2, '100.1', 2);
  B.absorbOnBook(wall, bid, 0.1, 1000);
  B.absorbOnTrade(abs, { price: '100', qty: 3, side: 'sell' }, bid, 0.1, 1100);
  B.absorbOnTrade(wall, { price: '100', qty: 3, side: 'sell' }, bid, 0.1, 1100);
  const marked = B.absorbAt(wall, 'bid', B.toTick('100'), 1100);
  assert.equal(marked.absorbed, true);
  B.absorbOnBook(wall, bookAt('99.8', 2, '99.9', 2), 0.1, 1200);
  assert.equal(B.absorbAt(wall, 'bid', B.toTick('100'), 1200), null);
});

test('tick step and 吃光 only fire when an aggressive trade actually cleared the touch', () => {
  const prev = { askTick: 1000, bidTick: 999, askQty: 2, bidQty: 2 };
  const next = { askTick: 1001, bidTick: 1000, askQty: 1, bidQty: 1 };
  const tape = B.createTape(30000);
  assert.deepEqual(B.eaten(prev, next, tape, 5000), []);
  assert.equal(B.tickStep(prev, next).text, '+1 tick');
  B.pushTrade(tape, { tick: 1000, qty: 2, side: 'buy', t: 4500 }, 5000);
  const hits = B.eaten(prev, next, tape, 5000);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, '吃光');
  assert.equal(hits[0].side, 'ask');
  const downPrev = { askTick: 1001, bidTick: 1000, askQty: 1, bidQty: 3 };
  const downNext = { askTick: 996, bidTick: 995, askQty: 1, bidQty: 1 };
  assert.equal(B.tickStep(downPrev, downNext).text, '-5 tick');
  B.pushTrade(tape, { tick: 1000, qty: 3, side: 'sell', t: 4800 }, 5000);
  const sold = B.eaten(downPrev, downNext, tape, 5000);
  assert.equal(sold.some((x) => x.side === 'bid' && x.text === '吃光'), true);
  assert.equal(B.tickStep(null, next), null);
});

test('价格卡住 requires heavy aggression and no progress on that side', () => {
  const hist = [];
  const tape = B.createTape(30000);
  B.pushPrice(hist, { bidTick: 1000, askTick: 1001 }, 0);
  B.pushPrice(hist, { bidTick: 1000, askTick: 1001 }, 10000);
  B.pushTrade(tape, { tick: 1001, qty: 5, side: 'buy', t: 9000 }, 10000);
  const stuck = B.evaluateStuck(hist, tape, 10000, B.stuckThreshold(2), B.stuckThreshold(2));
  assert.equal(stuck.stuck, true);
  assert.equal(stuck.text, '价格卡住');
  assert.equal(stuck.sub, '主动买未上移');
  const moved = [];
  B.pushPrice(moved, { bidTick: 1000, askTick: 1001 }, 0);
  B.pushPrice(moved, { bidTick: 1004, askTick: 1005 }, 10000);
  const walking = B.evaluateStuck(moved, tape, 10000, 0.5, 0.5);
  assert.equal(walking.stuck, false);
  const early = [];
  B.pushPrice(early, { bidTick: 1000, askTick: 1001 }, 9000);
  assert.equal(B.evaluateStuck(early, tape, 10000, 0.5, 0.5).stuck, false);
  assert.equal(B.stuckThreshold(2), 2.4);
  assert.equal(B.stuckThreshold(0.1), 0.5);
});

test('kline rows and events reject broken prices and upsert in place', () => {
  const row = [1_700_000_000_000, '100.1', '101.2', '99.4', '100.8', '12.5'];
  const bar = B.parseKline(row);
  assert.equal(bar.time, 1_700_000_000);
  assert.equal(bar.volume, 12.5);
  assert.equal(B.parseKline([1, '0', '1', '1', '1', '1']), null);
  assert.throws(() => B.parseKlineResponse({ code: 0, msg: 'restricted location' }), /restricted location/);
  const ev = B.parseKlineEvent({ e: 'kline', s: 'BTCUSDT', k: { t: 1_700_000_060_000, o: '10', h: '12', l: '9', c: '11', v: '3', i: '1m', x: false } });
  assert.equal(ev.interval, '1m');
  assert.equal(ev.closed, false);
  const bars = B.upsertBar([bar], ev.bar);
  assert.equal(bars.length, 2);
  const replaced = B.upsertBar(bars, Object.assign({}, ev.bar, { close: 11.5 }));
  assert.equal(replaced.length, 2);
  assert.equal(replaced[1].close, 11.5);
  assert.equal(B.parseKlineEvent({ e: 'aggTrade' }), null);
});

test('a dragged panel stays inside the viewport and can sit on the margin', () => {
  assert.deepEqual(B.clampBox(40, 50, 100, 80, 800, 600, { l: 8, t: 8, r: 8, b: 8 }), { l: 40, t: 50 });
  assert.deepEqual(B.clampBox(900, -20, 100, 80, 400, 300, 8), { l: 292, t: 8 });
  assert.deepEqual(B.clampBox(10, 500, 80, 40, 200, 120, { l: 12, t: 16, r: 12, b: 20 }), { l: 12, t: 60 });
  const wide = B.clampBox(-30, 10, 500, 40, 200, 200, 8);
  assert.equal(wide.l, 8);
  assert.equal(wide.t, 10);
});

test('price zoom keeps the anchor and the ladder shares the chart Y', () => {
  assert.equal(B.matchGroup(0), 0);
  assert.equal(B.matchGroup('auto'), 0);
  assert.equal(B.matchGroup(1), 1);
  assert.equal(B.autoGroup(1, 16), 50);
  assert.equal(B.autoGroup(0.01, 16), 1);
  assert.equal(B.displayGroup(0, 0.01, 16), 1);
  assert.equal(B.displayGroup(0.1, 1, 16), 50);
  assert.equal(B.displayGroup(50, 0.01, 16), 50);
  const zoom = B.zoomRange(100, 200, 150, 0.5);
  assert.ok(Math.abs(zoom.min - 125) < 1e-9);
  assert.ok(Math.abs(zoom.max - 175) < 1e-9);
  assert.equal(B.zoomRange(100, 200, 150, 0.5).min > 0, true);
  const tiny = B.zoomRange(100, 101, 100.5, 0.01, { minSpan: 1 });
  assert.ok(Math.abs((tiny.max - tiny.min) - 1) < 1e-9);
  const pan = B.panRange(100, 140, 10);
  assert.deepEqual(pan, { min: 110, max: 150 });
  assert.equal(B.panRange(1, 2, -5), null);
  assert.equal(B.yFromPrice(200, 200, 100, 200), 0);
  assert.equal(B.yFromPrice(150, 200, 100, 200), 100);
  assert.equal(B.priceFromY(100, 200, 100, 200), 150);
  assert.equal(B.alignedY(40, 300, 80), 260);
  const book = B.createBook();
  book.bids.set(B.toTick('100'), 2);
  book.asks.set(B.toTick('100.2'), 3);
  const rows = B.buildRangeLadder(book, 0.1, 100.5, 99.6);
  assert.ok(rows.rows.length >= 3);
  assert.ok(rows.rows[0].tick > rows.rows[rows.rows.length - 1].tick);
  assert.ok(rows.rows.some((r) => r.bestAsk && r.ask === 3));
});

test('the volume page links to the book and the book links back', () => {
  const root = path.resolve(__dirname, '..');
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const page = fs.readFileSync(path.join(root, 'dom/index.html'), 'utf8');
  assert.match(index, /href="dom\/index\.html"/);
  assert.match(page, /href="\.\.\/index\.html"/);
  assert.match(page, /BTCUSDT/);
  assert.match(page, /js\/book\.js/);
  assert.match(page, /id="hud-handle"/);
  assert.match(page, /id="hud-reset"/);
  assert.match(page, /id="depth-handle"/);
  assert.match(page, /id="depth-reset"/);
  assert.match(page, /上方卖单/);
  assert.match(page, /下方买单/);
});

test('visible ladder totals count asks above the mid line and bids below it', () => {
  const book = B.createBook();
  book.bids.set(B.toTick('100.0'), 2);
  book.bids.set(B.toTick('99.0'), 5);
  book.bids.set(B.toTick('102.0'), 8);
  book.asks.set(B.toTick('101.0'), 3);
  book.asks.set(B.toTick('103.0'), 4);
  const full = B.buildRangeLadder(book, 1, 104, 98);
  const mid = 100.5;
  const wide = B.restingSplit(full.rows, mid);
  assert.equal(wide.askBtc, 7);
  assert.equal(wide.bidBtc, 7);
  const near = full.rows.filter(function (r) {
    const p = B.tickToPrice(r.tick);
    return p >= 100 && p <= 101.5;
  });
  const zoomed = B.restingSplit(near, mid);
  assert.equal(zoomed.askBtc, 3);
  assert.equal(zoomed.bidBtc, 2);
  assert.ok(zoomed.askBtc < wide.askBtc);
  assert.ok(Math.abs(zoomed.askNotional - 3 * 101) < 1e-6);
  assert.ok(Math.abs(zoomed.bidNotional - 2 * 100) < 1e-6);
  const onLine = B.restingSplit([{ tick: B.toTick('100.5'), ask: 1.5, bid: 0.5 }], 100.5);
  assert.equal(onLine.askBtc, 1.5);
  assert.equal(onLine.bidBtc, 0.5);
  const bookTot = B.bookResting(book);
  assert.equal(bookTot.askBtc, 7);
  assert.equal(bookTot.bidBtc, 15);
  assert.ok(bookTot.askNotional > bookTot.askBtc * 100);
  const bal = B.restingBalance(zoomed.bidBtc, zoomed.askBtc);
  assert.ok(Math.abs(bal.diff - (2 - 3)) < 1e-9);
  assert.ok(Math.abs(bal.ratio - 2 / 3) < 1e-9);
  assert.ok(Math.abs(bal.bidShare - 2 / 5) < 1e-9);
  assert.equal(B.restingBalance(1, 0).ratio, null);
  assert.equal(B.restingBalance(0, 0).bidShare, 0.5);
  assert.equal(B.fmtNotional(0), '0');
  assert.equal(B.fmtNotional(551000), '55.1万');
  assert.equal(B.fmtNotional(2.5e8), '2.50亿');
  assert.equal(B.restingSplit(null, 1).askBtc, 0);
  assert.equal(B.bookResting(null).bidBtc, 0);
});
