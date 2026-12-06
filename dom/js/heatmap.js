'use strict';
/**
 * 已成交热力的纯计算。格子按时间和价格累主动买卖量，
 * 画的时候再收成当前 K 线周期和盘口档位，所以缩放后还能和阶梯对齐。
 * 历史来自 GET https://fapi.binance.com/fapi/v1/aggTrades ，实时来自 aggTrade。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.DOM_HEAT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const STEP_SEC = 15;
  const WINDOW_MS = 2 * 60 * 60 * 1000;
  const MAX_PAGES = 24;
  const PAGE_GAP_MS = 280;
  const REST = 'https://fapi.binance.com/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1000';

  function intervalSec(interval) {
    if (interval === '15m') return 900;
    if (interval === '5m') return 300;
    return 60;
  }
  function displayStepSec(interval, pxPerBar) {
    const base = intervalSec(interval);
    const px = Number(pxPerBar) || 0;
    const parts = px >= 64 ? 4 : px >= 32 ? 2 : 1;
    if (parts === 1) return base;
    let step = Math.floor(base / parts);
    step -= step % STEP_SEC;
    if (step < STEP_SEC || base % step !== 0) return base;
    return step;
  }
  function slotOf(timeMs) {
    const sec = Math.floor(Number(timeMs) / 1000);
    if (!(sec > 0)) return 0;
    return sec - (sec % STEP_SEC);
  }
  function aggTradesUrl(startMs, endMs, fromId) {
    if (fromId != null && fromId !== '') return REST + '&fromId=' + fromId;
    let url = REST;
    if (startMs != null && startMs !== '') url += '&startTime=' + Math.floor(Number(startMs));
    if (endMs != null && endMs !== '') url += '&endTime=' + Math.floor(Number(endMs));
    return url;
  }
  function parseAggTrades(raw) {
    let body = raw;
    if (typeof raw === 'string') {
      try { body = JSON.parse(raw); } catch (e) { return { error: '成交历史不是 JSON', trades: [] }; }
    }
    if (!Array.isArray(body)) {
      const msg = body && body.msg ? String(body.msg) : '成交历史不是数组';
      return { error: msg, trades: [] };
    }
    const trades = [];
    for (let i = 0; i < body.length; i++) {
      const row = body[i];
      if (!row) continue;
      const price = Number(row.p);
      const qty = Number(row.q);
      const time = Number(row.T);
      if (!(price > 0) || !(qty > 0) || !(time > 0)) continue;
      if (row.m !== true && row.m !== false) continue;
      trades.push({
        id: row.a == null ? '' : String(row.a),
        price: price,
        qty: qty,
        side: row.m ? 'sell' : 'buy',
        time: time
      });
    }
    return { error: '', trades: trades };
  }
  function nextFromId(trades, endMs) {
    if (!trades || !trades.length) return null;
    const last = trades[trades.length - 1];
    if (!last || last.id == null || last.id === '') return null;
    if (endMs != null && last.time >= endMs) return null;
    const n = Number(last.id);
    if (!Number.isFinite(n)) return null;
    return String(n + 1);
  }
  function createHeat() {
    return { slots: new Map(), ids: new Set(), idQueue: [], prints: 0 };
  }
  function prune(heat, nowMs) {
    const cut = slotOf((Number(nowMs) || Date.now()) - WINDOW_MS);
    heat.slots.forEach(function (col, sec) {
      if (sec < cut) heat.slots.delete(sec);
    });
  }
  function addPrint(heat, print, nowMs) {
    if (!heat || !print || !(print.qty > 0)) return false;
    if (print.side !== 'buy' && print.side !== 'sell') return false;
    const tick = Number(print.tick);
    if (!(tick > 0)) return false;
    const timeMs = Number(print.time) || Number(nowMs) || 0;
    const sec = slotOf(timeMs);
    if (!(sec > 0)) return false;
    if (print.id) {
      const id = String(print.id);
      if (heat.ids.has(id)) return false;
      heat.ids.add(id);
      heat.idQueue.push(id);
      if (heat.idQueue.length > 60000) {
        const drop = heat.idQueue.splice(0, heat.idQueue.length - 50000);
        for (let i = 0; i < drop.length; i++) heat.ids.delete(drop[i]);
      }
    }
    let col = heat.slots.get(sec);
    if (!col) {
      col = new Map();
      heat.slots.set(sec, col);
    }
    let cell = col.get(tick);
    if (!cell) {
      cell = { buy: 0, sell: 0 };
      col.set(tick, cell);
    }
    cell[print.side] += print.qty;
    heat.prints += 1;
    if (heat.prints % 200 === 0) prune(heat, nowMs || timeMs);
    return true;
  }
  function project(heat, fromSec, toSec, stepSec, groupTicks) {
    const rows = [];
    if (!heat) return rows;
    const step = stepSec >= STEP_SEC ? stepSec : STEP_SEC;
    const g = groupTicks >= 1 ? groupTicks | 0 : 1;
    const bins = new Map();
    heat.slots.forEach(function (col, sec) {
      if (sec < fromSec || sec >= toSec) return;
      const tBin = sec - (sec % step);
      col.forEach(function (cell, tick) {
        const pBin = Math.round(tick / g) * g;
        const key = tBin + ':' + pBin;
        let row = bins.get(key);
        if (!row) {
          row = { t: tBin, tick: pBin, buy: 0, sell: 0 };
          bins.set(key, row);
        }
        row.buy += cell.buy;
        row.sell += cell.sell;
      });
    });
    bins.forEach(function (row) { rows.push(row); });
    return rows;
  }
  function intensityCap(cells) {
    const vals = [];
    for (let i = 0; i < cells.length; i++) {
      const total = cells[i].buy + cells[i].sell;
      if (total > 0) vals.push(total);
    }
    if (!vals.length) return 1;
    vals.sort(function (a, b) { return a - b; });
    return vals[Math.floor((vals.length - 1) * 0.95)];
  }
  function heatAlpha(total, cap) {
    if (!(total > 0)) return 0;
    const c = cap > 0 ? cap : total;
    const x = Math.log1p(total) / Math.log1p(Math.max(c, 1e-9));
    return Math.max(0.16, Math.min(1, x));
  }
  function cellInk(cell, mode, cap) {
    const buy = cell.buy > 0 ? cell.buy : 0;
    const sell = cell.sell > 0 ? cell.sell : 0;
    const total = buy + sell;
    const alpha = heatAlpha(total, cap);
    let side = 'total';
    if (mode === 'delta') {
      if (!(total > 0) || Math.abs(buy - sell) <= total * 0.08) side = 'mix';
      else side = buy >= sell ? 'buy' : 'sell';
    }
    return { buy: buy, sell: sell, total: total, alpha: alpha, side: side };
  }
  function hitCell(rects, x, y) {
    for (let i = rects.length - 1; i >= 0; i--) {
      const r = rects[i];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r;
    }
    return null;
  }
  function formatBucket(sec, stepSec) {
    const d = new Date(Number(sec) * 1000);
    if (!Number.isFinite(d.getTime())) return '—';
    const p = function (n) { return String(n).padStart(2, '0'); };
    const hm = p(d.getHours()) + ':' + p(d.getMinutes());
    if (stepSec < 60) return hm + ':' + p(d.getSeconds());
    return hm;
  }

  return {
    STEP_SEC: STEP_SEC,
    WINDOW_MS: WINDOW_MS,
    MAX_PAGES: MAX_PAGES,
    PAGE_GAP_MS: PAGE_GAP_MS,
    intervalSec: intervalSec,
    displayStepSec: displayStepSec,
    slotOf: slotOf,
    aggTradesUrl: aggTradesUrl,
    parseAggTrades: parseAggTrades,
    nextFromId: nextFromId,
    createHeat: createHeat,
    prune: prune,
    addPrint: addPrint,
    project: project,
    intensityCap: intensityCap,
    heatAlpha: heatAlpha,
    cellInk: cellInk,
    hitCell: hitCell,
    formatBucket: formatBucket
  };
});
