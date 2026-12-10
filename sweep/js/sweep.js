'use strict';
/**
 * LuxAlgo Liquidity Sweeps 的摆动与扫单计算。不发请求。
 * 摆动：pivothigh(len, len) / pivotlow(len, len)，左右各 len 根都严格更低/更高才算，
 * 在摆动点之后第 len 根确认。确认之前的 K 线不会拿来扫这个水平。
 * 合约 K 线：https://fapi.binance.com/fapi/v1/klines
 * 现货备用：https://data-api.binance.vision/api/v3/klines
 * 实时：wss://fstream.binance.com/market/ws/btcusdt@kline_<tf>
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.SWEEP = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TFS = [
    { id: '1m', label: '1分', sec: 60 },
    { id: '5m', label: '5分', sec: 300 },
    { id: '15m', label: '15分', sec: 900 },
    { id: '30m', label: '30分', sec: 1800 },
    { id: '1h', label: '1时', sec: 3600 },
    { id: '4h', label: '4时', sec: 14400 },
    { id: '1d', label: '1日', sec: 86400 }
  ];
  const PERP_REST = 'https://fapi.binance.com/fapi/v1/klines';
  const SPOT_VISION = 'https://data-api.binance.vision/api/v3/klines';
  const PERP_WS = 'wss://fstream.binance.com/market/ws';

  function tfById(id) {
    for (let i = 0; i < TFS.length; i++) if (TFS[i].id === id) return TFS[i];
    return TFS[2];
  }
  function klineUrl(base, interval, limit, endTime) {
    let url = base + '?symbol=BTCUSDT&interval=' + interval + '&limit=' + (limit || 500);
    if (endTime != null && endTime !== '') url += '&endTime=' + Math.floor(Number(endTime));
    return url;
  }
  function perpUrl(interval, limit, endTime) { return klineUrl(PERP_REST, interval, limit, endTime); }
  function visionUrl(interval, limit, endTime) { return klineUrl(SPOT_VISION, interval, limit, endTime); }
  function wsUrl(interval) { return PERP_WS + '/btcusdt@kline_' + interval; }

  function settings(raw) {
    const src = raw || {};
    const mode = src.mode === 'retest' || src.mode === 'both' ? src.mode : 'wicks';
    let len = Math.round(Number(src.len));
    if (!(len >= 1)) len = 5;
    if (len > 30) len = 30;
    let maxBars = Math.round(Number(src.maxBars));
    if (!(maxBars >= 10)) maxBars = 300;
    if (maxBars > 1000) maxBars = 1000;
    return {
      mode: mode,
      len: len,
      extend: src.extend !== false,
      maxBars: maxBars,
      showLevels: src.showLevels !== false,
      openLast: !!src.openLast
    };
  }

  function pivotHigh(bars, index, len) {
    if (index < len || index + len >= bars.length) return false;
    const v = bars[index].high;
    if (!(v > 0)) return false;
    for (let j = index - len; j <= index + len; j++) {
      if (j !== index && !(v > bars[j].high)) return false;
    }
    return true;
  }
  function pivotLow(bars, index, len) {
    if (index < len || index + len >= bars.length) return false;
    const v = bars[index].low;
    if (!(v > 0)) return false;
    for (let j = index - len; j <= index + len; j++) {
      if (j !== index && !(v < bars[j].low)) return false;
    }
    return true;
  }

  function pushSweep(sweeps, boxes, bar, index, level, bias, kind, extreme, openLast, last) {
    const top = Math.max(level.price, extreme);
    const bottom = Math.min(level.price, extreme);
    const sweep = {
      id: sweeps.length + 1,
      index: index,
      time: bar.time,
      bias: bias,
      kind: kind,
      level: level.price,
      extreme: extreme,
      top: top,
      bottom: bottom,
      pivotIndex: level.pivotIndex,
      pivotTime: level.pivotTime,
      provisional: !!(openLast && index === last),
      mitigated: false,
      boxEnd: index
    };
    sweeps.push(sweep);
    boxes.push({
      sweep: sweep.id,
      bias: bias,
      top: top,
      bottom: bottom,
      start: index,
      end: index,
      mitigated: false,
      done: false
    });
    level.state = 'done';
  }

  function detect(bars, raw) {
    const opt = settings(raw);
    const len = opt.len;
    const useWick = opt.mode === 'wicks' || opt.mode === 'both';
    const useRetest = opt.mode === 'retest' || opt.mode === 'both';
    const levels = [];
    const sweeps = [];
    const boxes = [];
    const list = bars || [];
    const last = list.length - 1;
    for (let t = 0; t < list.length; t++) {
      const waiting = [];
      for (let i = 0; i < levels.length; i++) if (levels[i].state === 'broken') waiting.push(levels[i]);
      if (t >= len * 2) {
        const p = t - len;
        if (pivotHigh(list, p, len)) {
          levels.push({ side: 'high', price: list[p].high, pivotIndex: p, pivotTime: list[p].time, state: 'active' });
        }
        if (pivotLow(list, p, len)) {
          levels.push({ side: 'low', price: list[p].low, pivotIndex: p, pivotTime: list[p].time, state: 'active' });
        }
      }
      const bar = list[t];
      for (let i = 0; i < levels.length; i++) {
        const level = levels[i];
        if (level.state !== 'active') continue;
        if (level.side === 'high') {
          if (useWick && bar.high > level.price && bar.close < level.price) {
            pushSweep(sweeps, boxes, bar, t, level, 'bear', 'wick', bar.high, opt.openLast, last);
          } else if (bar.close > level.price) {
            if (useRetest) level.state = 'broken';
            else level.state = 'done';
          }
        } else if (useWick && bar.low < level.price && bar.close > level.price) {
          pushSweep(sweeps, boxes, bar, t, level, 'bull', 'wick', bar.low, opt.openLast, last);
        } else if (bar.close < level.price) {
          if (useRetest) level.state = 'broken';
          else level.state = 'done';
        }
      }
      for (let i = 0; i < waiting.length; i++) {
        const level = waiting[i];
        if (level.state !== 'broken') continue;
        if (level.side === 'high') {
          if (bar.low < level.price && bar.close > level.price) {
            pushSweep(sweeps, boxes, bar, t, level, 'bull', 'retest', bar.low, opt.openLast, last);
          } else if (bar.close < level.price) level.state = 'done';
        } else if (bar.high > level.price && bar.close < level.price) {
          pushSweep(sweeps, boxes, bar, t, level, 'bear', 'retest', bar.high, opt.openLast, last);
        } else if (bar.close > level.price) level.state = 'done';
      }
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.done || t <= box.start) continue;
        const sweep = sweeps[box.sweep - 1];
        const limit = opt.extend ? box.start + opt.maxBars : box.start;
        const mitigated = box.bias === 'bear' ? bar.close > box.top : bar.close < box.bottom;
        if (mitigated) {
          box.mitigated = true;
          box.done = true;
          if (!box.capped) box.end = Math.min(t, limit);
          sweep.mitigated = true;
          sweep.boxEnd = box.end;
          continue;
        }
        if (box.capped) continue;
        if (t >= limit) {
          box.end = limit;
          box.capped = true;
          sweep.boxEnd = limit;
        } else if (opt.extend) {
          box.end = t;
          sweep.boxEnd = t;
        }
      }
    }
    const active = [];
    const pending = [];
    for (let i = 0; i < levels.length; i++) {
      if (levels[i].state === 'active') active.push(levels[i]);
      else if (levels[i].state === 'broken') pending.push(levels[i]);
    }
    return { sweeps: sweeps, levels: active, pending: pending, boxes: boxes };
  }

  function nearest(levels, price) {
    let high = null;
    let low = null;
    const list = levels || [];
    for (let i = 0; i < list.length; i++) {
      const level = list[i];
      if (level.side === 'high' && level.price >= price && (!high || level.price < high.price)) high = level;
      if (level.side === 'low' && level.price <= price && (!low || level.price > low.price)) low = level;
    }
    return { high: high, low: low };
  }

  function asBody(raw) {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) { return { msg: '不是 JSON' }; }
  }
  function parseKline(row) {
    if (!Array.isArray(row) || row.length < 5) return null;
    const ms = Number(row[0]);
    const time = ms > 1e12 ? Math.floor(ms / 1000) : Math.floor(ms);
    const open = Number(row[1]), high = Number(row[2]), low = Number(row[3]), close = Number(row[4]);
    if (!(time > 0) || !(open > 0) || !(high >= low) || !(close > 0) || high < Math.max(open, close) || low > Math.min(open, close)) return null;
    return { time: time, open: open, high: high, low: low, close: close };
  }
  function parseKlines(raw) {
    const body = asBody(raw);
    if (!Array.isArray(body)) return { error: body && body.msg ? String(body.msg) : 'K 线不是数组', bars: [] };
    const bars = [];
    for (let i = 0; i < body.length; i++) {
      const bar = parseKline(body[i]);
      if (bar) bars.push(bar);
    }
    bars.sort(function (a, b) { return a.time - b.time; });
    return { error: '', bars: bars };
  }
  function parseKlineEvent(raw, interval) {
    const body = asBody(raw);
    const ev = body && body.data ? body.data : body;
    if (!ev || ev.e !== 'kline' || !ev.k) return null;
    const k = ev.k;
    if (k.s !== 'BTCUSDT' || (interval && k.i !== interval)) return null;
    const bar = parseKline([k.t, k.o, k.h, k.l, k.c]);
    if (!bar) return null;
    return { bar: bar, closed: k.x === true || k.x === 'true' };
  }

  function sampleBars() {
    const bars = [];
    let price = 100;
    const start = 1_700_000_000;
    for (let i = 0; i < 40; i++) {
      const wave = Math.sin(i / 3) * 4;
      price = 100 + wave;
      bars.push({ time: start + i * 900, open: price, high: price + 1.2, low: price - 1.2, close: price + (i % 2 ? 0.4 : -0.4) });
    }
    bars[8].high = 112;
    bars[8].close = 106;
    bars[14].high = 114;
    bars[14].low = 104;
    bars[14].close = 108;
    bars[20].low = 88;
    bars[20].close = 94;
    bars[26].low = 86;
    bars[26].high = 96;
    bars[26].close = 92;
    return bars;
  }

  return {
    TFS: TFS,
    tfById: tfById,
    perpUrl: perpUrl,
    visionUrl: visionUrl,
    wsUrl: wsUrl,
    settings: settings,
    pivotHigh: pivotHigh,
    pivotLow: pivotLow,
    detect: detect,
    nearest: nearest,
    parseKlines: parseKlines,
    parseKlineEvent: parseKlineEvent,
    sampleBars: sampleBars
  };
});
