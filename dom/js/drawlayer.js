'use strict';
/**
 * 右图上的画线层。平时不接指针，图表照常平移缩放。
 * 选了工具才接 pointer events（鼠标和触控同一套）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof root !== 'undefined') root.DOM_DRAW = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const D = rootSafe();
  function rootSafe() {
    return typeof window !== 'undefined' ? window.DOM_DRAWINGS : null;
  }

  const LABELS = {
    pointer: ['指针', '指针：平移和缩放图表'],
    select: ['选择', '选择画线，拖端点或整条线'],
    hline: ['水平线', '水平线，价格标在右侧坐标'],
    hray: ['射线', '水平射线，从一点向右'],
    trend: ['趋势', '趋势线，点两次或按住拖一条'],
    rect: ['矩形', '矩形：拖出一块时间价格区间，可拖四角和框内'],
    vp: ['固定VP', '固定范围成交量分布：拖一段 K 线，画出 POC、VAH、VAL']
  };

  function attach(opts) {
    const Lib = (typeof window !== 'undefined' && window.DOM_DRAWINGS) || D;
    const chart = opts.chart;
    const series = opts.series;
    const host = opts.host;
    const canvas = opts.canvas;
    const bar = opts.bar;
    const getBars = opts.getBars || function () { return []; };
    const ctx = canvas.getContext('2d');
    const drawings = [];
    const priceLines = new Map();
    let tool = 'pointer';
    let color = Lib.COLORS[0];
    let magnet = false;
    let extend = false;
    let vpRows = 24;
    let rowsText = null;
    let selected = null;
    let draft = null;
    let session = null;
    let drag = null;
    let clearArm = 0;
    let rafNote = 0;
    const Alerts = typeof window !== 'undefined' ? window.DOM_ALERTS : null;
    let armNew = true;
    let soundOn = true;
    let bufferPct = 0.15;
    let prevPrice = null;
    let audioCtx = null;
    let flashTimer = 0;
    const recent = [];
    const alertUi = {};

    function xOfTime(time) {
      const direct = chart.timeScale().timeToCoordinate(time);
      if (direct != null && Number.isFinite(direct)) return direct;
      const logical = Lib.timeToLogical(getBars(), time);
      if (logical == null) return null;
      const x = chart.timeScale().logicalToCoordinate(logical);
      return x == null || !Number.isFinite(x) ? null : x;
    }
    function timeOfX(x) {
      const direct = chart.timeScale().coordinateToTime(x);
      if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
      let logical = null;
      try { logical = chart.timeScale().coordinateToLogical(x); } catch (e) { logical = null; }
      if (logical == null || !Number.isFinite(logical)) return null;
      return Lib.logicalToTime(getBars(), logical);
    }
    function mapOf() {
      return {
        x: xOfTime,
        y: function (price) {
          const v = series.priceToCoordinate(price);
          return v == null || !Number.isFinite(v) ? null : v;
        },
        time: timeOfX,
        price: function (y) {
          const v = series.coordinateToPrice(y);
          return v == null || !Number.isFinite(v) ? null : v;
        }
      };
    }
    function readPoint(x, y) {
      const map = mapOf();
      let time = map.time(x);
      let price = map.price(y);
      if (time == null || price == null) return null;
      if (magnet) {
        const barHit = Lib.nearestBar(getBars(), time);
        if (barHit) {
          time = barHit.time;
          price = Lib.snapOHLC(barHit, price);
        }
      }
      price = Math.round(price * 10) / 10;
      return { time: time, price: price };
    }
    function find(id) {
      for (let i = 0; i < drawings.length; i++) if (drawings[i].id === id) return drawings[i];
      return null;
    }
    function save() {
      try { localStorage.setItem(Lib.STORAGE_KEY, JSON.stringify(Lib.dump(drawings))); } catch (e) {}
    }
    function load() {
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(Lib.STORAGE_KEY) || 'null'); } catch (e) { raw = null; }
      const incoming = Array.isArray(raw) ? raw.length : 0;
      const list = Lib.restore(raw);
      drawings.splice(0, drawings.length);
      for (let i = 0; i < list.length; i++) drawings.push(list[i]);
      if (incoming !== drawings.length) save();
    }
    function syncPriceLines() {
      const keep = new Set();
      for (let i = 0; i < drawings.length; i++) {
        const d = drawings[i];
        if (d.type !== 'hline') continue;
        keep.add(d.id);
        const opt = {
          price: d.a.price,
          color: d.color,
          lineWidth: d.id === selected ? 2 : 1,
          axisLabelVisible: true,
          title: ''
        };
        const line = priceLines.get(d.id);
        if (!line) {
          try { priceLines.set(d.id, series.createPriceLine(opt)); } catch (e) {}
        } else {
          try { line.applyOptions(opt); } catch (e2) {}
        }
      }
      priceLines.forEach(function (line, id) {
        if (keep.has(id)) return;
        try { series.removePriceLine(line); } catch (e) {}
        priceLines.delete(id);
      });
    }
    function sizeCanvas() {
      const w = host.clientWidth;
      const h = host.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const pw = Math.max(1, Math.floor(w * dpr));
      const ph = Math.max(1, Math.floor(h * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      return { w: w, h: h, dpr: dpr };
    }
    function render() {
      const box = sizeCanvas();
      ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
      ctx.clearRect(0, 0, box.w, box.h);
      const map = mapOf();
      const list = draft ? drawings.concat([draftPreview()]) : drawings;
      for (let i = 0; i < list.length; i++) {
        const d = list[i];
        if (!d) continue;
        if (d.type === 'vp') {
          paintVp(d, map, box, d.id === selected || d.preview);
          continue;
        }
        if (d.type === 'hline' && !d.preview) {
          paintAlert(d, map, box);
          continue;
        }
        paint(d, map, box, d.id === selected || d.preview);
        if (!d.preview) paintAlert(d, map, box);
      }
      syncAlertBar();
      if (selected) {
        const sel = find(selected);
        if (sel && sel.type === 'hline') paintHandles(sel, map, box);
      }
      syncPriceLines();
    }
    function draftPreview() {
      if (!draft) return null;
      const b = draft.b || draft.a;
      return {
        id: '',
        type: draft.type,
        color: color,
        a: draft.a,
        b: Lib.pointsNeeded(draft.type) === 2 ? b : null,
        extend: draft.type === 'trend' && extend,
        rows: Lib.clampRows(vpRows),
        preview: true
      };
    }
    function snapTime(time) {
      const bars = getBars();
      const barHit = Lib.nearestBar(bars, time);
      if (!barHit) return time;
      const step = Lib.barStep(bars);
      if (Math.abs(barHit.time - time) <= step / 2) return barHit.time;
      return time;
    }
    function profileFor(d) {
      if (!d || d.type !== 'vp' || !d.b) return null;
      const bars = getBars();
      const t0 = Math.min(d.a.time, d.b.time);
      const t1 = Math.max(d.a.time, d.b.time);
      const rows = Lib.clampRows(d.rows);
      let n = 0;
      let last = null;
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (!b || b.time < t0 || b.time > t1) continue;
        n++;
        last = b;
      }
      const key = [t0, t1, rows, n, last ? last.time : 0, last ? last.volume : 0, last ? last.high : 0, last ? last.low : 0, last ? last.close : 0].join('|');
      if (d._key === key) return d._prof;
      d._key = key;
      d._prof = Lib.fixedProfile(bars, t0, t1, rows);
      return d._prof;
    }
    function profilesNow() {
      const out = {};
      for (let i = 0; i < drawings.length; i++) {
        if (drawings[i].type === 'vp') out[drawings[i].id] = profileFor(drawings[i]);
      }
      return out;
    }
    function cssVar(name) {
      return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }
    function paint(d, map, box, active) {
      const geom = Lib.screenGeom(d, map, box.w, box.h);
      ctx.save();
      ctx.lineWidth = active ? 2 : 1.4;
      ctx.strokeStyle = d.color;
      ctx.fillStyle = d.color;
      ctx.setLineDash(d.preview ? [5, 4] : []);
      for (let i = 0; i < geom.fills.length; i++) {
        const f = geom.fills[i];
        ctx.globalAlpha = 0.22;
        ctx.fillRect(f.x, f.y, f.w, f.h);
      }
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (let i = 0; i < geom.lines.length; i++) {
        const ln = geom.lines[i];
        ctx.moveTo(ln.x1, ln.y1);
        ctx.lineTo(ln.x2, ln.y2);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
      ctx.fillStyle = d.color;
      ctx.textBaseline = 'bottom';
      for (let i = 0; i < geom.labels.length; i++) {
        const lb = geom.labels[i];
        ctx.fillText(lb.text, lb.x, lb.y);
      }
      if (active) paintHandleDots(geom, d.color);
      ctx.restore();
    }
    function paintVp(d, map, box, active) {
      const other = d.b || d.a;
      const xa = map.x(d.a.time);
      const xb = map.x(other.time);
      if (xa == null || xb == null) return;
      const left = Math.min(xa, xb);
      const right = Math.max(xa, xb);
      const span = Math.max(8, right - left);
      const prof = d.preview ? Lib.fixedProfile(getBars(), d.a.time, other.time, d.rows) : profileFor(d);
      const poc = cssVar('--vp-poc') || '#0071e3';
      const va = cssVar('--vp-va') || '#3c3c43';
      const rgb = cssVar('--vp-rgb') || '88, 88, 96';
      ctx.save();
      ctx.lineJoin = 'round';
      if (!prof) {
        const ya = map.y(d.a.price);
        const yb = map.y(other.price);
        const top = ya == null || yb == null ? 24 : Math.min(ya, yb);
        const height = ya == null || yb == null ? 36 : Math.max(18, Math.abs(yb - ya));
        ctx.strokeStyle = poc;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(left + 0.5, top, span, height);
        ctx.setLineDash([]);
        ctx.fillStyle = cssVar('--sub') || '#6e6e73';
        ctx.font = '12px -apple-system, "PingFang SC", sans-serif';
        ctx.textBaseline = 'top';
        ctx.fillText('这段没有K线', left + 6, top + 4);
      } else {
        for (let k = 0; k < prof.rows; k++) {
          const v = prof.vol[k];
          if (!(v > 0)) continue;
          const y1 = map.y(prof.lo + (k + 1) * prof.st);
          const y0 = map.y(prof.lo + k * prof.st);
          if (y1 == null || y0 == null) continue;
          const top = Math.min(y0, y1);
          const full = Math.abs(y0 - y1);
          const gap = full > 3 ? 1 : 0;
          const hh = Math.max(1, full - gap);
          const bw = Math.max(1, span * v / prof.max);
          const inVa = k >= prof.a && k <= prof.z;
          ctx.fillStyle = k === prof.poc ? hexAlpha(poc, 'bf') : ('rgba(' + rgb + ',' + (inVa ? '0.45' : '0.2') + ')');
          ctx.fillRect(left, top + gap * 0.5, bw, hh);
        }
        function across(price, dashed, stroke, width) {
          const y = map.y(price);
          if (y == null) return null;
          ctx.save();
          ctx.strokeStyle = stroke;
          ctx.lineWidth = width;
          ctx.setLineDash(dashed ? [4, 3] : []);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(right, y);
          ctx.stroke();
          ctx.restore();
          return y;
        }
        const yPoc = across(prof.pocP, false, poc, 2);
        const yVah = across(prof.vah, true, va, 1);
        const yVal = across(prof.val, true, va, 1);
        ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
        ctx.textBaseline = 'bottom';
        ctx.textAlign = 'left';
        const lx = Math.min(right + 4, box.w - 86);
        function tag(text, y, fill) {
          if (y == null) return;
          ctx.fillStyle = fill;
          ctx.fillText(text, lx, y - 1);
        }
        tag('POC ' + prof.pocP.toFixed(1), yPoc, poc);
        tag('VAH ' + prof.vah.toFixed(1), yVah, va);
        tag('VAL ' + prof.val.toFixed(1), yVal, va);
        if (active) {
          const yHi = map.y(prof.hi);
          const yLo = map.y(prof.lo);
          if (yHi != null && yLo != null) paintDots([{ x: left, y: (yHi + yLo) / 2 }, { x: right, y: (yHi + yLo) / 2 }], poc);
        }
      }
      ctx.restore();
    }
    function paintDots(points, stroke) {
      for (let i = 0; i < points.length; i++) {
        ctx.beginPath();
        ctx.arc(points[i].x, points[i].y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    }
    function paintHandles(d, map, box) {
      const geom = Lib.screenGeom(d, map, box.w, box.h);
      paintHandleDots(geom, d.color);
    }
    function paintHandleDots(geom, stroke) {
      for (let i = 0; i < geom.handles.length; i++) {
        const hnd = geom.handles[i];
        ctx.beginPath();
        ctx.arc(hnd.x, hnd.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    }
    function hexAlpha(hex, aa) {
      return /^#[0-9a-fA-F]{6}$/.test(hex) ? hex + aa : hex;
    }
    function localXY(e) {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    function applyChartMode() {
      const pan = tool === 'pointer';
      canvas.classList.toggle('on', !pan);
      try {
        chart.applyOptions({
          handleScroll: { vertTouchDrag: false, horzTouchDrag: pan, mouseWheel: pan, pressedMouseMove: pan },
          handleScale: { mouseWheel: pan, pinch: pan, axisPressedMouseMove: { time: pan, price: false } },
          kineticScroll: { touch: false, mouse: false }
        });
      } catch (e) {}
    }
    function setTool(next) {
      tool = next;
      draft = null;
      session = null;
      drag = null;
      if (next !== 'select') selected = null;
      const buttons = bar.querySelectorAll('[data-tool]');
      for (let i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute('aria-pressed', String(buttons[i].getAttribute('data-tool') === next));
      }
      applyChartMode();
      render();
    }
    function selectColor(next) {
      color = next;
      const buttons = bar.querySelectorAll('[data-color]');
      for (let i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute('aria-pressed', String(buttons[i].getAttribute('data-color') === next));
      }
      if (selected) {
        const d = find(selected);
        if (d) { d.color = next; save(); }
      }
      render();
    }
    function deleteSelected() {
      if (!selected) return;
      for (let i = 0; i < drawings.length; i++) {
        if (drawings[i].id === selected) { drawings.splice(i, 1); break; }
      }
      selected = null;
      save();
      render();
    }
    function clearAll() {
      drawings.splice(0, drawings.length);
      selected = null;
      draft = null;
      save();
      render();
    }
    function commit(a, b) {
      let A = a;
      let B = b;
      if (tool === 'vp' && A && B) {
        A = { time: snapTime(A.time), price: A.price };
        B = { time: snapTime(B.time), price: B.price };
      }
      const drawing = Lib.createDrawing(tool, color, A, B, extend, vpRows, armNew);
      if (!drawing) return;
      drawings.push(drawing);
      selected = drawing.id;
      save();
      render();
    }
    function onDown(e) {
      if (tool === 'pointer') return;
      if (e.button != null && e.button !== 0) return;
      const p = localXY(e);
      const pt = readPoint(p.x, p.y);
      if (tool === 'select') {
        const map = mapOf();
        const hit = Lib.hitTest(drawings, p.x, p.y, map, host.clientWidth, host.clientHeight, 8, profilesNow());
        selected = hit ? hit.id : null;
        drag = null;
        if (hit && pt) {
          const d = find(hit.id);
          drag = { id: hit.id, part: hit.part, start: pt, origin: Lib.clone(d) };
        }
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        render();
        return;
      }
      if (!pt) return;
      session = { x: p.x, y: p.y, pt: pt, moved: false, pointerId: e.pointerId };
      if (draft && draft.type === tool) draft.b = pt;
      else if (!draft) draft = { type: tool, a: pt, b: null };
      try { canvas.setPointerCapture(e.pointerId); } catch (err2) {}
      render();
    }
    function onMove(e) {
      if (tool === 'pointer') return;
      const p = localXY(e);
      const pt = readPoint(p.x, p.y);
      if (drag && pt) {
        const origin = drag.origin;
        const cur0 = find(drag.id);
        if (cur0 && cur0.type === 'vp') {
          if (drag.part === 'body') {
            const moved = Lib.translate(origin, pt.time - drag.start.time, 0);
            cur0.a = moved.a;
            cur0.b = moved.b;
          } else {
            const moved = Lib.setPoint(origin, drag.part, { time: snapTime(pt.time), price: origin[drag.part].price });
            cur0.a = moved.a;
            cur0.b = moved.b;
          }
          cur0._key = '';
          render();
          return;
        }
        const cur = find(drag.id);
        if (!cur) { render(); return; }
        if (drag.part === 'body') {
          const moved = Lib.translate(origin, pt.time - drag.start.time, pt.price - drag.start.price);
          cur.a = moved.a;
          cur.b = moved.b;
        } else if (cur.type === 'rect') {
          const moved = Lib.setCorner(origin, drag.part, pt);
          cur.a = moved.a;
          cur.b = moved.b;
        } else {
          const moved = Lib.setPoint(origin, drag.part, pt);
          cur.a = moved.a;
          cur.b = moved.b;
        }
        render();
        return;
      }
      if (!session || e.pointerId !== session.pointerId) return;
      if (Math.hypot(p.x - session.x, p.y - session.y) > 6) session.moved = true;
      if (draft && pt && Lib.pointsNeeded(tool) === 2) draft.b = pt;
      render();
    }
    function onUp(e) {
      if (tool === 'pointer') return;
      if (drag) {
        const cur = find(drag.id);
        if (cur && cur.type === 'vp') {
          cur.a = { time: snapTime(cur.a.time), price: cur.a.price };
          if (cur.b) cur.b = { time: snapTime(cur.b.time), price: cur.b.price };
          cur._key = '';
        }
        if (cur && drag.origin && Alerts && Alerts.isAlertable(cur.type)) {
          const sameA = cur.a.time === drag.origin.a.time && cur.a.price === drag.origin.a.price;
          const sameB = !cur.b || !drag.origin.b || (cur.b.time === drag.origin.b.time && cur.b.price === drag.origin.b.price);
          if ((!sameA || !sameB) && cur.alertTriggered) {
            cur.alertTriggered = false;
            cur.alertTriggeredAt = 0;
          }
        }
        drag = null;
        save();
        render();
        return;
      }
      if (!session || e.pointerId !== session.pointerId) return;
      const p = localXY(e);
      const pt = readPoint(p.x, p.y) || session.pt;
      const moved = session.moved;
      session = null;
      const need = Lib.pointsNeeded(tool);
      if (need === 1) {
        commit(pt, null);
        draft = null;
        return;
      }
      if (!draft) return;
      if (moved && draft.a && pt && Lib.createDrawing(tool, color, draft.a, pt, extend, vpRows)) {
        commit(draft.a, pt);
        draft = null;
        return;
      }
      if (!draft.b) {
        draft.b = null;
        render();
        return;
      }
      if (Lib.createDrawing(tool, color, draft.a, pt, extend, vpRows)) commit(draft.a, pt);
      draft = null;
    }
    function paintBell(x, y, dim, checked) {
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = dim ? 0.4 : 1;
      ctx.fillStyle = '#f5c451';
      ctx.strokeStyle = '#1d1d1f';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-6, 4);
      ctx.quadraticCurveTo(-6, -6, 0, -7);
      ctx.quadraticCurveTo(6, -6, 6, 4);
      ctx.lineTo(-6, 4);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 6, 2.2, 0, Math.PI * 2);
      ctx.fill();
      if (checked) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#2ee59d';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(6, -8);
        ctx.lineTo(10, -4);
        ctx.lineTo(16, -12);
        ctx.stroke();
      }
      ctx.restore();
    }
    function paintAlert(d, map, box) {
      if (!Alerts || !Alerts.isAlertable(d.type) || !d.alertEnabled) return;
      const now = Date.now();
      const flashing = d._flashUntil > now;
      if (flashing) {
        const geom = Lib.screenGeom(d, map, box.w, box.h);
        ctx.save();
        ctx.strokeStyle = d.color;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 4;
        ctx.beginPath();
        for (let i = 0; i < geom.lines.length; i++) {
          ctx.moveTo(geom.lines[i].x1, geom.lines[i].y1);
          ctx.lineTo(geom.lines[i].x2, geom.lines[i].y2);
        }
        ctx.stroke();
        ctx.restore();
      }
      const yPrice = d.type === 'trend' ? (Alerts.priceAt(d, now / 1000) || d.a.price) : d.a.price;
      const y = map.y(yPrice);
      if (y == null) return;
      let x = map.x(d.a.time);
      if (x == null || !Number.isFinite(x)) x = 28;
      if (d.type === 'trend' && d.b) {
        const x2 = map.x(d.b.time);
        if (x2 != null) x = (x + x2) / 2;
      } else if (d.type === 'hray') x += 18;
      x = Math.max(16, Math.min(box.w - 36, x));
      const by = Math.max(14, Math.min(box.h - 14, y - 16));
      paintBell(x, by, d.alertTriggered && !flashing, d.alertTriggered === true);
    }
    function loadPrefs() {
      if (!Alerts) return;
      try {
        const raw = JSON.parse(localStorage.getItem(Alerts.PREF_KEY) || '{}');
        if (raw && raw.armNew === false) armNew = false;
        if (raw && raw.soundOn === false) soundOn = false;
        const n = Number(raw && raw.bufferPct);
        if (n >= 0.05 && n <= 2) bufferPct = n;
      } catch (e) {}
    }
    function savePrefs() {
      if (!Alerts) return;
      try {
        localStorage.setItem(Alerts.PREF_KEY, JSON.stringify({ armNew: armNew, soundOn: soundOn, bufferPct: bufferPct }));
      } catch (e) {}
    }
    function unlockAudio() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    }
    function chime() {
      if (!soundOn || !audioCtx) return;
      const t0 = audioCtx.currentTime;
      function tone(freq, when) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, when);
        gain.gain.exponentialRampToValueAtTime(0.18, when + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.28);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(when);
        osc.stop(when + 0.3);
      }
      tone(880, t0);
      tone(1320, t0 + 0.16);
    }
    function fmtPx(n) {
      if (!Number.isFinite(n)) return '—';
      return n.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    }
    function ensureToastRoot() {
      let root = document.getElementById('alert-toasts');
      if (root) return root;
      root = document.createElement('div');
      root.id = 'alert-toasts';
      root.className = 'alert-toasts';
      root.setAttribute('aria-live', 'assertive');
      document.body.appendChild(root);
      return root;
    }
    function showToast(title, body) {
      const root = ensureToastRoot();
      const node = document.createElement('div');
      node.className = 'alert-toast';
      node.setAttribute('role', 'status');
      const text = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = title;
      const sub = document.createElement('span');
      sub.textContent = body;
      text.append(strong, sub);
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '关闭';
      close.addEventListener('click', function () { node.remove(); });
      node.append(text, close);
      root.appendChild(node);
      setTimeout(function () { if (node.isConnected) node.remove(); }, 8000);
    }
    function syncRecent() {
      const pop = alertUi.pop;
      if (!pop) return;
      pop.replaceChildren();
      if (!recent.length) {
        const empty = document.createElement('p');
        empty.textContent = '还没有提醒';
        pop.appendChild(empty);
        return;
      }
      recent.forEach(function (item) {
        const row = document.createElement('p');
        const strong = document.createElement('strong');
        strong.textContent = item.title;
        const sub = document.createElement('span');
        sub.textContent = item.body;
        row.append(strong, sub);
        pop.appendChild(row);
      });
    }
    function announce(drawing, direction, level, price, now, tag) {
      if (!Alerts) return;
      const title = (tag ? tag + ' · ' : '') + Alerts.label(drawing.type, direction);
      const body = '目标 ' + fmtPx(level) + ' · 触发 ' + fmtPx(price) + ' · ' + Alerts.clock8(now);
      recent.unshift({ title: title, body: body, at: now });
      if (recent.length > 20) recent.pop();
      showToast(title, body);
      if (soundOn) chime();
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try { new Notification(title, { body: body, tag: drawing.id || 'line-alert' }); } catch (e) {}
      }
      syncRecent();
    }
    function onPrice(price, nowMs, meta) {
      if (!Alerts) return;
      const curr = Number(price);
      const now = nowMs > 0 ? nowMs : Date.now();
      if (!(curr > 0)) return;
      const prev = prevPrice;
      prevPrice = curr;
      const nowSec = now / 1000;
      let changed = false;
      let flashed = false;
      for (let i = 0; i < drawings.length; i++) {
        const d = drawings[i];
        if (!Alerts.isAlertable(d.type)) continue;
        const level = Alerts.priceAt(d, nowSec);
        const result = Alerts.evaluate(d, prev, curr, now, level, { buffer: bufferPct / 100 });
        if (result.alert.alertTriggered !== d.alertTriggered || result.alert.alertTriggeredAt !== d.alertTriggeredAt) {
          d.alertTriggered = result.alert.alertTriggered;
          d.alertTriggeredAt = result.alert.alertTriggeredAt;
          changed = true;
        }
        if (!result.fire) continue;
        d._flashUntil = now + 1200;
        flashed = true;
        announce(d, result.direction, level, curr, now, meta && meta.simulated ? '模拟' : '');
      }
      if (changed) save();
      if (flashed || changed) {
        render();
        if (flashed) {
          clearTimeout(flashTimer);
          flashTimer = setTimeout(render, 1200);
        }
      }
    }
    function setMode(mode) {
      const d = selected ? find(selected) : null;
      if (!d || !Alerts || !Alerts.isAlertable(d.type)) return;
      d.alertMode = mode === 'repeat' ? 'repeat' : 'once';
      save();
      syncAlertBar();
    }
    function syncAlertBar() {
      const d = selected ? find(selected) : null;
      const on = !!(d && Alerts && Alerts.isAlertable(d.type));
      if (alertUi.box) alertUi.box.hidden = !on;
      if (!on) return;
      if (alertUi.enabled) alertUi.enabled.setAttribute('aria-pressed', String(d.alertEnabled === true));
      if (alertUi.once) alertUi.once.setAttribute('aria-pressed', String(d.alertMode !== 'repeat'));
      if (alertUi.repeat) alertUi.repeat.setAttribute('aria-pressed', String(d.alertMode === 'repeat'));
      if (alertUi.reset) alertUi.reset.disabled = d.alertTriggered !== true;
    }
    function syncNotify() {
      if (!alertUi.notify) return;
      const perm = typeof Notification === 'undefined' ? 'denied' : Notification.permission;
      alertUi.notify.setAttribute('aria-pressed', String(perm === 'granted'));
      alertUi.notify.textContent = perm === 'granted' ? '通知已开' : perm === 'denied' ? '通知被拒' : '系统通知';
    }
    function buildBar() {
      bar.replaceChildren();
      Lib.TOOLS.forEach(function (id) {
        const meta = LABELS[id];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = meta[0];
        btn.title = meta[1];
        btn.setAttribute('data-tool', id);
        btn.setAttribute('aria-pressed', String(id === 'pointer'));
        btn.addEventListener('click', function () { setTool(id); });
        bar.appendChild(btn);
      });
      const mag = toggle('磁吸', '吸附到那根 K 线的开高低收', function (on) { magnet = on; });
      const ext = toggle('延伸', '趋势线向两端延伸', function (on) { extend = on; if (selected) { const d = find(selected); if (d && d.type === 'trend') { d.extend = on; save(); render(); } } });
      bar.appendChild(mag);
      bar.appendChild(ext);
      const rowsBox = document.createElement('span');
      rowsBox.className = 'vp-rows';
      const dec = document.createElement('button');
      dec.type = 'button';
      dec.textContent = '−';
      dec.title = '减少成交量分布的层数';
      const inc = document.createElement('button');
      inc.type = 'button';
      inc.textContent = '+';
      inc.title = '增加成交量分布的层数';
      rowsText = document.createElement('span');
      rowsText.textContent = vpRows + '层';
      rowsText.title = '固定 VP 的价格分层，默认 24，和主图成交量分布一样';
      function nudge(delta) {
        vpRows = Lib.clampRows(vpRows + delta);
        rowsText.textContent = vpRows + '层';
        if (!selected) return;
        const d = find(selected);
        if (!d || d.type !== 'vp') return;
        d.rows = vpRows;
        d._key = '';
        save();
        render();
      }
      dec.addEventListener('click', function () { nudge(-4); });
      inc.addEventListener('click', function () { nudge(4); });
      rowsBox.appendChild(dec);
      rowsBox.appendChild(rowsText);
      rowsBox.appendChild(inc);
      bar.appendChild(rowsBox);
      Lib.COLORS.forEach(function (c, i) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'swatch';
        btn.title = '颜色';
        btn.setAttribute('data-color', c);
        btn.setAttribute('aria-pressed', String(i === 0));
        btn.setAttribute('aria-label', '颜色 ' + (i + 1));
        btn.style.background = c;
        btn.addEventListener('click', function () { selectColor(c); });
        bar.appendChild(btn);
      });
      loadPrefs();
      const arm = toggle('新画线开提醒', '新画的水平线、射线和趋势线立刻打开提醒', function (on) {
        armNew = on;
        savePrefs();
      });
      arm.setAttribute('aria-pressed', String(armNew));
      alertUi.arm = arm;
      bar.appendChild(arm);
      const sound = toggle('声音', '触及画线时播放提示音', function (on) {
        soundOn = on;
        savePrefs();
      });
      sound.setAttribute('aria-pressed', String(soundOn));
      alertUi.sound = sound;
      bar.appendChild(sound);
      const test = document.createElement('button');
      test.type = 'button';
      test.textContent = '测试提醒';
      test.title = '试听声音，并弹出一条测试横幅';
      test.addEventListener('click', function () {
        unlockAudio();
        announce({ id: 'test', type: 'hline' }, 'up', 100, 100.1, Date.now(), '测试');
      });
      bar.appendChild(test);
      const notify = document.createElement('button');
      notify.type = 'button';
      notify.textContent = '系统通知';
      notify.title = '允许浏览器在这个标签页退到后台时弹出通知';
      notify.addEventListener('click', function () {
        if (typeof Notification === 'undefined') return;
        Notification.requestPermission().then(syncNotify);
      });
      alertUi.notify = notify;
      bar.appendChild(notify);
      const recentBtn = document.createElement('button');
      recentBtn.type = 'button';
      recentBtn.textContent = '最近提醒';
      recentBtn.title = '最近触发的提醒';
      recentBtn.setAttribute('aria-expanded', 'false');
      const pop = document.createElement('div');
      pop.className = 'alert-pop';
      pop.hidden = true;
      alertUi.pop = pop;
      recentBtn.addEventListener('click', function () {
        pop.hidden = !pop.hidden;
        recentBtn.setAttribute('aria-expanded', String(!pop.hidden));
        if (!pop.hidden) syncRecent();
      });
      const recentWrap = document.createElement('span');
      recentWrap.className = 'alert-recent';
      recentWrap.append(recentBtn, pop);
      bar.appendChild(recentWrap);
      const box = document.createElement('span');
      box.className = 'alert-box';
      box.hidden = true;
      const enabled = toggle('提醒', '这条线触及或穿过时提醒', function (on) {
        const d = selected ? find(selected) : null;
        if (!d) return;
        d.alertEnabled = on;
        if (!on) { d.alertTriggered = false; d.alertTriggeredAt = 0; }
        save();
        render();
      });
      const once = document.createElement('button');
      once.type = 'button';
      once.textContent = '仅一次';
      once.title = '触发后就停，直到按重置提醒';
      once.addEventListener('click', function () { setMode('once'); });
      const repeat = document.createElement('button');
      repeat.type = 'button';
      repeat.textContent = '每次';
      repeat.title = '触发后再过 15 秒，或价格离开这条线达到离开百分比，可以再响';
      repeat.addEventListener('click', function () { setMode('repeat'); });
      const away = document.createElement('label');
      away.className = 'alert-away';
      away.append('离开');
      const awayInput = document.createElement('input');
      awayInput.type = 'number';
      awayInput.min = '0.05';
      awayInput.max = '2';
      awayInput.step = '0.05';
      awayInput.value = String(bufferPct);
      awayInput.title = '价格离开画线多少百分比后，每次提醒可以再响';
      awayInput.addEventListener('change', function () {
        const n = Number(awayInput.value);
        bufferPct = n >= 0.05 && n <= 2 ? n : 0.15;
        awayInput.value = String(bufferPct);
        savePrefs();
      });
      away.append(awayInput, '%');
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.textContent = '重置提醒';
      reset.title = '这条线已经响过，按这里重新打开';
      reset.disabled = true;
      reset.addEventListener('click', function () {
        const d = selected ? find(selected) : null;
        if (!d) return;
        d.alertTriggered = false;
        d.alertTriggeredAt = 0;
        save();
        render();
      });
      alertUi.box = box;
      alertUi.enabled = enabled;
      alertUi.once = once;
      alertUi.repeat = repeat;
      alertUi.reset = reset;
      box.append(enabled, once, repeat, away, reset);
      bar.appendChild(box);
      syncNotify();
      syncRecent();
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '删除';
      del.title = '删除选中的画线';
      del.addEventListener('click', deleteSelected);
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.textContent = '清空';
      clr.title = '清空全部画线，再按一次确认';
      clr.addEventListener('click', function () {
        const now = Date.now();
        if (now - clearArm > 1800) {
          clearArm = now;
          clr.textContent = '确认';
          if (rafNote) clearTimeout(rafNote);
          rafNote = setTimeout(function () { clr.textContent = '清空'; }, 1800);
          return;
        }
        clearArm = 0;
        clr.textContent = '清空';
        clearAll();
      });
      bar.appendChild(del);
      bar.appendChild(clr);
    }
    function toggle(text, title, onChange) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.title = title;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function () {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        btn.setAttribute('aria-pressed', String(on));
        onChange(on);
      });
      return btn;
    }
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', function () {
      if (drag) save();
      session = null;
      drag = null;
    });
    document.addEventListener('keydown', function (e) {
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') setTool('pointer');
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        deleteSelected();
      }
    });
    try { chart.timeScale().subscribeVisibleLogicalRangeChange(function () { render(); }); } catch (e) {}
    document.addEventListener('pointerdown', unlockAudio);
    buildBar();
    load();
    applyChartMode();
    render();

    const api = {
      render: render,
      onPrice: onPrice,
      primePrice: function (price) {
        const n = Number(price);
        if (n > 0) prevPrice = n;
      },
      placeLine: function (spec) {
        const specIn = spec || {};
        const drawing = Lib.createDrawing(specIn.type, specIn.color || color, specIn.a, specIn.b || null, specIn.extend === true, vpRows, specIn.alertEnabled !== false);
        if (!drawing) return null;
        drawings.push(drawing);
        selected = drawing.id;
        save();
        render();
        return drawing.id;
      },
      status: function () {
        return {
          tool: tool,
          count: drawings.length,
          selected: selected,
          types: drawings.map(function (d) { return d.type; }),
          magnet: magnet,
          armed: drawings.filter(function (d) { return d.alertEnabled && !d.alertTriggered; }).length,
          triggered: drawings.filter(function (d) { return d.alertTriggered; }).length
        };
      }
    };
    if (typeof window !== 'undefined') {
      window.__drawStatus = api.status;
      window.__drawApi = api;
    }
    return api;
  }

  return { attach: attach };
});
