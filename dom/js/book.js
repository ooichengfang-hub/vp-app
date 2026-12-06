'use strict';
/**
 * BTCUSDT U 本位盘口的纯计算。不发请求。
 *
 * 完整本地簿按 Binance USD-M「How to manage a local order book correctly」：
 *   1. 先连 wss://fstream.binance.com/public/ws/btcusdt@depth@100ms 并缓存事件
 *   2. 再 GET https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000
 *   3. 丢掉 u < lastUpdateId 的事件
 *   4. 第一条被应用的事件必须满足 U <= lastUpdateId <= u，或 pu === lastUpdateId
 *      （合约上 U 会跳，pu 才是上一条的 u）
 *   5. 之后每条事件的 pu 必须等于上一条的 u，否则整本重来
 *   6. 数量是绝对值；0 表示删掉该价。删一个本地没有的价是正常的
 *
 * 2026-04-23 起路由拆开：深度在 /public，aggTrade 和 kline 在 /market。
 * 快照失败时，页面可以改看 btcusdt@depth20@100ms 的前 20 档（整表替换，不是 diff）。
 *
 * 吸收：某一档的主动成交量超过这档被看到的最大挂单量，而且价格没有打穿它。
 * 挂单量先明显下降再回补，记一次「补单」。近窗口里主动成交很大、对手价却没往前走，记「价格卡住」。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.DOMBOOK = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TICK = 0.1;
  const GROUPS = [0.1, 1, 5, 10, 50];
  const INTERVALS = ['1m', '5m', '15m'];
  const SYMBOL = 'BTCUSDT';
  const TAPE_MS = 30000;
  const STUCK_MS = 10000;
  const ABSORB_IDLE_MS = 12000;
  const SEEN_LOOKBACK_MS = 2500;
  const MIN_LEVEL = 0.05;
  const MIN_AGG = 0.15;
  const REST = 'https://fapi.binance.com';
  const WS_PUBLIC = 'wss://fstream.binance.com/public/ws';
  const WS_MARKET = 'wss://fstream.binance.com/market/ws';

  function depthRestUrl(limit) {
    const n = limit === 500 || limit === 100 || limit === 50 ? limit : 1000;
    return REST + '/fapi/v1/depth?symbol=' + SYMBOL + '&limit=' + n;
  }
  function klineRestUrl(interval) {
    const iv = INTERVALS.indexOf(interval) >= 0 ? interval : '1m';
    return REST + '/fapi/v1/klines?symbol=' + SYMBOL + '&interval=' + iv + '&limit=300';
  }
  function depthWsUrl() { return WS_PUBLIC + '/btcusdt@depth@100ms'; }
  function partialWsUrl() { return WS_PUBLIC + '/btcusdt@depth20@100ms'; }
  function tradeWsUrl() { return WS_MARKET + '/btcusdt@aggTrade'; }
  function klineWsUrl(interval) {
    const iv = INTERVALS.indexOf(interval) >= 0 ? interval : '1m';
    return WS_MARKET + '/btcusdt@kline_' + iv;
  }
  function backoffMs(attempt) {
    const n = Math.max(1, attempt | 0);
    return Math.min(15000, 500 * Math.pow(2, Math.min(n - 1, 5)));
  }
  function clampBox(left, top, width, height, viewW, viewH, margin) {
    const m = margin && typeof margin === 'object' ? margin : { l: margin || 0, t: margin || 0, r: margin || 0, b: margin || 0 };
    const ml = Number(m.l) || 0;
    const mt = Number(m.t) || 0;
    const mr = Number(m.r) || 0;
    const mb = Number(m.b) || 0;
    const w = Math.max(0, Number(width) || 0);
    const h = Math.max(0, Number(height) || 0);
    const vw = Number(viewW) || 0;
    const vh = Number(viewH) || 0;
    const maxL = Math.max(ml, vw - w - mr);
    const maxT = Math.max(mt, vh - h - mb);
    return {
      l: Math.min(maxL, Math.max(ml, Number(left) || 0)),
      t: Math.min(maxT, Math.max(mt, Number(top) || 0))
    };
  }
  function rowsEachSide(height) {
    const h = Number(height) || 0;
    if (h >= 1200) return 40;
    if (h >= 960) return 34;
    if (h >= 760) return 28;
    if (h >= 560) return 24;
    return 20;
  }
  function matchGroup(v) {
    if (v === 0 || v === '0' || v === 'auto') return 0;
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 0;
    for (let i = 0; i < GROUPS.length; i++) if (Math.abs(GROUPS[i] - n) < 1e-9) return GROUPS[i];
    return 0;
  }
  function autoGroup(pricePerPx, minPx) {
    const gap = (minPx > 0 ? minPx : 16) * Math.abs(Number(pricePerPx) || 0);
    if (!(gap > 0)) return GROUPS[0];
    for (let i = 0; i < GROUPS.length; i++) if (GROUPS[i] + 1e-9 >= gap) return GROUPS[i];
    return GROUPS[GROUPS.length - 1];
  }
  function displayGroup(manual, pricePerPx, minPx) {
    const auto = autoGroup(pricePerPx, minPx);
    if (!(Number(manual) > 0)) return auto;
    return manual + 1e-9 >= auto ? manual : auto;
  }
  function zoomRange(min, max, anchor, factor, limits) {
    if (!(max > min) || !(factor > 0) || !Number.isFinite(anchor)) return null;
    let nMin = anchor + (min - anchor) * factor;
    let nMax = anchor + (max - anchor) * factor;
    let span = nMax - nMin;
    const minSpan = limits && limits.minSpan > 0 ? limits.minSpan : 0.5;
    const maxSpan = limits && limits.maxSpan > 0 ? limits.maxSpan : 1e9;
    if (span < minSpan) {
      const mid = (nMin + nMax) / 2;
      nMin = mid - minSpan / 2;
      nMax = mid + minSpan / 2;
    } else if (span > maxSpan) {
      const mid = (nMin + nMax) / 2;
      nMin = mid - maxSpan / 2;
      nMax = mid + maxSpan / 2;
    }
    if (!(nMax > nMin) || !(nMin > 0)) return null;
    return { min: nMin, max: nMax };
  }
  function panRange(min, max, delta) {
    if (!(max > min) || !Number.isFinite(delta)) return null;
    const nMin = min + delta;
    const nMax = max + delta;
    if (!(nMin > 0)) return null;
    return { min: nMin, max: nMax };
  }
  function yFromPrice(price, height, min, max) {
    if (!(height > 0) || !(max > min) || !Number.isFinite(price)) return null;
    return (max - price) / (max - min) * height;
  }
  function priceFromY(y, height, min, max) {
    if (!(height > 0) || !(max > min) || !Number.isFinite(y)) return null;
    return max - (y / height) * (max - min);
  }
  function alignedY(chartLocalY, chartTop, ladderTop) {
    if (!Number.isFinite(chartLocalY) || !Number.isFinite(chartTop) || !Number.isFinite(ladderTop)) return null;
    return chartLocalY + chartTop - ladderTop;
  }
  function matchInterval(v) {
    return INTERVALS.indexOf(v) >= 0 ? v : '1m';
  }

  function parseRaw(raw) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw) return null;
    try {
      const safe = raw.replace(/"(U|u|pu|lastUpdateId)"\s*:\s*(-?\d{1,40})/g, '"$1":"$2"');
      return JSON.parse(safe);
    } catch (e) {
      return null;
    }
  }
  function idOf(v) {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'string' && /^-?\d+$/.test(v)) {
      try { return BigInt(v); } catch (e) { return null; }
    }
    if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
    return null;
  }
  function toTick(price) {
    if (typeof price === 'number') {
      if (!Number.isFinite(price) || price <= 0) return null;
      const tick = Math.round(price / TICK);
      return tick > 0 ? tick : null;
    }
    const s = String(price == null ? '' : price).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    const parts = s.split('.');
    const digits = (parts[1] || '').padEnd(2, '0');
    const whole = Number(parts[0]);
    if (!Number.isFinite(whole)) return null;
    let tick = whole * 10 + Number(digits[0]);
    if (Number(digits[1]) >= 5) tick += 1;
    return tick > 0 ? tick : null;
  }
  function fmtTick(tick) {
    if (!Number.isFinite(tick)) return '—';
    const neg = tick < 0;
    const t = Math.round(Math.abs(tick));
    return (neg ? '-' : '') + Math.floor(t / 10) + '.' + (t % 10);
  }
  function tickToPrice(tick) {
    return tick / 10;
  }
  function fmtQty(q) {
    if (!(q > 0) || !Number.isFinite(q)) return '';
    if (q >= 1000) return q.toFixed(0);
    if (q >= 100) return q.toFixed(1);
    if (q >= 10) return q.toFixed(2);
    return q.toFixed(3);
  }
  function fmtNotional(n) {
    if (!(n > 0) || !Number.isFinite(n)) return '0';
    if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿';
    if (n >= 1e4) {
      const wan = n / 1e4;
      return (wan >= 100 ? wan.toFixed(0) : wan.toFixed(1)) + '万';
    }
    if (n >= 100) return n.toFixed(0);
    return n.toFixed(1);
  }
  function addRest(out, side, qty, price) {
    if (!(qty > 0) || !(price > 0)) return;
    if (side === 'ask') {
      out.askBtc += qty;
      out.askNotional += qty * price;
    } else {
      out.bidBtc += qty;
      out.bidNotional += qty * price;
    }
  }
  function emptyRest() {
    return { askBtc: 0, bidBtc: 0, askNotional: 0, bidNotional: 0 };
  }
  // 可见阶梯：中间价以上只计卖单，以下只计买单。名义金额用该档价格。
  function restingSplit(rows, midPrice) {
    const out = emptyRest();
    if (!rows || !(midPrice > 0)) return out;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row) continue;
      const price = tickToPrice(row.tick);
      if (!(price > 0)) continue;
      if (price > midPrice) addRest(out, 'ask', row.ask, price);
      else if (price < midPrice) addRest(out, 'bid', row.bid, price);
      else {
        addRest(out, 'ask', row.ask, price);
        addRest(out, 'bid', row.bid, price);
      }
    }
    return out;
  }
  function bookResting(book) {
    const out = emptyRest();
    if (!book) return out;
    if (book.asks) for (const [tick, qty] of book.asks) addRest(out, 'ask', qty, tickToPrice(tick));
    if (book.bids) for (const [tick, qty] of book.bids) addRest(out, 'bid', qty, tickToPrice(tick));
    return out;
  }
  function restingBalance(bidBtc, askBtc) {
    const bid = bidBtc > 0 ? bidBtc : 0;
    const ask = askBtc > 0 ? askBtc : 0;
    const sum = bid + ask;
    return {
      diff: bid - ask,
      ratio: ask > 0 ? bid / ask : null,
      bidShare: sum > 0 ? bid / sum : 0.5
    };
  }
  function groupTicks(group) {
    const g = Math.round(Number(group) / TICK);
    return g >= 1 ? g : 1;
  }
  function bidBucket(tick, g) {
    if (g <= 1) return tick;
    return Math.floor(tick / g) * g;
  }
  function askBucket(tick, g) {
    if (g <= 1) return tick;
    if (tick % g === 0) return tick;
    return (Math.floor(tick / g) + 1) * g;
  }

  function createBook() {
    return {
      bids: new Map(),
      asks: new Map(),
      lastUpdateId: null,
      prevU: null,
      synced: false,
      hasSnapshot: false,
      partial: false,
      buffer: [],
      reason: 'init'
    };
  }
  function addLevel(map, price, qty) {
    const tick = toTick(price);
    if (tick == null) return;
    const q = Number(qty);
    if (!(q > 0) || !Number.isFinite(q)) map.delete(tick);
    else map.set(tick, q);
  }
  function loadSide(map, rows) {
    if (!Array.isArray(rows)) return;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.length < 2) continue;
      addLevel(map, row[0], row[1]);
    }
  }
  function trimBuffer(book) {
    const extra = book.buffer.length - 5000;
    if (extra > 0) book.buffer.splice(0, extra);
  }
  function applyEvent(book, ev) {
    loadSide(book.bids, ev.b);
    loadSide(book.asks, ev.a);
    book.prevU = ev.u;
    book.lastUpdateId = ev.u;
    book.synced = true;
    book.reason = 'live';
  }
  function drain(book) {
    const buf = book.buffer;
    book.buffer = [];
    let started = false;
    let applied = 0;
    for (let i = 0; i < buf.length; i++) {
      const ev = buf[i];
      if (!started) {
        if (ev.u < book.lastUpdateId) continue;
        const overlap = ev.U <= book.lastUpdateId && ev.u >= book.lastUpdateId;
        const chained = ev.pu != null && ev.pu === book.lastUpdateId;
        if (overlap || chained) {
          applyEvent(book, ev);
          started = true;
          applied++;
        } else {
          book.buffer = buf.slice(i);
          book.synced = false;
          book.hasSnapshot = false;
          book.reason = 'bridge';
          return { action: 'resync', reason: 'bridge', applied: applied };
        }
      } else if (ev.pu !== book.prevU) {
        book.buffer = buf.slice(i);
        book.synced = false;
        book.hasSnapshot = false;
        book.reason = 'pu';
        return { action: 'resync', reason: 'pu', applied: applied };
      } else {
        applyEvent(book, ev);
        applied++;
      }
    }
    if (!started) return { action: 'wait', reason: 'wait', applied: 0 };
    return { action: 'synced', reason: 'synced', applied: applied };
  }
  function parseDepthMessage(raw) {
    const m0 = parseRaw(raw);
    if (!m0 || typeof m0 !== 'object') return null;
    const m = m0.data && typeof m0.data === 'object' && (m0.data.e || m0.data.U != null) ? m0.data : m0;
    if (m.e && m.e !== 'depthUpdate') return null;
    const U = idOf(m.U);
    const u = idOf(m.u);
    if (U == null || u == null) return null;
    const pu = m.pu == null || m.pu === '' ? null : idOf(m.pu);
    if (m.pu != null && m.pu !== '' && pu == null) return null;
    if (m.s && String(m.s).toUpperCase() !== SYMBOL) return null;
    return {
      U: U,
      u: u,
      pu: pu,
      b: Array.isArray(m.b) ? m.b : [],
      a: Array.isArray(m.a) ? m.a : [],
      E: Number(m.E) || 0
    };
  }
  function pushDepth(book, event) {
    const ev = event && typeof event.U === 'bigint' && typeof event.u === 'bigint' && Array.isArray(event.b)
      ? event
      : parseDepthMessage(event);
    if (!ev) return { action: 'ignore', reason: 'parse', applied: 0 };
    if (!book.hasSnapshot) {
      book.buffer.push(ev);
      trimBuffer(book);
      return { action: 'buffer', reason: book.reason, applied: 0 };
    }
    if (!book.synced) {
      book.buffer.push(ev);
      trimBuffer(book);
      return drain(book);
    }
    if (ev.pu !== book.prevU) {
      book.buffer.push(ev);
      trimBuffer(book);
      book.synced = false;
      book.hasSnapshot = false;
      book.reason = 'pu';
      return { action: 'resync', reason: 'pu', applied: 0 };
    }
    applyEvent(book, ev);
    return { action: 'apply', reason: 'live', applied: 1 };
  }
  function parseSnapshot(raw) {
    const body = parseRaw(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: '快照不是对象', lastUpdateId: null, bids: [], asks: [] };
    if (body.lastUpdateId == null && body.msg) return { error: String(body.msg), lastUpdateId: null, bids: [], asks: [] };
    const id = idOf(body.lastUpdateId);
    if (id == null) return { error: '快照没有 lastUpdateId', lastUpdateId: null, bids: [], asks: [] };
    if (!Array.isArray(body.bids) || !Array.isArray(body.asks)) return { error: '快照没有买卖盘', lastUpdateId: null, bids: [], asks: [] };
    return { error: '', lastUpdateId: id, bids: body.bids, asks: body.asks };
  }
  function applySnapshot(book, snap) {
    const id = snap ? idOf(snap.lastUpdateId) : null;
    if (id == null) return { action: 'resync', reason: 'snapshot', applied: 0 };
    book.bids = new Map();
    book.asks = new Map();
    loadSide(book.bids, snap.bids);
    loadSide(book.asks, snap.asks);
    book.lastUpdateId = id;
    book.prevU = null;
    book.synced = false;
    book.hasSnapshot = true;
    book.partial = false;
    book.reason = 'snapshot';
    return drain(book);
  }
  function bookFromLevels(bids, asks) {
    const book = createBook();
    loadSide(book.bids, bids);
    loadSide(book.asks, asks);
    book.partial = true;
    book.reason = 'partial';
    return book;
  }
  function bookTouch(book) {
    if (!book) return null;
    let bid = null;
    let ask = null;
    for (const t of book.bids.keys()) if (bid == null || t > bid) bid = t;
    for (const t of book.asks.keys()) if (ask == null || t < ask) ask = t;
    if (bid == null || ask == null) return null;
    return {
      bidTick: bid,
      askTick: ask,
      bidQty: book.bids.get(bid) || 0,
      askQty: book.asks.get(ask) || 0,
      spreadTicks: ask - bid
    };
  }
  function aggregate(map, g, side) {
    const out = new Map();
    for (const [tick, qty] of map) {
      if (!(qty > 0)) continue;
      const b = side === 'ask' ? askBucket(tick, g) : bidBucket(tick, g);
      out.set(b, (out.get(b) || 0) + qty);
    }
    return out;
  }
  function buildLadder(book, group, eachSide) {
    const g = groupTicks(group);
    let sides = eachSide | 0;
    if (!(sides >= 1)) sides = 20;
    if (sides > 40) sides = 40;
    const touch = bookTouch(book);
    if (!touch) return null;
    const bidB = bidBucket(touch.bidTick, g);
    const askB = askBucket(touch.askTick, g);
    let anchor = Math.round(((bidB + askB) / 2) / g) * g;
    const span = sides * g;
    if (askB > anchor + span) anchor += Math.ceil((askB - (anchor + span)) / g) * g;
    if (bidB < anchor - span) anchor -= Math.ceil(((anchor - span) - bidB) / g) * g;
    if (askB - bidB > span * 2) anchor = Math.round(((bidB + askB) / 2) / g) * g;
    const bids = aggregate(book.bids, g, 'bid');
    const asks = aggregate(book.asks, g, 'ask');
    const rows = [];
    for (let i = sides; i >= -sides; i--) {
      const tick = anchor + i * g;
      rows.push({
        tick: tick,
        bid: bids.get(tick) || 0,
        ask: asks.get(tick) || 0,
        bestBid: tick === bidB,
        bestAsk: tick === askB
      });
    }
    return {
      rows: rows,
      groupTicks: g,
      eachSide: sides,
      anchor: anchor,
      bestBidTick: touch.bidTick,
      bestAskTick: touch.askTick,
      bestBidQty: touch.bidQty,
      bestAskQty: touch.askQty,
      bestBidBucket: bidB,
      bestAskBucket: askB,
      spreadTicks: touch.spreadTicks,
      midTick: (touch.bidTick + touch.askTick) / 2
    };
  }
  function buildRangeLadder(book, group, priceHi, priceLo) {
    const g = groupTicks(group);
    const touch = bookTouch(book);
    if (!touch || !(priceHi > priceLo)) return null;
    const hiTick = Math.ceil(Math.round(priceHi / TICK) / g) * g;
    const loTick = Math.floor(Math.round(priceLo / TICK) / g) * g;
    let top = hiTick;
    let bot = loTick;
    const maxRows = 140;
    if (top < bot) return null;
    if ((top - bot) / g + 1 > maxRows) {
      const mid = Math.round(((touch.bidTick + touch.askTick) / 2) / g) * g;
      const half = Math.floor(maxRows / 2) * g;
      top = mid + half;
      bot = mid - half;
    }
    const bidB = bidBucket(touch.bidTick, g);
    const askB = askBucket(touch.askTick, g);
    const bids = aggregate(book.bids, g, 'bid');
    const asks = aggregate(book.asks, g, 'ask');
    const rows = [];
    for (let tick = top; tick >= bot; tick -= g) {
      rows.push({
        tick: tick,
        bid: bids.get(tick) || 0,
        ask: asks.get(tick) || 0,
        bestBid: tick === bidB,
        bestAsk: tick === askB
      });
    }
    return {
      rows: rows,
      groupTicks: g,
      bestBidTick: touch.bidTick,
      bestAskTick: touch.askTick,
      bestBidQty: touch.bidQty,
      bestAskQty: touch.askQty,
      bestBidBucket: bidB,
      bestAskBucket: askB,
      spreadTicks: touch.spreadTicks,
      midTick: (touch.bidTick + touch.askTick) / 2
    };
  }

  function parseAggTrade(raw) {
    let m = parseRaw(raw);
    if (!m || typeof m !== 'object') return null;
    if (m.data && typeof m.data === 'object' && m.data.e) m = m.data;
    if (m.e !== 'aggTrade') return null;
    if (m.s && String(m.s).toUpperCase() !== SYMBOL) return null;
    const price = Number(m.p);
    const qty = Number(m.q);
    if (!(price > 0) || !(qty > 0)) return null;
    if (m.m !== true && m.m !== false) return null;
    return { price: price, qty: qty, side: m.m ? 'sell' : 'buy', time: Number(m.T) || Number(m.E) || 0, id: m.a == null ? '' : String(m.a) };
  }
  function createTape(windowMs) {
    return { windowMs: windowMs > 0 ? windowMs : TAPE_MS, prints: [] };
  }
  function pruneTape(tape, now) {
    const cut = now - tape.windowMs;
    let i = 0;
    while (i < tape.prints.length && tape.prints[i].t < cut) i++;
    if (i) tape.prints.splice(0, i);
  }
  function pushTrade(tape, trade, now) {
    if (!trade || (trade.side !== 'buy' && trade.side !== 'sell') || !(trade.qty > 0)) return null;
    const tick = trade.tick != null ? trade.tick : toTick(trade.price);
    if (tick == null) return null;
    const row = { t: trade.t || now, tick: tick, qty: trade.qty, side: trade.side };
    tape.prints.push(row);
    pruneTape(tape, now);
    return row;
  }
  function tapeSummary(tape, now) {
    pruneTape(tape, now);
    let buyQty = 0, sellQty = 0, buyN = 0, sellN = 0;
    for (let i = 0; i < tape.prints.length; i++) {
      const p = tape.prints[i];
      if (p.side === 'buy') { buyQty += p.qty; buyN++; }
      else { sellQty += p.qty; sellN++; }
    }
    return { buyQty: buyQty, sellQty: sellQty, buyN: buyN, sellN: sellN };
  }
  function tapeByBucket(tape, group, now) {
    pruneTape(tape, now);
    const g = groupTicks(group);
    const map = new Map();
    for (let i = 0; i < tape.prints.length; i++) {
      const p = tape.prints[i];
      const side = p.side === 'buy' ? 'ask' : 'bid';
      const bucket = side === 'ask' ? askBucket(p.tick, g) : bidBucket(p.tick, g);
      const key = side + ':' + bucket;
      let row = map.get(key);
      if (!row) map.set(key, row = { qty: 0, n: 0 });
      row.qty += p.qty;
      row.n += 1;
    }
    return map;
  }

  function createAbsorb() {
    return { levels: new Map(), restHist: new Map() };
  }
  function resetAbsorb(abs) {
    abs.levels.clear();
    abs.restHist.clear();
  }
  function levelKey(side, bucket) { return side + ':' + bucket; }
  function remember(abs, side, bucket, qty, now) {
    const key = levelKey(side, bucket);
    let hist = abs.restHist.get(key);
    if (!hist) abs.restHist.set(key, hist = []);
    const last = hist.length ? hist[hist.length - 1] : null;
    if (!last || last.qty !== qty || now - last.t >= 400) hist.push({ t: now, qty: qty });
    const cut = now - 8000;
    while (hist.length && hist[0].t < cut) hist.shift();
  }
  function seenRecently(abs, side, bucket, now, current) {
    const hist = abs.restHist.get(levelKey(side, bucket)) || [];
    let m = current > 0 ? current : 0;
    const cut = now - SEEN_LOOKBACK_MS;
    for (let i = 0; i < hist.length; i++) if (hist[i].t >= cut && hist[i].qty > m) m = hist[i].qty;
    return m;
  }
  function sideQty(book, side, bucket, g) {
    if (!book) return 0;
    const src = side === 'ask' ? book.asks : book.bids;
    let sum = 0;
    for (const [tick, qty] of src) {
      if (!(qty > 0)) continue;
      const b = side === 'ask' ? askBucket(tick, g) : bidBucket(tick, g);
      if (b === bucket) sum += qty;
    }
    return sum;
  }
  function updateResting(ep, resting) {
    const q = resting > 0 ? resting : 0;
    if (q > ep.seenRest) ep.seenRest = q;
    if (q > ep.peakRest) ep.peakRest = q;
    if (q < ep.troughRest) ep.troughRest = q;
    const peak = ep.peakRest;
    if (!ep.armed && peak >= MIN_LEVEL && peak - q >= peak * 0.4 && peak - q >= 0.01) {
      ep.armed = true;
      ep.troughRest = q;
    }
    if (ep.armed) {
      if (q < ep.troughRest) ep.troughRest = q;
      const drop = ep.peakRest - ep.troughRest;
      const recovered = q - ep.troughRest;
      if (drop >= 0.01 && recovered >= drop * 0.5 && q >= ep.peakRest * 0.4 && q > ep.troughRest) {
        ep.refills += 1;
        ep.armed = false;
        ep.peakRest = q;
        ep.troughRest = q;
      }
    }
    ep.lastRest = q;
  }
  function absorbView(ep, now) {
    if (!ep) return null;
    if (now - ep.lastTradeTs > ABSORB_IDLE_MS) return null;
    const refillText = ep.refills > 0 ? ('补单 ' + ep.refills + 'x') : '';
    const absorbed = ep.aggQty > ep.seenRest + 1e-9 && ep.seenRest >= MIN_LEVEL && ep.aggQty >= MIN_AGG;
    if (!absorbed && !refillText) return null;
    return {
      absorbed: !!absorbed,
      refills: ep.refills,
      aggQty: ep.aggQty,
      seenRest: ep.seenRest,
      label: absorbed ? '大单吸收' : '',
      refillText: refillText
    };
  }
  function absorbOnTrade(abs, trade, book, group, now) {
    if (!trade || (trade.side !== 'buy' && trade.side !== 'sell') || !(trade.qty > 0)) return null;
    const tick = trade.tick != null ? trade.tick : toTick(trade.price);
    if (tick == null) return null;
    const g = groupTicks(group);
    const side = trade.side === 'buy' ? 'ask' : 'bid';
    const bucket = side === 'ask' ? askBucket(tick, g) : bidBucket(tick, g);
    const rest = sideQty(book, side, bucket, g);
    const key = levelKey(side, bucket);
    let ep = abs.levels.get(key);
    if (!ep || now - ep.lastTradeTs > ABSORB_IDLE_MS) {
      const seen = seenRecently(abs, side, bucket, now, rest);
      ep = {
        side: side,
        bucket: bucket,
        seenRest: Math.max(seen, rest),
        peakRest: Math.max(seen, rest),
        troughRest: rest,
        lastRest: rest,
        armed: false,
        refills: 0,
        aggQty: 0,
        aggN: 0,
        lastTradeTs: now
      };
      abs.levels.set(key, ep);
      if (rest < ep.peakRest) updateResting(ep, rest);
    }
    ep.aggQty += trade.qty;
    ep.aggN += 1;
    ep.lastTradeTs = now;
    if (rest > ep.seenRest) ep.seenRest = rest;
    if (rest > ep.peakRest) ep.peakRest = rest;
    return absorbView(ep, now);
  }
  function absorbOnBook(abs, book, group, now) {
    if (!book) return;
    const g = groupTicks(group);
    const touch = bookTouch(book);
    const bids = aggregate(book.bids, g, 'bid');
    const asks = aggregate(book.asks, g, 'ask');
    if (!touch) {
      for (const [key, ep] of abs.levels) if (now - ep.lastTradeTs > ABSORB_IDLE_MS) abs.levels.delete(key);
      return;
    }
    const bidB = bidBucket(touch.bidTick, g);
    const askB = askBucket(touch.askTick, g);
    const lo = bidB - 40 * g;
    const hi = askB + 40 * g;
    for (const [tick, qty] of bids) if (tick >= lo && tick <= bidB) remember(abs, 'bid', tick, qty, now);
    for (const [tick, qty] of asks) if (tick >= askB && tick <= hi) remember(abs, 'ask', tick, qty, now);
    for (const [key, ep] of abs.levels) {
      const qty = ep.side === 'ask' ? (asks.get(ep.bucket) || 0) : (bids.get(ep.bucket) || 0);
      remember(abs, ep.side, ep.bucket, qty, now);
      updateResting(ep, qty);
      const through = (ep.side === 'ask' && askB > ep.bucket) || (ep.side === 'bid' && bidB < ep.bucket);
      if (through || now - ep.lastTradeTs > ABSORB_IDLE_MS) abs.levels.delete(key);
    }
  }
  function absorbAt(abs, side, bucket, now) {
    return absorbView(abs.levels.get(levelKey(side, bucket)), now);
  }

  function tickStep(prev, next) {
    if (!prev || !next) return null;
    const up = next.askTick - prev.askTick;
    const down = prev.bidTick - next.bidTick;
    if (up > 0 && up >= down) return { ticks: up, dir: 'up', text: '+' + up + ' tick' };
    if (down > 0 && down > up) return { ticks: down, dir: 'down', text: '-' + down + ' tick' };
    return null;
  }
  function eaten(prev, next, tape, now, lookMs) {
    const out = [];
    if (!prev || !next) return out;
    const look = lookMs > 0 ? lookMs : 1500;
    const cut = now - look;
    const prints = tape && tape.prints ? tape.prints : [];
    function hit(side, tick) {
      for (let i = 0; i < prints.length; i++) {
        const p = prints[i];
        if (p.t < cut) continue;
        if (p.side === side && p.tick === tick && p.qty > 0) return true;
      }
      return false;
    }
    if (next.askTick > prev.askTick && prev.askQty > 0 && hit('buy', prev.askTick)) out.push({ side: 'ask', tick: prev.askTick, text: '吃光' });
    if (next.bidTick < prev.bidTick && prev.bidQty > 0 && hit('sell', prev.bidTick)) out.push({ side: 'bid', tick: prev.bidTick, text: '吃光' });
    return out;
  }
  function pushPrice(hist, sample, now) {
    if (!sample || sample.bidTick == null || sample.askTick == null) return hist;
    const last = hist.length ? hist[hist.length - 1] : null;
    if (last && now - last.t < 200 && last.bidTick === sample.bidTick && last.askTick === sample.askTick) return hist;
    hist.push({ t: now, bidTick: sample.bidTick, askTick: sample.askTick });
    const cut = now - 20000;
    while (hist.length > 1 && hist[0].t < cut) hist.shift();
    return hist;
  }
  function stuckThreshold(touchQty) {
    const q = Number(touchQty);
    const base = Number.isFinite(q) && q > 0 ? q : 0;
    return Math.max(0.5, base * 1.2);
  }
  function evaluateStuck(hist, tape, now, buyMin, sellMin, windowMs) {
    const empty = { stuck: false, side: '', text: '', sub: '', buy: 0, sell: 0, askUp: 0, bidDn: 0 };
    const win = windowMs > 0 ? windowMs : STUCK_MS;
    const cut = now - win;
    if (!hist || !hist.length) return empty;
    let then = null;
    for (let i = 0; i < hist.length; i++) {
      if (hist[i].t <= cut) then = hist[i];
      else break;
    }
    if (!then) {
      if (now - hist[0].t < win * 0.8) return empty;
      then = hist[0];
    }
    const cur = hist[hist.length - 1];
    const askUp = cur.askTick - then.askTick;
    const bidDn = then.bidTick - cur.bidTick;
    let buy = 0, sell = 0;
    const prints = tape && tape.prints ? tape.prints : [];
    for (let i = 0; i < prints.length; i++) {
      const p = prints[i];
      if (p.t < cut) continue;
      if (p.side === 'buy') buy += p.qty;
      else if (p.side === 'sell') sell += p.qty;
    }
    const buyStuck = buy + 1e-12 >= buyMin && askUp <= 0;
    const sellStuck = sell + 1e-12 >= sellMin && bidDn <= 0;
    let side = '';
    let sub = '';
    if (buyStuck && sellStuck) {
      side = buy >= sell ? 'buy' : 'sell';
      sub = '双向未走';
    } else if (buyStuck) {
      side = 'buy';
      sub = '主动买未上移';
    } else if (sellStuck) {
      side = 'sell';
      sub = '主动卖未下移';
    }
    return { stuck: side !== '', side: side, text: side ? '价格卡住' : '', sub: sub, buy: buy, sell: sell, askUp: askUp, bidDn: bidDn };
  }

  function parseKline(row) {
    if (!Array.isArray(row) || row.length < 6) return null;
    const openTime = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (!(openTime > 0) || !(open > 0) || !(high > 0) || !(low > 0) || !(close > 0)) return null;
    if (!(high + 1e-8 >= low) || high + 1e-8 < Math.max(open, close) || low - 1e-8 > Math.min(open, close)) return null;
    if (!(volume >= 0) || !Number.isFinite(volume)) return null;
    return { time: Math.floor(openTime / 1000), open: open, high: high, low: low, close: close, volume: volume };
  }
  function parseKlineResponse(raw) {
    const body = typeof raw === 'string' ? parseRaw(raw) : raw;
    if (!Array.isArray(body)) {
      const err = new Error(body && body.msg ? String(body.msg) : 'K线响应不是数组');
      err.code = body && body.code != null ? body.code : 'shape';
      throw err;
    }
    const bars = [];
    let skipped = 0;
    for (let i = 0; i < body.length; i++) {
      const bar = parseKline(body[i]);
      if (!bar) skipped++;
      else bars.push(bar);
    }
    bars.sort(function (a, b) { return a.time - b.time; });
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      if (out.length && out[out.length - 1].time === bars[i].time) out[out.length - 1] = bars[i];
      else out.push(bars[i]);
    }
    return { bars: out, skipped: skipped };
  }
  function parseKlineEvent(raw) {
    let m = parseRaw(raw);
    if (!m || typeof m !== 'object') return null;
    if (m.data && m.data.e) m = m.data;
    if (m.e !== 'kline' || !m.k) return null;
    if (m.s && String(m.s).toUpperCase() !== SYMBOL) return null;
    const k = m.k;
    const bar = parseKline([k.t, k.o, k.h, k.l, k.c, k.v]);
    if (!bar) return null;
    return { bar: bar, interval: String(k.i || ''), closed: k.x === true };
  }
  function upsertBar(bars, bar) {
    const next = bars.slice();
    if (!bar) return next;
    let i = -1;
    for (let n = 0; n < next.length; n++) if (next[n].time === bar.time) { i = n; break; }
    if (i >= 0) next[i] = bar;
    else if (!next.length || bar.time > next[next.length - 1].time) next.push(bar);
    else {
      next.push(bar);
      next.sort(function (a, b) { return a.time - b.time; });
    }
    if (next.length > 500) next.splice(0, next.length - 500);
    return next;
  }

  return {
    TICK: TICK, GROUPS: GROUPS, INTERVALS: INTERVALS, SYMBOL: SYMBOL,
    TAPE_MS: TAPE_MS, STUCK_MS: STUCK_MS, ABSORB_IDLE_MS: ABSORB_IDLE_MS,
    SEEN_LOOKBACK_MS: SEEN_LOOKBACK_MS, MIN_LEVEL: MIN_LEVEL, MIN_AGG: MIN_AGG,
    depthRestUrl: depthRestUrl, klineRestUrl: klineRestUrl, depthWsUrl: depthWsUrl,
    partialWsUrl: partialWsUrl, tradeWsUrl: tradeWsUrl, klineWsUrl: klineWsUrl,
    backoffMs: backoffMs, rowsEachSide: rowsEachSide, clampBox: clampBox, matchGroup: matchGroup, matchInterval: matchInterval,
    autoGroup: autoGroup, displayGroup: displayGroup, zoomRange: zoomRange, panRange: panRange,
    yFromPrice: yFromPrice, priceFromY: priceFromY, alignedY: alignedY, buildRangeLadder: buildRangeLadder,
    toTick: toTick, fmtTick: fmtTick, tickToPrice: tickToPrice, fmtQty: fmtQty, fmtNotional: fmtNotional, groupTicks: groupTicks,
    restingSplit: restingSplit, bookResting: bookResting, restingBalance: restingBalance,
    bidBucket: bidBucket, askBucket: askBucket,
    createBook: createBook, parseDepthMessage: parseDepthMessage, pushDepth: pushDepth,
    parseSnapshot: parseSnapshot, applySnapshot: applySnapshot, bookFromLevels: bookFromLevels, bookTouch: bookTouch,
    buildLadder: buildLadder,
    parseAggTrade: parseAggTrade, createTape: createTape, pushTrade: pushTrade, tapeSummary: tapeSummary, tapeByBucket: tapeByBucket,
    createAbsorb: createAbsorb, resetAbsorb: resetAbsorb, absorbOnTrade: absorbOnTrade, absorbOnBook: absorbOnBook, absorbAt: absorbAt,
    tickStep: tickStep, eaten: eaten, pushPrice: pushPrice, stuckThreshold: stuckThreshold, evaluateStuck: evaluateStuck,
    parseKline: parseKline, parseKlineResponse: parseKlineResponse, parseKlineEvent: parseKlineEvent, upsertBar: upsertBar
  };
});
