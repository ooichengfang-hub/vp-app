'use strict';
(function () {
  const S = window.SWEEP;
  const LW = window.LightweightCharts;
  const STORE = 'sweep-v1';
  const $ = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(location.search);
  const saved = loadSettings();

  const state = {
    tf: TFS_OK(params.get('tf')) || '15m',
    sample: params.get('sample') === '1',
    settings: saved,
    bars: [],
    source: '',
    openLast: true,
    result: { sweeps: [], levels: [], pending: [], boxes: [] },
    selected: null,
    hover: null,
    banner: '',
    gen: 0,
    sockets: [],
    charts: null,
    sync: false
  };

  function TFS_OK(id) {
    return S.TFS.some(function (tf) { return tf.id === id; }) ? id : '';
  }
  function loadSettings() {
    try { return S.settings(JSON.parse(localStorage.getItem(STORE) || '{}')); }
    catch (e) { return S.settings({}); }
  }
  function saveSettings() {
    try { localStorage.setItem(STORE, JSON.stringify(state.settings)); } catch (e) {}
  }
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function fmt(n) {
    if (!(n > 0) && n !== 0) return '—';
    return n.toLocaleString('zh-CN', { maximumFractionDigits: n >= 100 ? 1 : 2 });
  }
  function clock(sec) {
    const d = new Date((Number(sec) + 8 * 3600) * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    const day = p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
    return S.tfById(state.tf).sec >= 86400 ? day.slice(0, 5) : day;
  }
  function setBanner(text) {
    state.banner = text || '';
    $('banner').hidden = !text;
    $('banner-text').textContent = text || '';
  }
  function setConn(mode, text) {
    $('conn').dataset.mode = mode;
    $('conn').textContent = text;
  }
  function biasName(bias) { return bias === 'bull' ? '看涨' : '看跌'; }
  function kindName(kind) { return kind === 'retest' ? '突破回踩' : '插针'; }

  function applyControls() {
    const modes = $('modes').querySelectorAll('button');
    for (let i = 0; i < modes.length; i++) modes[i].setAttribute('aria-pressed', String(modes[i].dataset.mode === state.settings.mode));
    $('len').value = String(state.settings.len);
    $('max-bars').value = String(state.settings.maxBars);
    $('extend').checked = state.settings.extend;
    $('show-levels').checked = state.settings.showLevels;
  }
  function readControls() {
    state.settings = S.settings({
      mode: state.settings.mode,
      len: $('len').value,
      maxBars: $('max-bars').value,
      extend: $('extend').checked,
      showLevels: $('show-levels').checked,
      openLast: state.openLast
    });
    $('len').value = String(state.settings.len);
    $('max-bars').value = String(state.settings.maxBars);
    saveSettings();
    recompute(false);
  }

  async function getText(url) {
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); }
    catch (e) { const err = new Error('没有读到 HTTP 状态'); err.network = true; throw err; }
    const text = await res.text();
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const body = JSON.parse(text); if (body && body.msg) msg = body.msg; } catch (e2) {}
      const err = new Error(msg); err.status = res.status; throw err;
    }
    return text;
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function fetchPages(makeUrl) {
    const tf = S.tfById(state.tf);
    const pages = tf.sec <= 60 ? 3 : tf.sec >= 86400 ? 1 : 2;
    const chunks = [];
    let end = null;
    for (let i = 0; i < pages; i++) {
      const text = await getText(makeUrl(tf.id, 500, end));
      const parsed = S.parseKlines(text);
      if (parsed.error) throw new Error(parsed.error);
      if (!parsed.bars.length) break;
      chunks.unshift(parsed.bars);
      end = parsed.bars[0].time * 1000 - 1;
      if (parsed.bars.length < 500) break;
      if (i + 1 < pages) await sleep(200);
    }
    const out = [];
    const seen = new Set();
    for (let i = 0; i < chunks.length; i++) for (let j = 0; j < chunks[i].length; j++) {
      if (seen.has(chunks[i][j].time)) continue;
      seen.add(chunks[i][j].time);
      out.push(chunks[i][j]);
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }

  function chartOpts() {
    return {
      autoSize: true,
      layout: { background: { color: 'rgba(0,0,0,0)' }, textColor: cssVar('--sub') || '#6e6e73', fontFamily: '-apple-system, "PingFang SC", sans-serif', fontSize: 12 },
      grid: { vertLines: { color: cssVar('--grid') }, horzLines: { color: cssVar('--grid') } },
      rightPriceScale: { borderVisible: false, minimumWidth: 96 },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 8 },
      crosshair: { mode: 0 },
      handleScroll: { vertTouchDrag: false },
      kineticScroll: { touch: false, mouse: false },
      localization: { locale: 'zh-CN', timeFormatter: function (time) { return clock(time); } }
    };
  }
  function ensureChart() {
    if (state.charts) return state.charts;
    const chart = LW.createChart($('price'), chartOpts());
    const candles = chart.addCandlestickSeries({
      upColor: cssVar('--bid') || '#0f9d58', downColor: cssVar('--ask') || '#d7263d', borderVisible: false,
      wickUpColor: cssVar('--bid') || '#0f9d58', wickDownColor: cssVar('--ask') || '#d7263d'
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(function () { paint(); });
    chart.subscribeCrosshairMove(function (param) {
      state.hover = param && typeof param.time === 'number' ? param.time : null;
      showReadout(state.hover);
    });
    state.charts = { chart: chart, candles: candles };
    return state.charts;
  }

  function recompute(resetRange) {
    state.result = S.detect(state.bars, Object.assign({}, state.settings, { openLast: state.openLast && !state.sample }));
    const charts = ensureChart();
    charts.candles.setData(state.bars.map(function (b) {
      return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
    }));
    if (resetRange && state.bars.length) {
      const n = state.bars.length;
      const keep = S.tfById(state.tf).sec >= 86400 ? Math.min(n, 180) : Math.min(n, 160);
      charts.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - keep), to: n + 3 });
    }
    const last = state.bars.length ? state.bars[state.bars.length - 1] : null;
    $('last').textContent = last ? fmt(last.close) : '—';
    const count = state.result.sweeps.length;
    const live = state.result.sweeps.some(function (s) { return s.provisional; });
    $('sweep-now').textContent = '扫单 ' + count + (live ? ' · 未收盘' : '');
    paintList();
    paintLevels();
    paint();
    showReadout(state.hover);
  }
  function barAt(time) {
    for (let i = state.bars.length - 1; i >= 0; i--) if (state.bars[i].time === time) return state.bars[i];
    return null;
  }
  function sweepsAt(time) {
    const out = [];
    for (let i = 0; i < state.result.sweeps.length; i++) if (state.result.sweeps[i].time === time) out.push(state.result.sweeps[i]);
    return out;
  }
  function showReadout(time) {
    const node = $('readout');
    const bar = time == null ? null : barAt(time);
    if (!bar) { node.textContent = '移动光标看这一根'; return; }
    const hits = sweepsAt(time);
    const extra = hits.map(function (s) {
      return biasName(s.bias) + kindName(s.kind) + ' ' + fmt(s.level) + (s.provisional ? ' 未收盘' : '');
    }).join(' · ');
    node.textContent = [clock(time), '开 ' + fmt(bar.open), '高 ' + fmt(bar.high), '低 ' + fmt(bar.low), '收 ' + fmt(bar.close), extra].filter(Boolean).join(' · ');
  }

  function paintList() {
    const list = $('sweep-list');
    list.replaceChildren();
    const recent = state.result.sweeps.slice(-24).reverse();
    if (!recent.length) {
      const li = document.createElement('li');
      li.textContent = '这段还没有扫单';
      list.appendChild(li);
      return;
    }
    recent.forEach(function (sweep) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = sweep.bias;
      if (state.selected === sweep.id) btn.setAttribute('aria-current', 'true');
      const title = document.createElement('strong');
      title.textContent = clock(sweep.time) + '  ' + biasName(sweep.bias) + ' · ' + kindName(sweep.kind) + (sweep.provisional ? ' · 未收盘' : '');
      const sub = document.createElement('span');
      sub.textContent = '水平 ' + fmt(sweep.level) + ' · 区间 ' + fmt(sweep.bottom) + ' – ' + fmt(sweep.top) + ' · ' + (sweep.mitigated ? '已回补' : '有效');
      btn.append(title, sub);
      btn.addEventListener('click', function () { focusSweep(sweep); });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }
  function paintLevels() {
    const last = state.bars.length ? state.bars[state.bars.length - 1].close : null;
    if (last == null) { $('levels').textContent = '—'; return; }
    const near = S.nearest(state.result.levels, last);
    const lines = [];
    lines.push(near.high ? '上方未扫 ' + fmt(near.high.price) : '上方没有未扫高点');
    lines.push(near.low ? '下方未扫 ' + fmt(near.low.price) : '下方没有未扫低点');
    if (state.result.pending.length) lines.push('还有 ' + state.result.pending.length + ' 个水平在等回踩');
    $('levels').textContent = lines.join('\n');
  }
  function focusSweep(sweep) {
    state.selected = sweep.id;
    const n = state.bars.length;
    if (state.charts && n) {
      state.charts.chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, sweep.index - 40),
        to: Math.min(n + 3, sweep.index + 50)
      });
      try { state.charts.chart.setCrosshairPosition(sweep.level, sweep.time, state.charts.candles); } catch (e) {}
    }
    paintList();
    paint();
  }

  function sizeCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const pw = Math.max(1, Math.floor(w * dpr)), ph = Math.max(1, Math.floor(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function paint() {
    if (!state.charts) return;
    const box = sizeCanvas($('overlay'));
    const ctx = box.ctx;
    const ts = state.charts.chart.timeScale();
    const series = state.charts.candles;
    const ask = cssVar('--ask') || '#d7263d';
    const bid = cssVar('--bid') || '#0f9d58';
    const spacing = Math.max(2, ts.options().barSpacing || 8);
    const sec = S.tfById(state.tf).sec;
    const plotRight = Math.max(0, box.w - 100);
    function xAt(time) {
      const x = ts.timeToCoordinate(time);
      return typeof x === 'number' ? x : null;
    }
    function yAt(price) {
      const y = series.priceToCoordinate(price);
      return typeof y === 'number' ? y : null;
    }
    function colorOf(bias) { return bias === 'bull' ? bid : ask; }

    if (state.settings.showLevels) {
      const drawLevel = function (level, dash) {
        const y = yAt(level.price);
        const x = xAt(level.pivotTime);
        if (y == null) return;
        ctx.save();
        ctx.strokeStyle = level.side === 'high' ? ask : bid;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x == null ? 0 : x, y);
        ctx.lineTo(plotRight, y);
        ctx.stroke();
        ctx.restore();
      };
      for (let i = 0; i < state.result.levels.length; i++) drawLevel(state.result.levels[i], [2, 4]);
      for (let i = 0; i < state.result.pending.length; i++) drawLevel(state.result.pending[i], [6, 4]);
    }

    for (let i = 0; i < state.result.sweeps.length; i++) {
      const sweep = state.result.sweeps[i];
      const color = colorOf(sweep.bias);
      const x0 = xAt(sweep.pivotTime);
      const x1 = xAt(sweep.time);
      const yLevel = yAt(sweep.level);
      const yExtreme = yAt(sweep.extreme);
      const endBar = state.bars[Math.min(state.bars.length - 1, sweep.boxEnd)];
      const x2 = endBar ? xAt(endBar.time) : x1;
      const aidBar = state.bars[sweep.index + 3];
      const aidTime = aidBar ? aidBar.time : sweep.time + 3 * sec;
      const xAid = xAt(aidTime);
      if (sweep.id === state.selected && x1 != null) {
        ctx.save();
        ctx.globalAlpha = 0.12;
        ctx.fillStyle = color;
        ctx.fillRect(x1 - spacing, 0, spacing * 2, box.h);
        ctx.restore();
      }
      if (yLevel != null && yExtreme != null && x1 != null && x2 != null) {
        const left = Math.min(x1, x2) - spacing * 0.45;
        const right = Math.max(x1, x2) + spacing * 0.45;
        const top = Math.min(yLevel, yExtreme);
        const height = Math.max(1, Math.abs(yExtreme - yLevel));
        ctx.save();
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = color;
        ctx.fillRect(left, top, Math.max(spacing, right - left), height);
        ctx.globalAlpha = sweep.id === state.selected ? 0.95 : 0.7;
        ctx.strokeStyle = color;
        ctx.lineWidth = sweep.id === state.selected ? 1.5 : 1;
        ctx.strokeRect(left, top, Math.max(spacing, right - left), height);
        ctx.restore();
      }
      if (yLevel != null && x1 != null) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(sweep.kind === 'retest' ? [7, 4] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(x0 == null ? 0 : x0, yLevel);
        ctx.lineTo(x1, yLevel);
        ctx.stroke();
        ctx.restore();
      }
      if (x1 != null && yLevel != null && yExtreme != null) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x1, yLevel);
        ctx.lineTo(x1, yExtreme);
        ctx.stroke();
        ctx.restore();
      }
      if (yExtreme != null && x1 != null) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, yExtreme);
        ctx.lineTo(xAid == null ? x1 + spacing * 3 : xAid, yExtreme);
        ctx.stroke();
        ctx.restore();
      }
      if (sweep.provisional && x1 != null && yExtreme != null) {
        ctx.save();
        ctx.fillStyle = color;
        ctx.font = '12px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('未收盘', x1 + 6, yExtreme + (sweep.bias === 'bear' ? -6 : 14));
        ctx.restore();
      }
    }
  }

  function upsert(bar, closed) {
    if (!state.bars.length || bar.time > state.bars[state.bars.length - 1].time) state.bars.push(bar);
    else if (bar.time === state.bars[state.bars.length - 1].time) state.bars[state.bars.length - 1] = bar;
    else return;
    state.openLast = !closed;
    recompute(false);
  }
  function closeSockets() {
    state.sockets.forEach(function (stop) { try { stop(); } catch (e) {} });
    state.sockets = [];
  }
  function openLive() {
    closeSockets();
    const tf = S.tfById(state.tf);
    const gen = state.gen;
    let ws, timer = 0, attempt = 0, closed = false;
    function connect() {
      if (closed || gen !== state.gen) return;
      try { ws = new WebSocket(S.wsUrl(tf.id)); }
      catch (e) { schedule(); return; }
      ws.onopen = function () { attempt = 0; setConn('ok', '实时 · 已连接'); };
      ws.onmessage = function (ev) {
        if (state.sample || gen !== state.gen) return;
        const parsed = S.parseKlineEvent(ev.data, tf.id);
        if (parsed) upsert(parsed.bar, parsed.closed);
      };
      ws.onclose = function () { if (!closed && gen === state.gen) schedule(); };
      ws.onerror = function () {};
    }
    function schedule() {
      attempt++;
      setConn('bad', '实时重连');
      timer = setTimeout(connect, Math.min(15000, 500 * Math.pow(2, Math.min(attempt, 5))));
    }
    connect();
    state.sockets.push(function () { closed = true; clearTimeout(timer); if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} } });
  }

  async function load() {
    const gen = ++state.gen;
    const tf = S.tfById(state.tf);
    ensureChart();
    closeSockets();
    for (let i = 0; i < $('tfs').children.length; i++) {
      $('tfs').children[i].setAttribute('aria-pressed', String($('tfs').children[i].dataset.tf === tf.id));
    }
    if (state.sample) {
      state.bars = S.sampleBars();
      state.source = 'sample';
      state.openLast = false;
      setBanner('演示数据，不是交易所行情。用来看版式。');
      setConn('bad', '演示');
      recompute(true);
      return;
    }
    setBanner('');
    setConn('wait', '读取历史');
    let note = '';
    try {
      state.bars = await fetchPages(S.perpUrl);
      state.source = 'perp';
    } catch (e) {
      if (gen !== state.gen) return;
      note = e.status === 451 || e.network
        ? '合约 K 线没有读到（fapi 常被拒绝，浏览器报不出 HTTP 451）。下面改用 data-api.binance.vision 的现货 K 线。实时仍听 U 本位 /market，价格可能和现货不完全一样。'
        : ('合约 K 线：' + (e.message || '没读到') + '。尝试现货 K 线。');
      try {
        state.bars = await fetchPages(S.visionUrl);
        state.source = 'spot';
      } catch (e2) {
        if (gen !== state.gen) return;
        state.bars = [];
        state.source = '';
        note += ' 现货 K 线也没有读到：' + (e2.message || '');
      }
    }
    if (gen !== state.gen) return;
    state.openLast = state.bars.length > 0;
    setBanner(note);
    recompute(true);
    openLive();
    if (state.source) setConn('wait', '连接实时');
  }

  function buildControls() {
    const tfs = $('tfs');
    S.TFS.forEach(function (tf) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tf = tf.id;
      btn.textContent = tf.label;
      btn.setAttribute('aria-pressed', String(tf.id === state.tf));
      btn.addEventListener('click', function () {
        if (state.tf === tf.id) return;
        state.tf = tf.id;
        state.selected = null;
        load();
      });
      tfs.appendChild(btn);
    });
    $('modes').addEventListener('click', function (e) {
      const btn = e.target.closest('button');
      if (!btn || !btn.dataset.mode) return;
      state.settings.mode = btn.dataset.mode;
      saveSettings();
      applyControls();
      recompute(false);
    });
    $('len').addEventListener('change', readControls);
    $('max-bars').addEventListener('change', readControls);
    $('extend').addEventListener('change', readControls);
    $('show-levels').addEventListener('change', readControls);
    $('retry').addEventListener('click', load);
    window.addEventListener('resize', paint);
    applyControls();
  }

  buildControls();
  load();
  window.__sweepStatus = function () {
    return {
      tf: state.tf,
      sample: state.sample,
      source: state.source,
      bars: state.bars.length,
      sweeps: state.result.sweeps.length,
      levels: state.result.levels.length,
      pending: state.result.pending.length,
      banner: state.banner,
      mode: state.settings.mode,
      provisional: state.result.sweeps.filter(function (s) { return s.provisional; }).length
    };
  };
})();
