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
  const TOOLS = ['pointer', 'select', 'hline', 'hray', 'trend', 'rect', 'fib'];
  const COLORS = ['#f5c451', '#4da3ff', '#ff5d67', '#2ee59d', '#c084fc'];
  const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const STORAGE_KEY = 'dom-drawings-v1';

  function pointsNeeded(type) {
    return type === 'hline' || type === 'hray' ? 1 : 2;
  }
  function isType(type) {
    return type === 'hline' || type === 'hray' || type === 'trend' || type === 'rect' || type === 'fib';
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
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : '',
      type: raw.type,
      color: color,
      a: a,
      b: pointsNeeded(raw.type) === 2 ? b : null,
      extend: raw.extend === true
    };
  }
  function distinct(a, b) {
    if (!a || !b) return false;
    return Math.abs(a.time - b.time) >= 1 || Math.abs(a.price - b.price) >= 0.05;
  }
  function createDrawing(type, color, a, b, extend) {
    const drawing = normalize({
      id: 'd' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36),
      type: type,
      color: color,
      a: a,
      b: b || null,
      extend: extend === true && type === 'trend'
    });
    if (!drawing) return null;
    if (drawing.b && !distinct(drawing.a, drawing.b)) return null;
    return drawing;
  }
  function clone(d) {
    return {
      id: d.id, type: d.type, color: d.color, extend: d.extend === true,
      a: { time: d.a.time, price: d.a.price },
      b: d.b ? { time: d.b.time, price: d.b.price } : null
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
  function fibPrices(a, b) {
    const out = [];
    for (let i = 0; i < FIB_LEVELS.length; i++) {
      const level = FIB_LEVELS[i];
      out.push({ level: level, price: b.price + (a.price - b.price) * level });
    }
    return out;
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
      handles.push({ x: A.x, y: A.y, which: 'a' }, { x: B.x, y: B.y, which: 'b' });
      return { lines: lines, handles: handles, fills: fills, labels: labels };
    }
    const levels = fibPrices(drawing.a, drawing.b);
    const left = drawing.extend ? 0 : Math.min(A.x, B.x);
    const right = drawing.extend ? w : Math.max(A.x, B.x);
    for (let i = 0; i < levels.length; i++) {
      const y = map.y(levels[i].price);
      if (y == null) continue;
      lines.push({ x1: left, y1: y, x2: right, y2: y });
      labels.push({
        x: Math.min(right + 4, w - 86),
        y: y,
        text: levels[i].level.toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '  ' + levels[i].price.toFixed(1)
      });
      if (i > 0) {
        const y0 = map.y(levels[i - 1].price);
        if (y0 != null) fills.push({ x: left, y: Math.min(y0, y), w: Math.max(0, right - left), h: Math.abs(y - y0) });
      }
    }
    handles.push({ x: A.x, y: A.y, which: 'a' }, { x: B.x, y: B.y, which: 'b' });
    return { lines: lines, handles: handles, fills: fills, labels: labels };
  }
  function hitOne(drawing, px, py, map, width, height, threshold) {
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
  function hitTest(drawings, px, py, map, width, height, threshold) {
    for (let i = drawings.length - 1; i >= 0; i--) {
      const hit = hitOne(drawings[i], px, py, map, width, height, threshold);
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
    FIB_LEVELS: FIB_LEVELS,
    STORAGE_KEY: STORAGE_KEY,
    pointsNeeded: pointsNeeded,
    normalize: normalize,
    createDrawing: createDrawing,
    clone: clone,
    translate: translate,
    setPoint: setPoint,
    fibPrices: fibPrices,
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
