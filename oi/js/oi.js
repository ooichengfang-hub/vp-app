'use strict';
/**
 * BTCUSDT 持仓量、成交量和价格的纯计算。不发请求。
 * K 线：GET https://fapi.binance.com/fapi/v1/klines
 * 持仓历史：GET https://fapi.binance.com/futures/data/openInterestHist
 * 实时持仓：GET https://fapi.binance.com/fapi/v1/openInterest
 * 实时 K 线：wss://fstream.binance.com/market/ws/btcusdt@kline_<interval>
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.OI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const REST = 'https://fapi.binance.com';
  const WS = 'wss://fstream.binance.com/market/ws';
  const TFS = [
    { id: '5m', label: '5分', sec: 300 },
    { id: '15m', label: '15分', sec: 900 },
    { id: '30m', label: '30分', sec: 1800 },
    { id: '1h', label: '1时', sec: 3600 },
    { id: '4h', label: '4时', sec: 14400 },
    { id: '1d', label: '1日', sec: 86400 }
  ];
  const KINDS = {
    'new-long': '新多进场',
    'short-cover': '空头回补',
    'new-short': '新空进场',
    'long-close': '多头平仓',
    flat: '持平'
  };
  const KIND_NOTE = {
    'new-long': '多头趋势加强',
    'short-cover': '上涨偏弱',
    'new-short': '空头趋势加强',
    'long-close': '下跌可能衰竭',
    flat: '持仓变化太小'
  };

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
  function pagesFor(sec) {
    const bars = Math.ceil(30 * 86400 / sec);
    return Math.max(1, Math.min(10, Math.ceil(bars / 500)));
  }
  function klineUrl(interval, limit, endTime) {
    let url = REST + '/fapi/v1/klines?symbol=BTCUSDT&interval=' + interval + '&limit=' + (limit || 500);
    if (endTime != null && endTime !== '') url += '&endTime=' + Math.floor(Number(endTime));
    return url;
  }
  function oiHistUrl(period, limit, endTime) {
    let url = REST + '/futures/data/openInterestHist?symbol=BTCUSDT&period=' + period + '&limit=' + (limit || 500);
    if (endTime != null && endTime !== '') url += '&endTime=' + Math.floor(Number(endTime));
    return url;
  }
  function oiUrl() { return REST + '/fapi/v1/openInterest?symbol=BTCUSDT'; }
  function premiumUrl() { return REST + '/fapi/v1/premiumIndex?symbol=BTCUSDT'; }
  function lsUrl(period) {
    return REST + '/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=' + period + '&limit=1';
  }
  function klineWs(interval) { return WS + '/btcusdt@kline_' + interval; }

  function asBody(raw) {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) { return { msg: '不是 JSON' }; }
  }
  function errorOf(body, fallback) {
    if (body && !Array.isArray(body) && body.msg) return String(body.msg);
    return fallback;
  }
  function parseKline(row) {
    if (!Array.isArray(row) || row.length < 10) return null;
    const time = alignTime(row[0], 1);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    const quote = Number(row[7]);
    const buy = Number(row[9]);
    if (!(time > 0) || !(open > 0) || !(high >= low) || !(close > 0) || !(volume >= 0)) return null;
    const buyVol = buy > 0 ? buy : 0;
    return {
      time: time, open: open, high: high, low: low, close: close,
      volume: volume, buy: Math.min(volume, buyVol), sell: Math.max(0, volume - (buy > 0 ? buy : 0)),
      quote: quote > 0 ? quote : 0
    };
  }
  function parseKlines(raw) {
    const body = asBody(raw);
    if (!Array.isArray(body)) return { error: errorOf(body, 'K线不是数组'), bars: [] };
    const bars = [];
    for (let i = 0; i < body.length; i++) {
      const bar = parseKline(body[i]);
      if (bar) bars.push(bar);
    }
    return { error: '', bars: bars };
  }
  function parseOiRow(row, sec) {
    if (!row || typeof row !== 'object') return null;
    const time = alignTime(row.timestamp, sec || 1);
    const btc = Number(row.sumOpenInterest);
    const usd = Number(row.sumOpenInterestValue);
    if (!(time > 0) || !(btc > 0)) return null;
    return { time: time, btc: btc, usd: usd > 0 ? usd : 0 };
  }
  function parseOiHist(raw, sec) {
    const body = asBody(raw);
    if (!Array.isArray(body)) return { error: errorOf(body, '持仓历史不是数组'), rows: [] };
    const rows = [];
    for (let i = 0; i < body.length; i++) {
      const row = parseOiRow(body[i], sec);
      if (row) rows.push(row);
    }
    return { error: '', rows: rows };
  }
  function parseOpenInterest(raw) {
    const body = asBody(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const btc = Number(body.openInterest);
    const time = alignTime(body.time, 1);
    if (!(btc > 0)) return null;
    return { btc: btc, time: time };
  }
  function parsePremium(raw) {
    const body = asBody(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const rate = Number(body.lastFundingRate);
    const mark = Number(body.markPrice);
    if (!Number.isFinite(rate)) return null;
    return { rate: rate, mark: mark > 0 ? mark : null, next: Number(body.nextFundingTime) || null };
  }
  function parseLongShort(raw) {
    const body = asBody(raw);
    const row = Array.isArray(body) ? body[body.length - 1] : body;
    if (!row || typeof row !== 'object') return null;
    const ratio = Number(row.longShortRatio);
    const longA = Number(row.longAccount);
    const shortA = Number(row.shortAccount);
    if (!(ratio > 0)) return null;
    return { ratio: ratio, long: longA > 0 ? longA : null, short: shortA > 0 ? shortA : null };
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
  function merge(klines, oiRows, sec) {
    const map = new Map();
    for (let i = 0; i < oiRows.length; i++) {
      const row = oiRows[i];
      const time = alignTime(row.time, sec);
      if (time != null) map.set(time, row);
    }
    const bars = [];
    let prev = null;
    const src = klines.slice().sort(function (a, b) { return a.time - b.time; });
    for (let i = 0; i < src.length; i++) {
      const k = src[i];
      const time = alignTime(k.time, sec);
      if (time == null) continue;
      const oi = map.get(time) || null;
      const oiBtc = oi ? oi.btc : null;
      const bar = {
        time: time, open: k.open, high: k.high, low: k.low, close: k.close,
        volume: k.volume, buy: k.buy, sell: k.sell, quote: k.quote,
        oiBtc: oiBtc, oiUsd: oi ? oi.usd : null,
        doi: oiBtc != null && prev != null ? oiBtc - prev : null
      };
      if (oiBtc != null) prev = oiBtc;
      bars.push(bar);
    }
    return bars;
  }
  function volumeDelta(volume, prevVolume) {
    if (!Number.isFinite(volume) || prevVolume == null || !Number.isFinite(prevVolume)) return { diff: null, pct: null };
    const diff = volume - prevVolume;
    return { diff: diff, pct: prevVolume > 0 ? diff / prevVolume : null };
  }
  function formatDelta(label, diff, pct, unit) {
    if (diff == null || !Number.isFinite(diff)) return label + ' —';
    const pctText = pct == null || !Number.isFinite(pct) ? '' : ' (' + (pct > 0 ? '+' : '') + (pct * 100).toFixed(2) + '%)';
    return label + ' ' + (diff > 0 ? '+' : '') + diff.toFixed(2) + (unit ? ' ' + unit : '') + pctText;
  }
  function regress(values) {
    const n = values.length;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    for (let i = 0; i < n; i++) {
      const y = Number(values[i]);
      sumX += i;
      sumY += y;
      sumXX += i * i;
      sumXY += i * y;
    }
    const den = n * sumXX - sumX * sumX;
    const slope = den === 0 ? 0 : (n * sumXY - sumX * sumY) / den;
    const mean = n ? sumY / n : 0;
    const intercept = n ? (sumY - slope * sumX) / n : 0;
    let ssTot = 0;
    let ssRes = 0;
    for (let i = 0; i < n; i++) {
      const y = Number(values[i]);
      const fit = intercept + slope * i;
      ssTot += (y - mean) * (y - mean);
      ssRes += (y - fit) * (y - fit);
    }
    const r2 = ssTot <= 1e-12 ? 1 : Math.max(0, Math.min(1, 1 - ssRes / ssTot));
    return { slope: slope, intercept: intercept, mean: mean, r2: r2 };
  }
  function strengthOf(r2) {
    if (r2 >= 0.5) return '明显';
    if (r2 >= 0.2) return '一般';
    return '杂乱';
  }
  function sideDir(slopePct, threshold) {
    if (slopePct >= threshold) return '上升';
    if (slopePct <= -threshold) return '下降';
    return '持平';
  }
  function volumeTrend(bars, threshold) {
    const thr = Number.isFinite(Number(threshold)) && Number(threshold) > 0 ? Number(threshold) : 0.03;
    const src = Array.isArray(bars) ? bars : [];
    let excludedLive = false;
    const used = src.slice();
    if (used.length && used[used.length - 1].closed === false) {
      used.pop();
      excludedLive = true;
    }
    if (used.length < 3) return { ok: false, n: used.length, excludedLive: excludedLive, threshold: thr };
    const vol = [];
    const buy = [];
    const sell = [];
    for (let i = 0; i < used.length; i++) {
      vol.push(used[i].volume > 0 ? used[i].volume : 0);
      buy.push(used[i].buy > 0 ? used[i].buy : 0);
      sell.push(used[i].sell > 0 ? used[i].sell : 0);
    }
    const fit = regress(vol);
    const buyFit = regress(buy);
    const sellFit = regress(sell);
    const slopePct = fit.mean > 0 ? fit.slope / fit.mean : 0;
    const mid = Math.floor(used.length / 2);
    let firstSum = 0;
    let secondSum = 0;
    for (let i = 0; i < mid; i++) firstSum += vol[i];
    for (let i = mid; i < used.length; i++) secondSum += vol[i];
    const firstAvg = mid > 0 ? firstSum / mid : 0;
    const secondAvg = (used.length - mid) > 0 ? secondSum / (used.length - mid) : 0;
    const halfPct = firstAvg > 0 ? (secondAvg - firstAvg) / firstAvg : null;
    let verdict = 'flat';
    if (slopePct >= thr && secondAvg > firstAvg) verdict = 'up';
    else if (slopePct <= -thr && secondAvg < firstAvg) verdict = 'down';
    const open = Number(used[0].open);
    const close = Number(used[used.length - 1].close);
    const priceDiff = close - open;
    const pricePct = open > 0 ? priceDiff / open : null;
    const priceDir = !(open > 0) ? 'flat' : priceDiff > 0 ? 'up' : priceDiff < 0 ? 'down' : 'flat';
    let combo = '';
    let comboNote = '';
    if (verdict === 'up' && priceDir === 'up') { combo = '价涨量增'; comboNote = '上涨有成交配合'; }
    else if (verdict === 'down' && priceDir === 'up') { combo = '价涨量缩'; comboNote = '上涨动能减弱'; }
    else if (verdict === 'up' && priceDir === 'down') { combo = '价跌量增'; comboNote = '下跌有成交配合'; }
    else if (verdict === 'down' && priceDir === 'down') { combo = '价跌量缩'; comboNote = '下跌动能减弱'; }
    else comboNote = '量能不明显';
    const labels = { up: '放量趋势', down: '缩量趋势', flat: '不明显' };
    return {
      ok: true,
      n: used.length,
      excludedLive: excludedLive,
      threshold: thr,
      from: used[0].time,
      to: used[used.length - 1].time,
      slope: fit.slope,
      intercept: fit.intercept,
      slopePct: slopePct,
      r2: fit.r2,
      strength: strengthOf(fit.r2),
      firstAvg: firstAvg,
      secondAvg: secondAvg,
      halfPct: halfPct,
      buySlope: buyFit.slope,
      buyDir: sideDir(buyFit.mean > 0 ? buyFit.slope / buyFit.mean : 0, thr),
      sellSlope: sellFit.slope,
      sellDir: sideDir(sellFit.mean > 0 ? sellFit.slope / sellFit.mean : 0, thr),
      priceDiff: priceDiff,
      pricePct: pricePct,
      priceDir: priceDir,
      combo: combo,
      comboNote: comboNote,
      verdict: verdict,
      verdictLabel: labels[verdict]
    };
  }
  function compareBars(a, b) {
    if (!a || !b || a.time === b.time) return null;
    return {
      volume: volumeDelta(b.volume, a.volume),
      buy: volumeDelta(b.buy, a.buy),
      sell: volumeDelta(b.sell, a.sell),
      oi: volumeDelta(b.oiBtc, a.oiBtc),
      close: volumeDelta(b.close, a.close)
    };
  }
  function classify(close, prevClose, doi, oiBtc, flatFrac) {
    const flat = flatFrac > 0 ? flatFrac : 0;
    if (!(prevClose > 0) || !(close > 0) || doi == null || !(oiBtc > 0)) return 'na';
    const px = close - prevClose;
    if (px === 0 || Math.abs(doi) / oiBtc <= flat) return 'flat';
    if (px > 0 && doi > 0) return 'new-long';
    if (px > 0 && doi < 0) return 'short-cover';
    if (px < 0 && doi > 0) return 'new-short';
    return 'long-close';
  }
  function isStrong(bars, index, len, mult) {
    const n = len > 1 ? len : 20;
    const m = mult > 0 ? mult : 1.5;
    if (index < n) return false;
    let sum = 0;
    for (let k = index - n; k < index; k++) sum += bars[k].volume > 0 ? bars[k].volume : 0;
    const avg = sum / n;
    return avg > 0 && bars[index].volume >= avg * m;
  }
  function divergence(bars, index, look, flatFrac) {
    const n = look > 1 ? look : 20;
    if (index < n) return null;
    const bar = bars[index];
    if (bar.doi == null || !(bar.oiBtc > 0)) return null;
    if (Math.abs(bar.doi) / bar.oiBtc <= (flatFrac > 0 ? flatFrac : 0)) return null;
    if (!(bar.doi < 0)) return null;
    let maxH = -Infinity;
    let minL = Infinity;
    for (let k = index - n; k < index; k++) {
      if (bars[k].high > maxH) maxH = bars[k].high;
      if (bars[k].low < minL) minL = bars[k].low;
    }
    if (bar.high > maxH) return 'high-oi-down';
    if (bar.low < minL) return 'low-oi-down';
    return null;
  }
  function analyze(bars, opts) {
    opts = opts || {};
    const flat = opts.flatFrac > 0 ? opts.flatFrac : 0.001;
    const volLen = opts.volLen > 1 ? opts.volLen : 20;
    const volMult = opts.volMult > 0 ? opts.volMult : 1.5;
    const divLook = opts.divLook > 1 ? opts.divLook : 20;
    const tail = opts.tail > 0 ? opts.tail : 12;
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const prev = i > 0 ? bars[i - 1].close : null;
      out.push({
        time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
        volume: bar.volume, buy: bar.buy, sell: bar.sell, quote: bar.quote,
        oiBtc: bar.oiBtc, oiUsd: bar.oiUsd, doi: bar.doi,
        closed: bar.closed !== false,
        kind: classify(bar.close, prev, bar.doi, bar.oiBtc, flat),
        strong: isStrong(bars, i, volLen, volMult),
        div: divergence(bars, i, divLook, flat)
      });
    }
    const recent = out.slice(Math.max(0, out.length - tail));
    const counts = { 'new-long': 0, 'short-cover': 0, 'new-short': 0, 'long-close': 0, flat: 0 };
    let strongN = 0;
    const divs = [];
    for (let i = 0; i < recent.length; i++) {
      if (counts[recent[i].kind] != null) counts[recent[i].kind]++;
      if (recent[i].strong) strongN++;
      if (recent[i].div) divs.push(recent[i]);
    }
    return { bars: out, counts: counts, last: out.length ? out[out.length - 1] : null, strongN: strongN, divs: divs, tail: recent.length };
  }
  function sampleBars(n, sec, now) {
    const count = n > 10 ? n : 180;
    const step = sec > 0 ? sec : 900;
    const end = alignTime(now || 1_700_000_000, step);
    const bars = [];
    let price = 43000;
    let oi = 80000;
    for (let i = 0; i < count; i++) {
      const phase = i % 48;
      let dp = 18;
      let dOi = 280;
      if (phase >= 12 && phase < 24) { dp = 14; dOi = -180; }
      else if (phase >= 24 && phase < 36) { dp = -16; dOi = 240; }
      else if (phase >= 36) { dp = -12; dOi = -160; }
      if (i % 23 === 0) dOi = oi * 0.00005;
      price = Math.max(1000, price + dp);
      oi = Math.max(1000, oi + dOi);
      if (i === count - 30) { price += 120; oi -= Math.max(400, oi * 0.004); }
      const volume = (i % 19 === 0 ? 520 : 90) + (i % 7) * 8;
      const buy = volume * (dp >= 0 ? 0.62 : 0.38);
      bars.push({
        time: end - (count - 1 - i) * step,
        open: price - dp, high: price + Math.abs(dp) * 0.4 + 4, low: price - Math.abs(dp) * 0.5 - 4, close: price,
        volume: volume, buy: buy, sell: volume - buy, quote: volume * price,
        oiBtc: oi, oiUsd: oi * price, doi: null
      });
    }
    let prev = null;
    for (let i = 0; i < bars.length; i++) {
      bars[i].doi = prev == null ? null : bars[i].oiBtc - prev;
      prev = bars[i].oiBtc;
      bars[i].high = Math.max(bars[i].high, bars[i].open, bars[i].close);
      bars[i].low = Math.min(bars[i].low, bars[i].open, bars[i].close);
    }
    return bars;
  }

  return {
    TFS: TFS, KINDS: KINDS, KIND_NOTE: KIND_NOTE,
    tfById: tfById, alignTime: alignTime, pagesFor: pagesFor,
    klineUrl: klineUrl, oiHistUrl: oiHistUrl, oiUrl: oiUrl, premiumUrl: premiumUrl, lsUrl: lsUrl, klineWs: klineWs,
    parseKline: parseKline, parseKlines: parseKlines, parseOiHist: parseOiHist, parseOpenInterest: parseOpenInterest,
    parsePremium: parsePremium, parseLongShort: parseLongShort, parseKlineEvent: parseKlineEvent,
    merge: merge, volumeDelta: volumeDelta, formatDelta: formatDelta, compareBars: compareBars,
    regress: regress, volumeTrend: volumeTrend,
    classify: classify, isStrong: isStrong, divergence: divergence, analyze: analyze, sampleBars: sampleBars
  };
});
