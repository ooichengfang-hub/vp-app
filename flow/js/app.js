'use strict';
(function () {
  const F = window.FLOW;
  const LW = window.LightweightCharts;
  if (!F || !LW) return;
  const STORE = 'flow-liq-v1';
  const state = {
    tf: '5m',
    sample: /(?:\?|&)sample=1(?:&|$)/.test(location.search),
    gen: 0,
    perp: [],
    spot: [],
    perpCvd: [],
    spotCvd: [],
    flags: [],
    liqs: loadLiqs(),
    hist: [],
    histSource: '',
    histNote: '',
    histTimer: 0,
    anchor: null,
    anchorArm: false,
    hover: null,
    charts: null,
    sync: false,
    sockets: [],
    banner: ''
  };

  function $(id) { return document.getElementById(id); }
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function fmtN(n, d) {
    if (n == null || !Number.isFinite(n)) return '—';
    return n.toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d, minimumFractionDigits: d == null ? 0 : d });
  }
  function fmt8(ms) {
    const sec = ms > 1e12 ? ms / 1000 : ms;
    const d = new Date((sec + 8 * 3600) * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }
  function clock(sec) {
    const d = new Date(sec * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return F.tfById(state.tf).sec >= 14400 ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) : p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function setBanner(text) {
    state.banner = text || '';
    $('banner').hidden = !text;
    $('banner-text').textContent = text || '';
  }
  function setConn(mode, text) {
    const node = $('conn');
    node.dataset.mode = mode;
    node.textContent = text;
  }
  function loadLiqs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE) || '[]');
      return Array.isArray(raw) ? raw.slice(-F.LIQ_CAP) : [];
    } catch (e) { return []; }
  }
  function saveLiqs() {
    try { localStorage.setItem(STORE, JSON.stringify(state.liqs.slice(-F.LIQ_CAP))); } catch (e) {}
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
  async function fetchKlines(which, tf) {
    const pages = tf.sec <= 60 ? 3 : 2;
    const chunks = [];
    let end = null;
    for (let i = 0; i < pages; i++) {
      const urls = which === 'perp'
        ? [F.perpKlineUrl(tf.id, 500, end)]
        : [F.spotKlineUrl(tf.id, 500, end), F.spotVisionUrl(tf.id, 500, end)];
      let text = null;
      let last = null;
      for (let u = 0; u < urls.length; u++) {
        try { text = await getText(urls[u]); break; }
        catch (e) { last = e; }
      }
      if (text == null) throw last || new Error('没读到');
      const parsed = F.parseKlines(text);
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

  function chartOpts(bottom) {
    return {
      autoSize: true,
      layout: { background: { color: 'rgba(0,0,0,0)' }, textColor: cssVar('--sub') || '#6e6e73', fontFamily: '-apple-system, "PingFang SC", sans-serif', fontSize: 11 },
      grid: { vertLines: { color: cssVar('--grid') }, horzLines: { color: cssVar('--grid') } },
      rightPriceScale: { borderVisible: false, minimumWidth: 92 },
      timeScale: { borderVisible: false, timeVisible: !!bottom, secondsVisible: false, rightOffset: 3, barSpacing: 7 },
      crosshair: { mode: 0 },
      handleScroll: { vertTouchDrag: false },
      kineticScroll: { touch: false, mouse: false },
      localization: { locale: 'zh-CN', timeFormatter: clock }
    };
  }
  function ensureCharts() {
    if (state.charts) return state.charts;
    const price = LW.createChart($('price'), chartOpts(false));
    const cvd = LW.createChart($('cvd'), chartOpts(false));
    const liq = LW.createChart($('liq'), chartOpts(true));
    const candles = price.addCandlestickSeries({
      upColor: cssVar('--bid') || '#0f9d58', downColor: cssVar('--ask') || '#d7263d', borderVisible: false,
      wickUpColor: cssVar('--bid') || '#0f9d58', wickDownColor: cssVar('--ask') || '#d7263d'
    });
    const perpLine = cvd.addLineSeries({ color: cssVar('--beam') || '#0071e3', lineWidth: 2, priceLineVisible: false, title: '合约' });
    const spotLine = cvd.addLineSeries({ color: cssVar('--amber') || '#b86e00', lineWidth: 2, priceLineVisible: false, title: '现货' });
    const liqSeries = liq.addHistogramSeries({ priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false, color: 'rgba(0,0,0,0)' });
    const charts = [price, cvd, liq];
    charts.forEach(function (chart) {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
        if (!range || state.sync) return;
        state.sync = true;
        charts.forEach(function (other) { if (other !== chart) other.timeScale().setVisibleLogicalRange(range); });
        state.sync = false;
        paintOverlays();
      });
      chart.subscribeCrosshairMove(function (param) {
        if (state.sync) return;
        const time = param && param.time;
        state.hover = typeof time === 'number' ? time : null;
        state.sync = true;
        charts.forEach(function (other) { if (other !== chart && time == null) other.clearCrosshairPosition(); });
        if (typeof time === 'number') {
          const bar = barAt(time);
          if (bar && chart !== price) price.setCrosshairPosition(bar.close, time, candles);
          const pc = pointAt(state.perpCvd, time);
          if (pc && pc.value != null && chart !== cvd) cvd.setCrosshairPosition(pc.value, time, perpLine);
          const row = liqAt(time);
          if (row && chart !== liq) liq.setCrosshairPosition(row.longBtc + row.shortBtc, time, liqSeries);
        }
        state.sync = false;
        showReadout(typeof time === 'number' ? time : null);
      });
    });
    state.charts = { price: price, cvd: cvd, liq: liq, candles: candles, perpLine: perpLine, spotLine: spotLine, liqSeries: liqSeries };
    bindAnchorClick();
    return state.charts;
  }
  function barAt(time) {
    for (let i = state.perp.length - 1; i >= 0; i--) if (state.perp[i].time === time) return state.perp[i];
    return null;
  }
  function pointAt(series, time) {
    for (let i = series.length - 1; i >= 0; i--) if (series[i].time === time) return series[i];
    return null;
  }
  function liqRows() {
    const times = state.perp.map(function (b) { return b.time; });
    const sec = F.tfById(state.tf).sec;
    if ((state.histSource === 'coinalyze' || state.histSource === 'sample') && state.hist.length) return F.alignHist(state.hist, times);
    return F.bucketLiqs(state.liqs, times, sec);
  }
  function liqAt(time) {
    const rows = liqRows();
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].time === time) return rows[i];
    return null;
  }
  function showReadout(time) {
    const node = $('readout');
    const bar = time == null ? null : barAt(time);
    if (!bar) { node.textContent = '移动光标看这一根'; return; }
    const pc = pointAt(state.perpCvd, time);
    const sc = pointAt(state.spotCvd, time);
    const row = liqAt(time);
    const flag = flagAt(time);
    node.textContent = [
      clock(time),
      '价 ' + fmtN(bar.close, 1),
      '买 ' + fmtN(bar.buy, 2),
      '卖 ' + fmtN(bar.sell, 2),
      '合约CVD ' + (pc && pc.value != null ? fmtN(pc.value, 2) : '—'),
      '现货CVD ' + (sc && sc.value != null ? fmtN(sc.value, 2) : '—'),
      row ? '合计多爆 ' + fmtN(row.longBtc, 3) + ' BTC / ' + fmtN(row.longUsd, 0) + ' U' : '',
      row ? '合计空爆 ' + fmtN(row.shortBtc, 3) + ' BTC / ' + fmtN(row.shortUsd, 0) + ' U' : '',
      flag === 'bear' ? '看跌背离' : flag === 'bull' ? '看涨背离' : ''
    ].filter(Boolean).join(' · ');
  }
  function flagAt(time) {
    for (let i = 0; i < state.perp.length; i++) if (state.perp[i].time === time) return state.flags[i] || null;
    return null;
  }
  function recompute() {
    state.perpCvd = F.cvd(state.perp, state.anchor);
    state.spotCvd = F.cvd(state.spot, state.anchor);
    state.flags = F.divergences(state.perp, state.perpCvd, 20);
  }
  function applyAll(resetRange) {
    const charts = ensureCharts();
    recompute();
    charts.candles.setData(state.perp.map(function (b) {
      return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
    }));
    charts.perpLine.setData(state.perpCvd.filter(function (p) { return p.value != null; }).map(function (p) { return { time: p.time, value: p.value }; }));
    charts.spotLine.setData(state.spotCvd.filter(function (p) { return p.value != null; }).map(function (p) { return { time: p.time, value: p.value }; }));
    const rows = liqRows();
    charts.liqSeries.setData(rows.map(function (r) { return { time: r.time, value: r.longBtc + r.shortBtc, color: 'rgba(0,0,0,0)' }; }));
    const markers = [];
    for (let i = Math.max(0, state.flags.length - 400); i < state.flags.length; i++) {
      if (!state.flags[i]) continue;
      markers.push({
        time: state.perp[i].time,
        position: state.flags[i] === 'bear' ? 'aboveBar' : 'belowBar',
        color: state.flags[i] === 'bear' ? (cssVar('--ask') || '#d7263d') : (cssVar('--bid') || '#0f9d58'),
        shape: state.flags[i] === 'bear' ? 'arrowDown' : 'arrowUp',
        text: state.flags[i] === 'bear' ? '看跌' : '看涨'
      });
    }
    charts.candles.setMarkers(markers);
    if (resetRange && state.perp.length) {
      const n = state.perp.length;
      const keep = F.tfById(state.tf).sec >= 14400 ? Math.min(n, 120) : Math.min(n, 180);
      const range = { from: Math.max(0, n - keep), to: n + 2 };
      state.sync = true;
      charts.price.timeScale().setVisibleLogicalRange(range);
      charts.cvd.timeScale().setVisibleLogicalRange(range);
      charts.liq.timeScale().setVisibleLogicalRange(range);
      state.sync = false;
    }
    const last = state.perp.length ? state.perp[state.perp.length - 1] : null;
    $('last').textContent = last ? fmtN(last.close, 1) : '—';
    const pc = state.perpCvd.length ? state.perpCvd[state.perpCvd.length - 1] : null;
    $('cvd-now').textContent = pc && pc.value != null ? '合约 CVD ' + fmtN(pc.value, 2) : 'CVD —';
    paintSummary();
    paintList();
    paintOverlays();
    const title = $('liq-title');
    const sub = $('liq-sub');
    if (title && sub) {
      if (!state.histSource || state.histSource === 'coinalyze') {
        title.textContent = '爆仓';
        sub.textContent = '多交易所合计（Coinalyze）· 红多单 · 绿空单 · 柱高是 BTC' + (state.histNote ? ' · ' + state.histNote : '');
      } else if (state.histSource === 'sample') {
        title.textContent = '爆仓';
        sub.textContent = '演示柱 · 圈和列表仍是样本形状';
      } else {
        title.textContent = '爆仓';
        sub.textContent = 'Binance 即时样本（多交易所历史没读到）· 红多单 · 绿空单';
      }
    }
  }
  function paintSummary() {
    const rows = liqRows();
    const sum = F.summary(state.perp, state.perpCvd, state.spotCvd, rows, 12);
    $('sum-title').textContent = '近 12 根';
    $('sum-cvd').textContent = '合约 ΔCVD ' + fmtN(sum.perp, 2) + ' BTC\n现货 ΔCVD ' + fmtN(sum.spot, 2) + ' BTC';
    const src = state.histSource === 'coinalyze' ? '多交易所合计' : state.histSource === 'sample' ? '演示' : 'Binance 即时样本';
    $('sum-liq').textContent = src + '\n多单爆仓 ' + fmtN(sum.longBtc, 3) + ' BTC · ' + fmtN(sum.longUsd, 0) + ' U\n空单爆仓 ' + fmtN(sum.shortBtc, 3) + ' BTC · ' + fmtN(sum.shortUsd, 0) + ' U'
      + (state.histNote ? '\n' + state.histNote : '');
    $('sum-flag').textContent = sum.lead === 'perp-up-spot-down' ? '合约拉升，现货没跟' : '近 20 根没有「合约拉、现货不跟」';
  }
  function paintList() {
    const list = $('liq-list');
    list.replaceChildren();
    const recent = state.liqs.slice(-12).reverse();
    if (!recent.length) {
      const li = document.createElement('li');
      li.textContent = '还没有收到 Binance 即时样本';
      list.appendChild(li);
      return;
    }
    recent.forEach(function (e) {
      const li = document.createElement('li');
      li.className = e.side === 'long' ? 'long' : 'short';
      const left = document.createElement('span');
      left.textContent = fmt8(e.t) + ' ' + (e.side === 'long' ? '多单爆仓' : '空单爆仓');
      const right = document.createElement('b');
      right.textContent = fmtN(e.price, 1) + ' · ' + fmtN(e.qty, 3) + ' · ' + fmtN(e.usd, 0) + ' U';
      li.appendChild(left);
      li.appendChild(right);
      list.appendChild(li);
    });
  }
  function paintOverlays() {
    if (!state.charts || !state.perp.length) return;
    paintTint();
    paintBubbles();
    paintLiq();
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
  function paintTint() {
    const box = sizeCanvas($('tint'));
    const ts = state.charts.price.timeScale();
    const width = Math.max(1, (ts.options().barSpacing || 7) * 0.8);
    for (let i = 0; i < state.flags.length; i++) {
      if (!state.flags[i]) continue;
      const x = ts.timeToCoordinate(state.perp[i].time);
      if (x == null) continue;
      box.ctx.globalAlpha = 0.18;
      box.ctx.fillStyle = state.flags[i] === 'bear' ? (cssVar('--ask') || '#d7263d') : (cssVar('--bid') || '#0f9d58');
      box.ctx.fillRect(x - width / 2, 0, width, box.h);
    }
    box.ctx.globalAlpha = 1;
  }
  function paintBubbles() {
    const box = sizeCanvas($('bubbles'));
    const ts = state.charts.price.timeScale();
    const series = state.charts.candles;
    let max = 1;
    for (let i = 0; i < state.liqs.length; i++) if (state.liqs[i].usd > max) max = state.liqs[i].usd;
    for (let i = 0; i < state.liqs.length; i++) {
      const e = state.liqs[i];
      const bucket = F.alignTime(e.t, F.tfById(state.tf).sec);
      const x = bucket == null ? null : ts.timeToCoordinate(bucket);
      let y = null;
      try { y = series.priceToCoordinate(e.price); } catch (err) { y = null; }
      if (x == null || y == null) continue;
      const r = 4 + 14 * Math.sqrt(e.usd / max);
      box.ctx.beginPath();
      box.ctx.arc(x, y, r, 0, Math.PI * 2);
      box.ctx.fillStyle = e.side === 'long' ? 'rgba(215,38,61,.45)' : 'rgba(15,157,88,.45)';
      box.ctx.fill();
      box.ctx.lineWidth = 1;
      box.ctx.strokeStyle = e.side === 'long' ? (cssVar('--ask') || '#d7263d') : (cssVar('--bid') || '#0f9d58');
      box.ctx.stroke();
    }
  }
  function paintLiq() {
    const box = sizeCanvas($('liq-canvas'));
    const ts = state.charts.liq.timeScale();
    const rows = liqRows();
    const width = Math.max(1, (ts.options().barSpacing || 7) * 0.7);
    let max = 0;
    for (let i = 0; i < rows.length; i++) {
      const x = ts.timeToCoordinate(rows[i].time);
      if (x == null) continue;
      const tot = rows[i].longBtc + rows[i].shortBtc;
      if (tot > max) max = tot;
    }
    if (!(max > 0)) return;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const x = ts.timeToCoordinate(row.time);
      if (x == null) continue;
      const hl = row.longBtc / max * (box.h - 6);
      const hs = row.shortBtc / max * (box.h - 6);
      box.ctx.fillStyle = cssVar('--ask') || '#d7263d';
      box.ctx.fillRect(x - width / 2, box.h - hl, width, hl);
      box.ctx.fillStyle = cssVar('--bid') || '#0f9d58';
      box.ctx.fillRect(x - width / 2, box.h - hl - hs, width, hs);
    }
  }
  function upsert(which, bar) {
    const arr = which === 'perp' ? state.perp : state.spot;
    if (!arr.length || bar.time > arr[arr.length - 1].time) arr.push(bar);
    else if (bar.time === arr[arr.length - 1].time) arr[arr.length - 1] = bar;
    else return;
    applyAll(false);
  }
  function alignSpot() {
    const map = new Map();
    for (let i = 0; i < state.spot.length; i++) map.set(state.spot[i].time, state.spot[i]);
    const aligned = [];
    for (let i = 0; i < state.perp.length; i++) {
      const hit = map.get(state.perp[i].time);
      aligned.push(hit || { time: state.perp[i].time, open: state.perp[i].open, high: state.perp[i].high, low: state.perp[i].low, close: state.perp[i].close, volume: 0, buy: 0, sell: 0, quote: 0 });
    }
    state.spot = aligned;
  }

  function closeSockets() {
    state.sockets.forEach(function (stop) { try { stop(); } catch (e) {} });
    state.sockets = [];
  }
  function openSocket(url, onMessage) {
    const gen = state.gen;
    let ws, timer = 0, attempt = 0, closed = false;
    function connect() {
      if (closed || gen !== state.gen) return;
      try { ws = new WebSocket(url); } catch (e) { schedule(); return; }
      ws.onopen = function () { attempt = 0; setConn('ok', '实时 · 已连接'); };
      ws.onmessage = function (ev) { if (!state.sample) onMessage(ev.data); };
      ws.onclose = function () { if (!closed && gen === state.gen) schedule(); };
      ws.onerror = function () {};
    }
    function schedule() { attempt++; timer = setTimeout(connect, Math.min(15000, 500 * Math.pow(2, Math.min(attempt, 5)))); }
    connect();
    state.sockets.push(function () { closed = true; clearTimeout(timer); if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} } });
  }
  function openLive() {
    closeSockets();
    const tf = F.tfById(state.tf);
    openSocket(F.perpWs(tf.id), function (data) {
      const parsed = F.parseKlineEvent(data, tf.id);
      if (parsed) upsert('perp', parsed.bar);
    });
    openSocket(F.spotWs(tf.id), function (data) {
      const parsed = F.parseKlineEvent(data, tf.id);
      if (parsed) upsert('spot', parsed.bar);
    });
    openSocket(F.LIQ_WS, function (data) {
      const liq = F.parseForceOrder(data);
      if (!liq) return;
      state.liqs = F.rememberLiq(state.liqs, liq);
      saveLiqs();
      paintList();
      paintSummary();
      paintOverlays();
      if (state.charts) {
        const rows = liqRows();
        state.charts.liqSeries.setData(rows.map(function (r) { return { time: r.time, value: r.longBtc + r.shortBtc, color: 'rgba(0,0,0,0)' }; }));
      }
    });
  }
  function bindAnchorClick() {
    const host = $('price');
    let down = null;
    host.addEventListener('pointerdown', function (e) {
      if (!state.anchorArm || (e.button != null && e.button !== 0)) return;
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    host.addEventListener('pointerup', function (e) {
      if (!down || e.pointerId !== down.id || !state.charts) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (!state.anchorArm || moved > 6) return;
      const rect = host.getBoundingClientRect();
      if (e.clientX > rect.right - 96) return;
      let time = null;
      try { time = state.charts.price.timeScale().coordinateToTime(e.clientX - rect.left); } catch (err) { time = null; }
      if (typeof time !== 'number') return;
      const tf = F.tfById(state.tf);
      let best = null, dist = Infinity;
      for (let i = 0; i < state.perp.length; i++) {
        const d = Math.abs(state.perp[i].time - time);
        if (d < dist) { dist = d; best = state.perp[i]; }
      }
      if (!best || dist > tf.sec / 2) return;
      state.anchor = best.time;
      state.anchorArm = false;
      $('anchor').setAttribute('aria-pressed', 'false');
      applyAll(false);
    });
  }
  async function load() {
    const gen = ++state.gen;
    clearInterval(state.histTimer);
    const tf = F.tfById(state.tf);
    ensureCharts();
    closeSockets();
    if (state.sample) {
      const sample = F.sampleBars(160, tf.sec, Date.now() / 1000);
      state.perp = sample.perp;
      state.spot = sample.spot;
      state.liqs = F.sampleLiqs(sample.perp);
      state.hist = F.bucketLiqs(state.liqs, sample.perp.map(function (b) { return b.time; }), tf.sec);
      state.histSource = 'sample';
      state.histNote = '演示柱，不是 Coinalyze。';
      setBanner('演示数据，不是交易所行情。用来看版式。合约 K 线的 fapi 在这台网络会被拒绝（HTTP 451）。');
      setConn('bad', '演示');
      applyAll(true);
      return;
    }
    setBanner('');
    setConn('wait', '读取历史');
    const notes = [];
    try { state.perp = await fetchKlines('perp', tf); }
    catch (e) {
      state.perp = [];
      notes.push(e.status === 451 || e.network ? '合约 K 线没有读到（fapi 常被拒绝，浏览器报不出 HTTP 451）' : ('合约 K 线：' + (e.message || '没读到')));
    }
    if (gen !== state.gen) return;
    try { state.spot = await fetchKlines('spot', tf); }
    catch (e2) {
      state.spot = [];
      notes.push('现货 K 线没有读到：' + (e2.message || ''));
    }
    if (gen !== state.gen) return;
    if (!state.perp.length && state.spot.length) {
      state.perp = state.spot.map(function (b) { return Object.assign({}, b); });
      notes.push('价格先用现货 K 线顶上');
    }
    alignSpot();
    state.hist = [];
    state.histSource = '';
    state.histNote = '';
    setBanner(notes.join('。'));
    applyAll(true);
    openLive();
    loadHist(true);
    clearInterval(state.histTimer);
    state.histTimer = setInterval(function () { loadHist(false); }, 45000);
  }
  function fillUsdFromPrice(rows) {
    const px = new Map();
    for (let i = 0; i < state.perp.length; i++) px.set(state.perp[i].time, state.perp[i].close);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.longUsd > 0 || row.shortUsd > 0) continue;
      const close = px.get(row.time);
      if (!(close > 0)) continue;
      row.longUsd = row.longBtc * close;
      row.shortUsd = row.shortBtc * close;
    }
  }
  function showHistFailure(err) {
    state.hist = [];
    state.histSource = 'binance';
    state.histNote = '多交易所爆仓历史没读到（' + (err.status ? 'HTTP ' + err.status : (err.message || '代理失败')) + '），柱改用 Binance 即时样本。';
    setBanner(state.histNote);
  }
  async function loadHist(full) {
    if (state.sample) return;
    const tf = F.tfById(state.tf);
    const gen = state.gen;
    const now = Math.floor(Date.now() / 1000);
    const from = full ? F.coinalyzeFrom(now, tf.sec) : now - 6 * tf.sec;
    let btcText;
    try { btcText = await getText(F.coinalyzeUrl(tf.id, from, now, false)); }
    catch (e) {
      if (gen !== state.gen || !full) return;
      showHistFailure(e);
      paintHist();
      return;
    }
    if (gen !== state.gen) return;
    const btc = F.parseCoinalyze(btcText);
    if (btc.error) {
      if (!full) return;
      showHistFailure(new Error(btc.error));
      paintHist();
      return;
    }
    let usdRows = [];
    try {
      const usd = F.parseCoinalyze(await getText(F.coinalyzeUrl(tf.id, from, now, true)));
      if (!usd.error) usdRows = usd.rows;
    } catch (e2) {}
    if (gen !== state.gen) return;
    const merged = F.mergeCoinalyze(btc.rows, usdRows, tf.sec);
    fillUsdFromPrice(merged);
    state.hist = full ? merged : F.mergeHist(state.hist, merged);
    state.histSource = 'coinalyze';
    state.histNote = full && merged.length && merged[0].time > from + tf.sec
      ? '这个周期 Coinalyze 大约只给到最近 ' + merged.length + ' 根'
      : '';
    paintHist();
  }
  function paintHist() {
    if (!state.charts || !state.perp.length) return;
    const rows = liqRows();
    state.charts.liqSeries.setData(rows.map(function (r) { return { time: r.time, value: r.longBtc + r.shortBtc, color: 'rgba(0,0,0,0)' }; }));
    const title = $('liq-title');
    const sub = $('liq-sub');
    if (title && sub && state.histSource === 'coinalyze') {
      sub.textContent = '多交易所合计（Coinalyze）· 红多单 · 绿空单 · 柱高是 BTC' + (state.histNote ? ' · ' + state.histNote : '');
    } else if (title && sub && state.histSource === 'binance') {
      title.textContent = '爆仓';
      sub.textContent = 'Binance 即时样本（多交易所历史没读到）· 红多单 · 绿空单';
    }
    paintSummary();
    paintOverlays();
  }
  function buildControls() {
    const tfs = $('tfs');
    F.TFS.forEach(function (tf) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = tf.label;
      btn.setAttribute('aria-pressed', String(tf.id === state.tf));
      btn.addEventListener('click', function () {
        if (state.tf === tf.id) return;
        state.tf = tf.id;
        state.anchor = null;
        for (let i = 0; i < tfs.children.length; i++) tfs.children[i].setAttribute('aria-pressed', String(tfs.children[i] === btn));
        load();
      });
      tfs.appendChild(btn);
    });
    $('anchor').addEventListener('click', function () {
      if (state.hover != null && barAt(state.hover)) {
        state.anchor = barAt(state.hover).time;
        state.anchorArm = false;
        $('anchor').setAttribute('aria-pressed', 'false');
        applyAll(false);
        return;
      }
      state.anchorArm = !state.anchorArm;
      $('anchor').setAttribute('aria-pressed', String(state.anchorArm));
    });
    $('retry').addEventListener('click', load);
    window.addEventListener('resize', paintOverlays);
  }
  buildControls();
  load();
  window.__flowStatus = function () {
    return {
      tf: state.tf, sample: state.sample, bars: state.perp.length, spot: state.spot.length,
      liqs: state.liqs.length, banner: state.banner, anchor: state.anchor,
      hist: state.histSource, histBars: state.hist.length, histNote: state.histNote,
      lead: $('sum-flag').textContent, flags: state.flags.filter(Boolean).length
    };
  };
})();
