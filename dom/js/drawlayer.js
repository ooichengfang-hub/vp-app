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
    rect: ['矩形', '矩形区间，点两次或按住拖'],
    fib: ['斐波', '斐波那契回撤，先点起点再点终点']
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
    let selected = null;
    let draft = null;
    let session = null;
    let drag = null;
    let clearArm = 0;
    let rafNote = 0;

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
      const list = Lib.restore(raw);
      drawings.splice(0, drawings.length);
      for (let i = 0; i < list.length; i++) drawings.push(list[i]);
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
        if (d.type === 'hline' && !d.preview) {
          if (d.id === selected) paintHandles(d, map, box);
          continue;
        }
        paint(d, map, box, d.id === selected || d.preview);
      }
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
        preview: true
      };
    }
    function paint(d, map, box, active) {
      const geom = Lib.screenGeom(d, map, box.w, box.h);
      ctx.save();
      ctx.lineWidth = active ? 2 : 1.4;
      ctx.strokeStyle = d.color;
      ctx.fillStyle = hexAlpha(d.color, d.type === 'fib' ? '22' : '33');
      ctx.setLineDash(d.preview ? [5, 4] : []);
      for (let i = 0; i < geom.fills.length; i++) {
        const f = geom.fills[i];
        ctx.globalAlpha = d.type === 'fib' ? 0.18 : 0.22;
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
          handleScroll: pan,
          handleScale: pan,
          kineticScroll: { touch: pan, mouse: false }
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
      const drawing = Lib.createDrawing(tool, color, a, b, extend);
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
        const hit = Lib.hitTest(drawings, p.x, p.y, map, host.clientWidth, host.clientHeight, 8);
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
        if (drag.part === 'body') {
          const moved = Lib.translate(origin, pt.time - drag.start.time, pt.price - drag.start.price);
          const cur = find(drag.id);
          if (cur) {
            cur.a = moved.a;
            cur.b = moved.b;
          }
        } else {
          const moved = Lib.setPoint(origin, drag.part, pt);
          const cur = find(drag.id);
          if (cur) {
            cur.a = moved.a;
            cur.b = moved.b;
          }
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
      if (moved && draft.a && pt && Lib.createDrawing(tool, color, draft.a, pt, extend)) {
        commit(draft.a, pt);
        draft = null;
        return;
      }
      if (!draft.b) {
        draft.b = null;
        render();
        return;
      }
      if (Lib.createDrawing(tool, color, draft.a, pt, extend)) commit(draft.a, pt);
      draft = null;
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
    buildBar();
    load();
    applyChartMode();
    render();

    const api = {
      render: render,
      status: function () {
        return {
          tool: tool,
          count: drawings.length,
          selected: selected,
          types: drawings.map(function (d) { return d.type; }),
          magnet: magnet
        };
      }
    };
    if (typeof window !== 'undefined') window.__drawStatus = api.status;
    return api;
  }

  return { attach: attach };
});
