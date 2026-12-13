'use strict';
/**
 * 画线的纯计算。坐标由调用方用 time/price 换成像素，
 * 所以平移、缩放、换周期后只要重新投影，线还钉在原来的时间和价格上。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.DOM_DRAWINGS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TOOLS = ['pointer', 'select', 'hline', 'hray', 'trend', 'rect', 'vp'];
  const COLORS = ['#f5c451', '#4da3ff', '#ff5d67', '#2ee59d', '#c084fc'];
  const STORAGE_KEY = 'dom-drawings-v1';

  function pointsNeeded(type) {
    return type === 'hline' || type === 'hray' ? 1 : 2;
  }
  function isType(type) {
    return type === 'hline' || type === 'hray' || type === 'trend' || type === 'rect' || type === 'vp';
  }
  function clampRows(n) {
    if (n == null || n === '') return 24;
    const r = Number(n);
    if (!Number.isFinite(r)) return 24;
    return Math.max(8, Math.min(80, Math.round(r)));
  }
  function point(raw) {
    if (!raw) return null;
    const time = Number(raw.time);
    const price = Number(raw.price);
    if (!Number.isFinite(time) || !Number.isFinite(price) || !(price > 0)) return null;
    return { time: time, price: price };
  }
  function normalize(raw) {
    if (!raw || !isType(raw.type)) return null;
    const a = point(raw.a);
    if (!a) return null;
    const b = point(raw.b);
    if (pointsNeeded(raw.type) === 2 && !b) return null;
    const color = COLORS.indexOf(raw.color) >= 0 ? raw.color : COLORS[0];
    const at = Number(raw.alertTriggeredAt);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : '',
      type: raw.type,
      color: color,
      a: a,
      b: pointsNeeded(raw.type) === 2 ? b : null,
      extend: raw.extend === true && raw.type === 'trend',
      rows: raw.type === 'vp' ? clampRows(raw.rows) : 24,
      alertEnabled: raw.alertEnabled === true,
      alertMode: raw.alertMode === 'repeat' ? 'repeat' : 'once',
      alertTriggered: raw.alertTriggered === true && raw.alertEnabled === true,
      alertTriggeredAt: Number.isFinite(at) && at > 0 ? at : 0
    };
  }
  function distinct(a, b, type) {
    if (!a || !b) return false;
    if (type === 'vp') return Number.isFinite(a.time) && Number.isFinite(b.time);
    return Math.abs(a.time - b.time) >= 1 || Math.abs(a.price - b.price) >= 0.05;
  }
  function createDrawing(type, color, a, b, extend, rows, alertOn) {
    const drawing = normalize({
      id: 'd' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36),
      type: type,
      color: color,
      a: a,
      b: b || null,
      extend: extend === true && type === 'trend',
      rows: rows,
      alertEnabled: alertOn !== false && (type === 'hline' || type === 'hray' || type === 'trend'),
      alertMode: 'once',
      alertTriggered: false,
      alertTriggeredAt: 0
    });
    if (!drawing) return null;
    if (drawing.b && !distinct(drawing.a, drawing.b, drawing.type)) return null;
    return drawing;
  }
  function clone(d) {
    return {
      id: d.id, type: d.type, color: d.color, extend: d.extend === true,
      rows: d.type === 'vp' ? clampRows(d.rows) : 24,
      a: { time: d.a.time, price: d.a.price },
      b: d.b ? { time: d.b.time, price: d.b.price } : null,
      alertEnabled: d.alertEnabled === true,
      alertMode: d.alertMode === 'repeat' ? 'repeat' : 'once',
      alertTriggered: d.alertTriggered === true,
      alertTriggeredAt: d.alertTriggeredAt > 0 ? d.alertTriggeredAt : 0
    };
  }
  function translate(drawing, dTime, dPrice) {
    const next = clone(drawing);
    const dt = Number(dTime) || 0;
    const dp = Number(dPrice) || 0;
    next.a = { time: drawing.a.time + dt, price: drawing.a.price + dp };
    if (next.b) next.b = { time: drawing.b.time + dt, price: drawing.b.price + dp };
    return next;
  }
  function setPoint(drawing, which, pt) {
    const p = point(pt);
    if (!p) return drawing;
    const next = clone(drawing);
    if (which === 'b' && next.b) next.b = p;
    else next.a = p;
    return next;
  }
  // 矩形四个角：a、b 是对角，c 是 a 的时间配 b 的价格，d 是 b 的时间配 a 的价格。
  function setCorner(drawing, which, pt) {
    const p = point(pt);
    if (!p || !drawing || !drawing.b) return drawing;
    const next = clone(drawing);
    if (which === 'b') next.b = p;
    else if (which === 'c') {
      next.a = { time: p.time, price: drawing.a.price };
      next.b = { time: drawing.b.time, price: p.price };
    } else if (which === 'd') {
      next.a = { time: drawing.a.time, price: p.price };
      next.b = { time: p.time, price: drawing.b.price };
    } else next.a = p;
    return next;
  }
  function barStep(bars) {
    if (!bars || bars.length < 2) return 60;
    const step = (bars[bars.length - 1].time - bars[0].time) / (bars.length - 1);
    return step > 0 ? step : 60;
  }
  function timeToLogical(bars, time) {
    if (!bars || !bars.length || !Number.isFinite(time)) return null;
    const step = barStep(bars);
    if (time <= bars[0].time) return (time - bars[0].time) / step;
    const last = bars.length - 1;
    if (time >= bars[last].time) return last + (time - bars[last].time) / step;
    for (let i = 0; i < last; i++) {
      if (time >= bars[i].time && time <= bars[i + 1].time) {
        const span = bars[i + 1].time - bars[i].time;
        return i + (span > 0 ? (time - bars[i].time) / span : 0);
      }
    }
    return null;
  }
  function logicalToTime(bars, logical) {
    if (!bars || !bars.length || !Number.isFinite(logical)) return null;
    const step = barStep(bars);
    const last = bars.length - 1;
    if (logical <= 0) return bars[0].time + logical * step;
    if (logical >= last) return bars[last].time + (logical - last) * step;
    const i = Math.floor(logical);
    const frac = logical - i;
    const span = bars[i + 1].time - bars[i].time;
    return bars[i].time + (span > 0 ? span : step) * frac;
  }
  function nearestBar(bars, time) {
    if (!bars || !bars.length || !Number.isFinite(time)) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    const cand = [bars[lo], bars[lo - 1]];
    let best = null;
    let dist = Infinity;
    for (let i = 0; i < cand.length; i++) {
      if (!cand[i]) continue;
      const d = Math.abs(cand[i].time - time);
      if (d < dist) { dist = d; best = cand[i]; }
    }
    return best;
  }
  function snapOHLC(bar, price) {
    if (!bar || !Number.isFinite(price)) return price;
    const opts = [bar.open, bar.high, bar.low, bar.close];
    let best = price;
    let dist = Infinity;
    for (let i = 0; i < opts.length; i++) {
      if (!Number.isFinite(opts[i])) continue;
      const d = Math.abs(opts[i] - price);
      if (d < dist) { dist = d; best = opts[i]; }
    }
    return best;
  }
  function distToLine(px, py, x1, y1, x2, y2, infinite) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    if (!infinite) t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
  function xy(map, pt) {
    if (!pt) return null;
    const x = map.x(pt.time);
    const y = map.y(pt.price);
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: x, y: y };
  }
  function screenGeom(drawing, map, width, height) {
    const w = Math.max(0, width || 0);
    const h = Math.max(0, height || 0);
    const lines = [];
    const handles = [];
    const fills = [];
    const labels = [];
    const ya = map.y(drawing.a.price);
    if (drawing.type === 'hline') {
      if (ya == null) return { lines: lines, handles: handles, fills: fills, labels: labels };
      lines.push({ x1: 0, y1: ya, x2: w, y2: ya });
      const xa = map.x(drawing.a.time);
      handles.push({ x: xa == null ? Math.min(80, w * 0.2) : xa, y: ya, which: 'a' });
      return { lines: lines, handles: handles, fills: fills, labels: labels };
    }
    const A = xy(map, drawing.a);
    const B = drawing.b ? xy(map, drawing.b) : null;
    if (drawing.type === 'hray') {
      if (!A || ya == null) return { lines: lines, handles: handles, fills: fills, labels: labels };
      lines.push({ x1: A.x, y1: A.y, x2: w, y2: A.y });
      handles.push({ x: A.x, y: A.y, which: 'a' });
      labels.push({ x: Math.max(A.x + 6, w - 72), y: A.y - 8, text: drawing.a.price.toFixed(1) });
      return { lines: lines, handles: handles, fills: fills, labels: labels };
    }
    if (!A || !B) return { lines: lines, handles: handles, fills: fills, labels: labels };
    if (drawing.type === 'trend') {
      if (drawing.extend) {
        const dx = B.x - A.x;
        const dy = B.y - A.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const L = w + h + 40;
        lines.push({ x1: A.x - ux * L, y1: A.y - uy * L, x2: B.x + ux * L, y2: B.y + uy * L });
      } else lines.push({ x1: A.x, y1: A.y, x2: B.x, y2: B.y });
      handles.push({ x: A.x, y: A.y, which: 'a' }, { x: B.x, y: B.y, which: 'b' });
      return { lines: lines, handles: handles, fills: fills, labels: labels };
    }
    if (drawing.type === 'rect') {
      const x1 = Math.min(A.x, B.x);
      const x2 = Math.max(A.x, B.x);
      const y1 = Math.min(A.y, B.y);
      const y2 = Math.max(A.y, B.y);
      fills.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      lines.push({ x1: x1, y1: y1, x2: x2, y2: y1 });
      lines.push({ x1: x2, y1: y1, x2: x2, y2: y2 });
      lines.push({ x1: x2, y1: y2, x2: x1, y2: y2 });
      lines.push({ x1: x1, y1: y2, x2: x1, y2: y1 });
      handles.push(
        { x: A.x, y: A.y, which: 'a' },
        { x: B.x, y: B.y, which: 'b' },
        { x: A.x, y: B.y, which: 'c' },
        { x: B.x, y: A.y, which: 'd' }
      );
      return { lines: lines, handles: handles, fills: fills, labels: labels };
    }
    return { lines: lines, handles: handles, fills: fills, labels: labels };
  }
  // 与首页 VPC.profile 同一套：每根 K 线的成交量按高低区间均匀分到各层。
  function vpProfile(bars, rows, vaPct) {
    rows = Math.max(2, rows | 0);
    if (!bars || !bars.length) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.l < lo) lo = b.l;
      if (b.h > hi) hi = b.h;
    }
    if (!(hi > lo)) hi = lo + Math.max(Math.abs(lo) * 1e-6, 1e-9);
    const st = (hi - lo) / rows;
    const vol = new Float64Array(rows);
    const up = new Float64Array(rows);
    let tot = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const v = +b.v;
      if (!(v > 0)) continue;
      tot += v;
      const bull = b.c >= b.o;
      if (!(b.h > b.l)) {
        const k = Math.min(rows - 1, Math.max(0, Math.floor((b.l - lo) / st)));
        vol[k] += v;
        if (bull) up[k] += v;
        continue;
      }
      const k0 = Math.max(0, Math.floor((b.l - lo) / st));
      const k1 = Math.min(rows - 1, Math.ceil((b.h - lo) / st) - 1);
      const span = b.h - b.l;
      for (let k = k0; k <= k1; k++) {
        const a = Math.max(b.l, lo + k * st);
        const z = Math.min(b.h, lo + (k + 1) * st);
        if (z > a) {
          const x = v * (z - a) / span;
          vol[k] += x;
          if (bull) up[k] += x;
        }
      }
    }
    if (!(tot > 0)) return null;
    let poc = 0;
    let max = -1;
    const mid = (rows - 1) / 2;
    for (let k = 0; k < rows; k++) {
      const v = vol[k];
      if (v > max + 1e-9 * tot || (Math.abs(v - max) <= 1e-9 * tot && Math.abs(k - mid) < Math.abs(poc - mid))) {
        if (v > max) max = v;
        poc = k;
      }
    }
    max = vol[poc];
    let a = poc;
    let z = poc;
    let acc = vol[poc];
    const need = tot * (vaPct || 70) / 100;
    while (acc < need - 1e-9 * tot) {
      const dn = a > 0 ? vol[a - 1] : -1;
      const upv = z < rows - 1 ? vol[z + 1] : -1;
      if (dn < 0 && upv < 0) break;
      if (upv >= dn) { z++; acc += vol[z]; }
      else { a--; acc += vol[a]; }
    }
    return {
      lo: lo, hi: hi, st: st, rows: rows, vol: vol, up: up, tot: tot, max: max,
      poc: poc, a: a, z: z, va: acc / tot,
      pocP: lo + (poc + 0.5) * st, vah: lo + (z + 1) * st, val: lo + a * st, n: bars.length
    };
  }
  function fixedProfile(bars, t0, t1, rows) {
    if (!bars || !bars.length || !Number.isFinite(t0) || !Number.isFinite(t1)) return null;
    const loT = Math.min(t0, t1);
    const hiT = Math.max(t0, t1);
    const slice = [];
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (!b || !Number.isFinite(b.time) || b.time < loT || b.time > hiT) continue;
      const low = Number(b.low != null ? b.low : b.l);
      const high = Number(b.high != null ? b.high : b.h);
      const open = Number(b.open != null ? b.open : b.o);
      const close = Number(b.close != null ? b.close : b.c);
      const vol = Number(b.volume != null ? b.volume : b.v);
      if (!Number.isFinite(low) || !Number.isFinite(high) || !(vol > 0)) continue;
      slice.push({ l: low, h: high, o: open, c: close, v: vol });
    }
    if (!slice.length) return null;
    return vpProfile(slice, clampRows(rows), 70);
  }
  function vpHit(drawing, px, py, map, profile, threshold) {
    const th = threshold > 0 ? threshold : 8;
    const xa = map.x(drawing.a.time);
    const xb = map.x(drawing.b.time);
    if (xa == null || xb == null) return null;
    const left = Math.min(xa, xb);
    const right = Math.max(xa, xb);
    const leftPart = drawing.a.time <= drawing.b.time ? 'a' : 'b';
    const rightPart = leftPart === 'a' ? 'b' : 'a';
    let top = null;
    let bot = null;
    if (profile) {
      const yHi = map.y(profile.hi);
      const yLo = map.y(profile.lo);
      if (yHi == null || yLo == null) return null;
      top = Math.min(yHi, yLo);
      bot = Math.max(yHi, yLo);
    } else {
      const ya = map.y(drawing.a.price);
      const yb = map.y(drawing.b.price);
      if (ya == null || yb == null) return null;
      top = Math.min(ya, yb);
      bot = Math.max(ya, yb);
      if (bot - top < 12) { top -= 6; bot += 6; }
    }
    const mid = (top + bot) / 2;
    const dl = Math.hypot(px - left, py - mid);
    const dr = Math.hypot(px - right, py - mid);
    if (dl <= th + 4) return { part: leftPart, dist: dl };
    if (dr <= th + 4) return { part: rightPart, dist: dr };
    if (px >= left - th && px <= right + th && py >= top - th && py <= bot + th) return { part: 'body', dist: 0 };
    return null;
  }
  function hitOne(drawing, px, py, map, width, height, threshold, profile) {
    if (drawing.type === 'vp') return vpHit(drawing, px, py, map, profile, threshold);
    const th = threshold > 0 ? threshold : 8;
    const geom = screenGeom(drawing, map, width, height);
    for (let i = 0; i < geom.handles.length; i++) {
      const hnd = geom.handles[i];
      if (Math.hypot(px - hnd.x, py - hnd.y) <= th + 3) return { part: hnd.which, dist: Math.hypot(px - hnd.x, py - hnd.y) };
    }
    if (drawing.type === 'rect' && geom.fills.length) {
      const f = geom.fills[0];
      if (px >= f.x && px <= f.x + f.w && py >= f.y && py <= f.y + f.h) return { part: 'body', dist: 0 };
    }
    if (drawing.type === 'hline') {
      const y = map.y(drawing.a.price);
      if (y != null && Math.abs(py - y) <= th) return { part: 'body', dist: Math.abs(py - y) };
      return null;
    }
    if (drawing.type === 'hray') {
      const A = xy(map, drawing.a);
      if (A && Math.abs(py - A.y) <= th && px >= A.x - th) return { part: 'body', dist: Math.abs(py - A.y) };
      return null;
    }
    let best = null;
    for (let i = 0; i < geom.lines.length; i++) {
      const ln = geom.lines[i];
      const infinite = drawing.type === 'trend' && drawing.extend;
      const dist = distToLine(px, py, ln.x1, ln.y1, ln.x2, ln.y2, infinite);
      if (dist <= th && (!best || dist < best.dist)) best = { part: 'body', dist: dist };
    }
    return best;
  }
  function hitTest(drawings, px, py, map, width, height, threshold, profiles) {
    profiles = profiles || {};
    for (let i = drawings.length - 1; i >= 0; i--) {
      const hit = hitOne(drawings[i], px, py, map, width, height, threshold, profiles[drawings[i].id]);
      if (hit) return { id: drawings[i].id, part: hit.part, dist: hit.dist };
    }
    return null;
  }
  function restore(raw) {
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const d = normalize(list[i]);
      if (!d || !d.id) continue;
      out.push(d);
    }
    return out;
  }
  function dump(drawings) {
    return drawings.map(clone);
  }

  return {
    TOOLS: TOOLS,
    COLORS: COLORS,
    STORAGE_KEY: STORAGE_KEY,
    pointsNeeded: pointsNeeded,
    clampRows: clampRows,
    normalize: normalize,
    createDrawing: createDrawing,
    clone: clone,
    translate: translate,
    setPoint: setPoint,
    setCorner: setCorner,
    vpProfile: vpProfile,
    fixedProfile: fixedProfile,
    barStep: barStep,
    timeToLogical: timeToLogical,
    logicalToTime: logicalToTime,
    nearestBar: nearestBar,
    snapOHLC: snapOHLC,
    distToLine: distToLine,
    screenGeom: screenGeom,
    hitTest: hitTest,
    restore: restore,
    dump: dump
  };
});
