'use strict';
/**
 * 合约/现货 CVD 和强平样本的纯计算。不发请求。
 * 合约 K 线：https://fapi.binance.com/fapi/v1/klines
 * 现货 K 线：https://api.binance.com/api/v3/klines ，不行再用 https://data-api.binance.vision/api/v3/klines
 * 实时：wss://fstream.binance.com/market/ws/btcusdt@kline_<tf>
 *       wss://stream.binance.com:9443/ws/btcusdt@kline_<tf>
 * 强平：wss://fstream.binance.com/market/ws/btcusdt@forceOrder
 * 2026-04-14 起每个品种约 1000ms 只推送最大的一笔，不是全部爆仓。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.FLOW = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TFS = [
    { id: '1m', label: '1分', sec: 60 },
    { id: '5m', label: '5分', sec: 300 },
    { id: '15m', label: '15分', sec: 900 },
    { id: '1h', label: '1时', sec: 3600 },
    { id: '4h', label: '4时', sec: 14400 }
  ];
  const PERP_REST = 'https://fapi.binance.com/fapi/v1/klines';
  const SPOT_REST = 'https://api.binance.com/api/v3/klines';
  const SPOT_VISION = 'https://data-api.binance.vision/api/v3/klines';
  const PERP_WS = 'wss://fstream.binance.com/market/ws';
  const SPOT_WS = 'wss://stream.binance.com:9443/ws';
  const LIQ_WS = 'wss://fstream.binance.com/market/ws/btcusdt@forceOrder';
  const LIQ_CAP = 2000;
  const CZ_PROXY = 'https://coinalyze-proxy.ooichengfang.workers.dev';
  const CZ_INTERVAL = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1hour', '4h': '4hour' };
  const CZ_BARS = 1800;

  function tfById(id) {
    for (let i = 0; i < TFS.length; i++) if (TFS[i].id === id) return TFS[i];
    return TFS[1];
  }
  function alignTime(time, sec) {
    const t = Number(time);
    if (!(t > 0) || !(sec > 0)) return null;
    const secTime = t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
    return secTime - (secTime % sec);
  }
  function klineUrl(base, interval, limit, endTime) {
    let url = base + '?symbol=BTCUSDT&interval=' + interval + '&limit=' + (limit || 500);
    if (endTime != null && endTime !== '') url += '&endTime=' + Math.floor(Number(endTime));
    return url;
  }
  function perpKlineUrl(interval, limit, endTime) { return klineUrl(PERP_REST, interval, limit, endTime); }
  function spotKlineUrl(interval, limit, endTime) { return klineUrl(SPOT_REST, interval, limit, endTime); }
  function spotVisionUrl(interval, limit, endTime) { return klineUrl(SPOT_VISION, interval, limit, endTime); }
  function perpWs(interval) { return PERP_WS + '/btcusdt@kline_' + interval; }
  function spotWs(interval) { return SPOT_WS + '/btcusdt@kline_' + interval; }
  function coinalyzeUrl(tfId, from, to, usd) {
    const interval = CZ_INTERVAL[tfId] || '5min';
    let url = CZ_PROXY + '/v1/liquidation-history?symbols=BTCUSDT_PERP.A&interval=' + interval
      + '&from=' + Math.floor(Number(from)) + '&to=' + Math.floor(Number(to));
    if (usd) url += '&convert_to_usd=true';
    return url;
  }
  function coinalyzeFrom(now, sec) {
    const bars = sec > 0 ? Math.min(CZ_BARS, Math.ceil(2000)) : CZ_BARS;
    return Math.floor(now) - bars * (sec > 0 ? sec : 300);
  }

  function asBody(raw) {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) { return { msg: '不是 JSON' }; }
  }
  function parseKline(row) {
    if (!Array.isArray(row) || row.length < 10) return null;
    const time = alignTime(row[0], 1);
    const open = Number(row[1]), high = Number(row[2]), low = Number(row[3]), close = Number(row[4]);
    const volume = Number(row[5]), quote = Number(row[7]), buy = Number(row[9]);
    if (!(time > 0) || !(open > 0) || !(high >= low) || !(close > 0) || !(volume >= 0)) return null;
    const buyVol = buy > 0 ? Math.min(volume, buy) : 0;
    return {
      time: time, open: open, high: high, low: low, close: close,
      volume: volume, buy: buyVol, sell: Math.max(0, volume - buyVol),
      quote: quote > 0 ? quote : 0
    };
  }
  function parseKlines(raw) {
    const body = asBody(raw);
    if (!Array.isArray(body)) return { error: body && body.msg ? String(body.msg) : 'K线不是数组', bars: [] };
    const bars = [];
    for (let i = 0; i < body.length; i++) {
      const bar = parseKline(body[i]);
      if (bar) bars.push(bar);
    }
    return { error: '', bars: bars };
  }
  function parseKlineEvent(raw, interval) {
    let m = asBody(raw);
    if (!m || typeof m !== 'object') return null;
    if (m.data && m.data.e) m = m.data;
    if (m.e !== 'kline' || !m.k) return null;
    if (m.s && String(m.s).toUpperCase() !== 'BTCUSDT') return null;
    const k = m.k;
    if (interval && k.i && k.i !== interval) return null;
    const bar = parseKline([k.t, k.o, k.h, k.l, k.c, k.v, k.T, k.q, k.n, k.V, k.Q]);
    if (!bar) return null;
    return { bar: bar, closed: k.x === true };
  }
  function barDelta(bar) {
    if (!bar) return 0;
    return (bar.buy > 0 ? bar.buy : 0) - (bar.sell > 0 ? bar.sell : 0);
  }
  function cvd(bars, anchorTime) {
    const out = [];
    let start = 0;
    if (anchorTime != null) {
      for (let i = 0; i < bars.length; i++) {
        if (bars[i].time >= anchorTime) { start = i; break; }
        if (i === bars.length - 1) start = bars.length;
      }
    }
    let cum = 0;
    for (let i = 0; i < bars.length; i++) {
      const delta = barDelta(bars[i]);
      if (i < start) out.push({ time: bars[i].time, delta: delta, value: null });
      else { cum += delta; out.push({ time: bars[i].time, delta: delta, value: cum }); }
    }
    return out;
  }
  function windowDelta(series, index, n) {
    if (!series || index < n || !series[index] || series[index].value == null || !series[index - n] || series[index - n].value == null) return null;
    return series[index].value - series[index - n].value;
  }
  function divergences(bars, series, look) {
    const n = look > 1 ? look : 20;
    const flags = new Array(bars.length).fill(null);
    let prevHigh = null;
    let prevLow = null;
    for (let i = n; i < bars.length; i++) {
      if (!series[i] || series[i].value == null) continue;
      let maxH = -Infinity;
      let minL = Infinity;
      for (let k = i - n; k < i; k++) {
        if (bars[k].high > maxH) maxH = bars[k].high;
        if (bars[k].low < minL) minL = bars[k].low;
      }
      const c = series[i].value;
      if (bars[i].high > maxH) {
        if (prevHigh && c < prevHigh.cvd) flags[i] = 'bear';
        prevHigh = { cvd: c, price: bars[i].high };
      }
      if (bars[i].low < minL) {
        if (prevLow && c > prevLow.cvd) flags[i] = flags[i] || 'bull';
        prevLow = { cvd: c, price: bars[i].low };
      }
    }
    return flags;
  }
  function leadFlag(perp, spot, index, n) {
    const pd = windowDelta(perp, index, n);
    const sd = windowDelta(spot, index, n);
    if (pd == null || sd == null) return null;
    if (pd > 0 && sd < 0 && pd >= Math.abs(sd)) return 'perp-up-spot-down';
    return null;
  }
  function parseForceOrder(raw) {
    let m = asBody(raw);
    if (!m || typeof m !== 'object') return null;
    if (m.data && typeof m.data === 'object' && (m.data.e === 'forceOrder' || m.data.o)) m = m.data;
    if (m.e && m.e !== 'forceOrder') return null;
    const o = m.o;
    if (!o || typeof o !== 'object') return null;
    if (o.s && String(o.s).toUpperCase() !== 'BTCUSDT') return null;
    const sideRaw = String(o.S || '').toUpperCase();
    if (sideRaw !== 'SELL' && sideRaw !== 'BUY') return null;
    const z = Number(o.z);
    const ap = Number(o.ap);
    if (!(z > 0) || !(ap > 0)) return null;
    const t = Number(o.T) || Number(m.E) || 0;
    if (!(t > 0)) return null;
    return { t: t, side: sideRaw === 'SELL' ? 'long' : 'short', price: ap, qty: z, usd: z * ap };
  }
  function rememberLiq(events, liq) {
    const list = Array.isArray(events) ? events.slice() : [];
    if (!liq) return list.slice(-LIQ_CAP);
    const same = list.length && list[list.length - 1].t === liq.t && list[list.length - 1].side === liq.side
      && list[list.length - 1].qty === liq.qty && list[list.length - 1].price === liq.price;
    if (!same) list.push(liq);
    if (list.length > LIQ_CAP) list.splice(0, list.length - LIQ_CAP);
    return list;
  }
  function parseCoinalyze(raw) {
    const body = asBody(raw);
    const row = Array.isArray(body) ? body[0] : null;
    if (!row || !Array.isArray(row.history)) {
      const msg = body && !Array.isArray(body) && (body.message || body.msg) ? String(body.message || body.msg) : '爆仓历史不是数组';
      return { error: msg, rows: [] };
    }
    const rows = [];
    for (let i = 0; i < row.history.length; i++) {
      const h = row.history[i];
      const time = Number(h && h.t);
      if (!(time > 0)) continue;
      rows.push({ time: time, long: Number(h.l) > 0 ? Number(h.l) : 0, short: Number(h.s) > 0 ? Number(h.s) : 0 });
    }
    rows.sort(function (a, b) { return a.time - b.time; });
    return { error: '', rows: rows };
  }
  function mergeCoinalyze(btcRows, usdRows, sec) {
    const usd = new Map();
    for (let i = 0; i < (usdRows || []).length; i++) usd.set(alignTime(usdRows[i].time, sec) || usdRows[i].time, usdRows[i]);
    const out = [];
    for (let i = 0; i < btcRows.length; i++) {
      const time = alignTime(btcRows[i].time, sec) || btcRows[i].time;
      const u = usd.get(time);
      out.push({
        time: time,
        longBtc: btcRows[i].long,
        shortBtc: btcRows[i].short,
        longUsd: u ? u.long : 0,
        shortUsd: u ? u.short : 0
      });
    }
    return out;
  }
  function mergeHist(prev, next) {
    const map = new Map();
    const all = (prev || []).concat(next || []);
    for (let i = 0; i < all.length; i++) map.set(all[i].time, all[i]);
    return Array.from(map.values()).sort(function (a, b) { return a.time - b.time; });
  }
  function alignHist(rows, barTimes) {
    const map = new Map();
    for (let i = 0; i < rows.length; i++) map.set(rows[i].time, rows[i]);
    return barTimes.map(function (t) {
      const r = map.get(t);
      return r ? { time: t, longBtc: r.longBtc, shortBtc: r.shortBtc, longUsd: r.longUsd, shortUsd: r.shortUsd }
        : { time: t, longBtc: 0, shortBtc: 0, longUsd: 0, shortUsd: 0 };
    });
  }
  function bucketLiqs(events, barTimes, sec) {
    const map = new Map();
    for (let i = 0; i < barTimes.length; i++) {
      map.set(barTimes[i], { time: barTimes[i], longBtc: 0, shortBtc: 0, longUsd: 0, shortUsd: 0 });
    }
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const secTime = e.t > 1e12 ? Math.floor(e.t / 1000) : Math.floor(e.t);
      const bucket = secTime - (secTime % sec);
      const row = map.get(bucket);
      if (!row) continue;
      if (e.side === 'long') { row.longBtc += e.qty; row.longUsd += e.usd; }
      else { row.shortBtc += e.qty; row.shortUsd += e.usd; }
    }
    return barTimes.map(function (t) { return map.get(t); });
  }
  function summary(bars, perp, spot, liqRows, n) {
    const tail = n > 0 ? n : 12;
    const i = bars.length - 1;
    const from = Math.max(0, bars.length - tail);
    let longBtc = 0, shortBtc = 0, longUsd = 0, shortUsd = 0;
    for (let k = from; k < liqRows.length; k++) {
      longBtc += liqRows[k].longBtc;
      shortBtc += liqRows[k].shortBtc;
      longUsd += liqRows[k].longUsd;
      shortUsd += liqRows[k].shortUsd;
    }
    return {
      perp: windowDelta(perp, i, Math.min(tail, i)),
      spot: windowDelta(spot, i, Math.min(tail, i)),
      longBtc: longBtc, shortBtc: shortBtc, longUsd: longUsd, shortUsd: shortUsd,
      lead: leadFlag(perp, spot, i, Math.min(20, i))
    };
  }
  function sampleBars(count, sec, now) {
    const n = count > 30 ? count : 160;
    const step = sec > 0 ? sec : 300;
    const end = alignTime(now || 1_700_000_000, step);
    const bars = [];
    const spot = [];
    let price = 43000;
    for (let i = 0; i < n; i++) {
      const up = i < n - 25 || (i >= n - 15 && i < n - 8);
      const dp = up ? 12 : -10;
      price = Math.max(1000, price + dp);
      const volume = 80 + (i % 7) * 6;
      const buy = up ? volume * 0.7 : volume * 0.35;
      const time = end - (n - 1 - i) * step;
      const bar = {
        time: time, open: price - dp, high: price + 6, low: price - 8, close: price,
        volume: volume, buy: buy, sell: volume - buy, quote: volume * price
      };
      bar.high = Math.max(bar.high, bar.open, bar.close);
      bar.low = Math.min(bar.low, bar.open, bar.close);
      bars.push(bar);
      const spotBuy = i >= n - 20 ? volume * 0.3 : buy;
      spot.push({
        time: time, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
        volume: volume, buy: spotBuy, sell: volume - spotBuy, quote: bar.quote
      });
    }
    const hi = n - 16;
    bars[hi].high = Math.max.apply(null, bars.slice(hi - 20, hi).map(function (b) { return b.high; })) + 30;
    bars[hi].close = bars[hi].high - 2;
    bars[hi].buy = bars[hi].volume * 0.2;
    bars[hi].sell = bars[hi].volume - bars[hi].buy;
    return { perp: bars, spot: spot };
  }
  function sampleLiqs(bars) {
    const out = [];
    for (let i = 10; i < bars.length; i += 17) {
      const b = bars[i];
      out.push({ t: b.time * 1000 + 1000, side: i % 34 === 10 ? 'long' : 'short', price: b.low, qty: 1.2 + (i % 5), usd: (1.2 + (i % 5)) * b.low });
      out.push({ t: b.time * 1000 + 2000, side: 'short', price: b.high, qty: 0.4, usd: 0.4 * b.high });
    }
    return out;
  }

  return {
    TFS: TFS, LIQ_WS: LIQ_WS, LIQ_CAP: LIQ_CAP, CZ_BARS: CZ_BARS,
    tfById: tfById, alignTime: alignTime,
    perpKlineUrl: perpKlineUrl, spotKlineUrl: spotKlineUrl, spotVisionUrl: spotVisionUrl,
    perpWs: perpWs, spotWs: spotWs, coinalyzeUrl: coinalyzeUrl, coinalyzeFrom: coinalyzeFrom,
    parseKline: parseKline, parseKlines: parseKlines, parseKlineEvent: parseKlineEvent,
    barDelta: barDelta, cvd: cvd, windowDelta: windowDelta, divergences: divergences, leadFlag: leadFlag,
    parseForceOrder: parseForceOrder, rememberLiq: rememberLiq, bucketLiqs: bucketLiqs,
    parseCoinalyze: parseCoinalyze, mergeCoinalyze: mergeCoinalyze, mergeHist: mergeHist, alignHist: alignHist,
    summary: summary,
    sampleBars: sampleBars, sampleLiqs: sampleLiqs
  };
});
