'use strict';
(function () {
  const OI = window.OI;
  const LW = window.LightweightCharts;
  if (!OI || !LW) return;

  const COLORS = {
    'new-long': '#0f9d58',
    'short-cover': '#c4920a',
    'new-short': '#d7263d',
    'long-close': '#c45c26',
    flat: '#8e8e93',
    na: '#8e8e93'
  };
  const state = {
    tf: '15m',
    flat: 0.001,
    tail: 12,
    bars: [],
    view: null,
    gen: 0,
    sample: /(?:\?|&)sample=1(?:&|$)/.test(location.search),
    compareOn: false,
    pick: [],
    trendOn: false,
    trendFrom: null,
    trendTo: null,
    trendDrag: null,
    trendThr: 0.03,
    trendMsg: '',
    charts: null,
    stopKline: null,
    poll: 0,
    sync: false,
    fund: null,
    ls: null,
    oiNow: null,
    banner: ''
  };

  function $(id) { return document.getElementById(id); }
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function fmtN(n, d) {
    if (n == null || !Number.isFinite(n)) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function fmtQty(n) {
    if (!(n > 0)) return '0';
    if (n >= 1000) return n.toFixed(0);
    if (n >= 100) return n.toFixed(1);
    return n.toFixed(2);
  }
  function clock(sec) {
    const d = new Date(sec * 1000);
    const p = function (v) { return String(v).padStart(2, '0'); };
    const tf = OI.tfById(state.tf);
    if (tf.sec >= 86400) return (d.getMonth() + 1) + '/' + d.getDate();
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function setBanner(text) {
    state.banner = text || '';
    const node = $('banner');
    node.hidden = !text;
    $('banner-text').textContent = text || '';
  }
  function setConn(mode, text) {
    const node = $('conn');
    node.dataset.mode = mode;
    node.textContent = text;
  }

  async function getJson(url) {
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); }
    catch (e) {
      const err = new Error('没有读到 HTTP 状态');
      err.network = true;
      throw err;
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const body = JSON.parse(text); if (body && body.msg) msg = body.msg; } catch (e2) {}
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return text;
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function fetchPaged(kind, tf) {
    const pages = OI.pagesFor(tf.sec);
    const chunks = [];
    let end = null;
    for (let i = 0; i < pages; i++) {
      const url = kind === 'k'
        ? OI.klineUrl(tf.id, 500, end)
        : OI.oiHistUrl(tf.id, 500, end);
      const text = await getJson(url);
      const parsed = kind === 'k' ? OI.parseKlines(text) : OI.parseOiHist(text, tf.sec);
      if (parsed.error) throw new Error(parsed.error);
      const rows = kind === 'k' ? parsed.bars : parsed.rows;
      if (!rows.length) break;
      chunks.unshift(rows);
      const first = rows[0].time * 1000;
      if (!(first > 0)) break;
      end = first - 1;
      if (rows.length < 500) break;
      if (i + 1 < pages) await sleep(220);
    }
    const out = [];
    const seen = new Set();
    for (let i = 0; i < chunks.length; i++) {
      for (let j = 0; j < chunks[i].length; j++) {
        const row = chunks[i][j];
        if (seen.has(row.time)) continue;
        seen.add(row.time);
        out.push(row);
      }
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }

  function chartOpts(bottom) {
    return {
      autoSize: true,
      layout: {
        background: { color: 'rgba(0,0,0,0)' },
        textColor: cssVar('--sub') || '#6e6e73',
        fontFamily: '-apple-system, "PingFang SC", sans-serif',
        fontSize: 11
      },
      grid: { vertLines: { color: cssVar('--grid') }, horzLines: { color: cssVar('--grid') } },
      rightPriceScale: { borderVisible: false, minimumWidth: 92 },
      timeScale: { borderVisible: false, timeVisible: !!bottom, secondsVisible: false, rightOffset: 3, barSpacing: 8 },
      crosshair: { mode: 0 },
      handleScroll: { vertTouchDrag: false },
      kineticScroll: { touch: false, mouse: false },
      localization: { locale: 'zh-CN', timeFormatter: clock }
    };
  }
  function ensureCharts() {
    if (state.charts) return state.charts;
    const price = LW.createChart($('price'), chartOpts(false));
    const vol = LW.createChart($('vol'), chartOpts(false));
    const oi = LW.createChart($('oi'), chartOpts(true));
    const candles = price.addCandlestickSeries({
      upColor: cssVar('--bid') || '#0f9d58',
      downColor: cssVar('--ask') || '#d7263d',
      borderVisible: false,
      wickUpColor: cssVar('--bid') || '#0f9d58',
      wickDownColor: cssVar('--ask') || '#d7263d'
    });
    const volume = vol.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceLineVisible: false,
      lastValueVisible: false,
      color: 'rgba(0,0,0,0)'
    });
    const oiLine = oi.addLineSeries({
      color: cssVar('--beam') || '#0071e3',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true
    });
    const doi = oi.addHistogramSeries({
      priceScaleId: 'doi',
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: { type: 'volume' }
    });
    oi.priceScale('doi').applyOptions({ scaleMargins: { top: 0.62, bottom: 0 } });
    oi.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.42 } });
    const charts = [price, vol, oi];
    charts.forEach(function (chart) {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
        if (!range || state.sync) return;
        state.sync = true;
        charts.forEach(function (other) {
          if (other !== chart) other.timeScale().setVisibleLogicalRange(range);
        });
        state.sync = false;
        paintOverlays();
      });
      chart.subscribeCrosshairMove(function (param) {
        if (state.sync) return;
        state.sync = true;
        const time = param && param.time;
        charts.forEach(function (other) {
          if (other === chart) return;
          if (time == null) other.clearCrosshairPosition();
        });
        if (time != null && chart !== price) {
          const bar = findBar(time);
          if (bar) price.setCrosshairPosition(bar.close, time, candles);
        }
        if (time != null && chart !== vol) {
          const bar = findBar(time);
          if (bar) vol.setCrosshairPosition(bar.volume, time, volume);
        }
        if (time != null && chart !== oi) {
          const bar = findBar(time);
          if (bar && bar.oiBtc != null) oi.setCrosshairPosition(bar.oiBtc, time, oiLine);
        }
        state.sync = false;
        showReadout(time);
      });
    });
    state.charts = { price: price, vol: vol, oi: oi, candles: candles, volume: volume, oiLine: oiLine, doi: doi };
    return state.charts;
  }
  function findBar(time) {
    const bars = state.view ? state.view.bars : [];
    for (let i = bars.length - 1; i >= 0; i--) if (bars[i].time === time) return bars[i];
    return null;
  }
  function showReadout(time) {
    const node = $('readout');
    const bar = time == null ? null : findBar(time);
    if (!bar) { node.textContent = '移动光标看这一根'; return; }
    const kind = OI.KINDS[bar.kind] || '—';
    const bits = [
      clock(bar.time),
      '价 ' + fmtN(bar.close, 1),
      '买 ' + fmtQty(bar.buy),
      '卖 ' + fmtQty(bar.sell),
      '合计 ' + fmtQty(bar.volume),
      '持仓 ' + (bar.oiBtc == null ? '—' : fmtN(bar.oiBtc, 0) + ' BTC'),
      bar.oiUsd ? '≈ ' + fmtN(bar.oiUsd, 0) + ' U' : '',
      'Δ ' + (bar.doi == null ? '—' : (bar.doi > 0 ? '+' : '') + fmtN(bar.doi, 0)),
      kind,
      bar.strong ? '强' : '',
      bar.div === 'high-oi-down' ? '新高背离' : bar.div === 'low-oi-down' ? '新低背离' : ''
    ];
    node.textContent = bits.filter(Boolean).join(' · ');
  }
  function paintOverlays() {
    const charts = state.charts;
    const bars = state.view ? state.view.bars : [];
    if (!charts || !bars.length) return;
    paintTint(charts.price, bars);
    paintVol(charts.vol, bars);
    paintMarks($('oi-canvas'), charts.oi);
    renderTrend();
  }
  function sizeCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pw = Math.max(1, Math.floor(w * dpr));
    const ph = Math.max(1, Math.floor(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function paintTint(chart, bars) {
    const canvas = $('tint');
    const box = sizeCanvas(canvas);
    const ts = chart.timeScale();
    const spacing = ts.options().barSpacing || 8;
    const width = Math.max(1, spacing * 0.86);
    for (let i = 0; i < bars.length; i++) {
      const x = ts.timeToCoordinate(bars[i].time);
      if (x == null) continue;
      box.ctx.globalAlpha = bars[i].kind === 'flat' || bars[i].kind === 'na' ? 0.04 : 0.16;
      box.ctx.fillStyle = COLORS[bars[i].kind] || COLORS.flat;
      box.ctx.fillRect(x - width / 2, 0, width, box.h);
    }
    box.ctx.globalAlpha = 1;
    paintMarkLines(box, chart);
  }
  function paintMarks(canvas, chart) {
    if (!canvas) return;
    const box = sizeCanvas(canvas);
    paintMarkLines(box, chart);
  }
  function paintMarkLines(box, chart) {
    const picks = pickedBars();
    const labels = ['A', 'B'];
    const colors = [cssVar('--beam') || '#0071e3', cssVar('--amber') || '#b86e00'];
    const ts = chart.timeScale();
    box.ctx.save();
    box.ctx.font = '700 12px -apple-system, "PingFang SC", sans-serif';
    box.ctx.textBaseline = 'top';
    for (let i = 0; i < picks.length; i++) {
      const x = ts.timeToCoordinate(picks[i].time);
      if (x == null) continue;
      box.ctx.strokeStyle = colors[i];
      box.ctx.lineWidth = 1.5;
      box.ctx.setLineDash([4, 3]);
      box.ctx.beginPath();
      box.ctx.moveTo(x, 0);
      box.ctx.lineTo(x, box.h);
      box.ctx.stroke();
      box.ctx.setLineDash([]);
      box.ctx.fillStyle = colors[i];
      box.ctx.fillText(labels[i], x + 4, 4);
    }
    box.ctx.restore();
  }
  function paintVol(chart, bars) {
    const canvas = $('vol-canvas');
    const box = sizeCanvas(canvas);
    const ts = chart.timeScale();
    const spacing = ts.options().barSpacing || 8;
    const width = Math.max(1, spacing * 0.72);
    let max = 0;
    for (let i = 0; i < bars.length; i++) {
      const x = ts.timeToCoordinate(bars[i].time);
      if (x == null) continue;
      if (bars[i].volume > max) max = bars[i].volume;
    }
    if (!(max > 0)) { paintTrend(box, chart, bars, 1); paintMarkLines(box, chart); return; }
    const bid = cssVar('--bid') || '#0f9d58';
    const ask = cssVar('--ask') || '#d7263d';
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const x = ts.timeToCoordinate(bar.time);
      if (x == null) continue;
      const hb = bar.buy / max * (box.h - 6);
      const hs = bar.sell / max * (box.h - 6);
      box.ctx.fillStyle = bid;
      box.ctx.fillRect(x - width / 2, box.h - hb, width, hb);
      box.ctx.fillStyle = ask;
      box.ctx.fillRect(x - width / 2, box.h - hb - hs, width, hs);
      if (bar.strong) {
        box.ctx.strokeStyle = cssVar('--beam') || '#0071e3';
        box.ctx.lineWidth = 1.5;
        box.ctx.strokeRect(x - width / 2, box.h - hb - hs, width, hb + hs);
      }
    }
    paintTrend(box, chart, bars, max);
    paintMarkLines(box, chart);
  }
  function barsBetween(t0, t1) {
    const bars = state.view ? state.view.bars : [];
    if (t0 == null || t1 == null) return [];
    const lo = Math.min(t0, t1);
    const hi = Math.max(t0, t1);
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      if (bars[i].time >= lo && bars[i].time <= hi) out.push(bars[i]);
    }
    return out;
  }
  function paintTrend(box, chart, bars, max) {
    const span = state.trendDrag || (state.trendFrom != null ? { from: state.trendFrom, to: state.trendTo } : null);
    if (!span || span.from == null || span.to == null) return;
    const slice = barsBetween(span.from, span.to);
    if (!slice.length) return;
    const ts = chart.timeScale();
    const spacing = ts.options().barSpacing || 8;
    const width = Math.max(1, spacing * 0.72);
    const xA = ts.timeToCoordinate(slice[0].time);
    const xB = ts.timeToCoordinate(slice[slice.length - 1].time);
    if (xA == null || xB == null) return;
    const left = Math.min(xA, xB) - width / 2;
    const right = Math.max(xA, xB) + width / 2;
    box.ctx.save();
    box.ctx.fillStyle = 'rgba(0, 113, 227, 0.16)';
    box.ctx.fillRect(left, 0, Math.max(1, right - left), box.h);
    const result = OI.volumeTrend(slice, state.trendThr);
    const used = slice.slice();
    if (used.length && used[used.length - 1].closed === false) used.pop();
    if (result.ok && max > 0 && used.length >= 2) {
      const rising = result.slopePct >= state.trendThr;
      const falling = result.slopePct <= -state.trendThr;
      box.ctx.strokeStyle = rising ? (cssVar('--bid') || '#0f9d58') : falling ? (cssVar('--ask') || '#d7263d') : (cssVar('--flat') || '#8e8e93');
      box.ctx.lineWidth = 2;
      box.ctx.beginPath();
      let started = false;
      for (let i = 0; i < used.length; i++) {
        const x = ts.timeToCoordinate(used[i].time);
        if (x == null) continue;
        const fit = result.intercept + result.slope * i;
        const y = box.h - (fit / max) * (box.h - 6);
        if (!started) { box.ctx.moveTo(x, y); started = true; }
        else box.ctx.lineTo(x, y);
      }
      box.ctx.stroke();
    }
    if (result.excludedLive) {
      box.ctx.fillStyle = cssVar('--sub') || '#6e6e73';
      box.ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
      box.ctx.textBaseline = 'top';
      box.ctx.fillText('未收盘已排除', Math.min(xA, xB), 4);
    }
    box.ctx.restore();
  }
  function applyBars(bars, resetRange) {
    const charts = ensureCharts();
    const view = OI.analyze(bars, { flatFrac: state.flat, tail: state.tail });
    state.bars = bars;
    state.view = view;
    charts.candles.setData(view.bars.map(function (b) {
      return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
    }));
    charts.volume.setData(view.bars.map(function (b) {
      return { time: b.time, value: b.volume, color: 'rgba(0,0,0,0)' };
    }));
    charts.oiLine.setData(view.bars.filter(function (b) { return b.oiBtc != null; }).map(function (b) {
      return { time: b.time, value: b.oiBtc };
    }));
    charts.doi.setData(view.bars.filter(function (b) { return b.doi != null && b.doi !== 0; }).map(function (b) {
      return { time: b.time, value: b.doi, color: COLORS[b.kind] || COLORS.flat };
    }));
    const markers = [];
    const start = Math.max(0, view.bars.length - 600);
    for (let i = start; i < view.bars.length; i++) {
      const b = view.bars[i];
      if (b.kind === 'na') continue;
      markers.push({
        time: b.time,
        position: b.close >= b.open ? 'aboveBar' : 'belowBar',
        color: COLORS[b.kind],
        shape: 'circle',
        text: b.div ? '背离' : b.strong ? '强' : ''
      });
    }
    charts.candles.setMarkers(markers);
    if (resetRange && view.bars.length) {
      const n = view.bars.length;
      const tf = OI.tfById(state.tf);
      const keep = tf.sec >= 86400 ? n : tf.sec >= 14400 ? Math.min(n, 120) : Math.min(n, 160);
      const range = { from: Math.max(0, n - keep), to: n + 2 };
      state.sync = true;
      charts.price.timeScale().setVisibleLogicalRange(range);
      charts.vol.timeScale().setVisibleLogicalRange(range);
      charts.oi.timeScale().setVisibleLogicalRange(range);
      state.sync = false;
    }
    const last = view.bars.length ? view.bars[view.bars.length - 1] : null;
    $('last').textContent = last ? fmtN(last.close, 1) : '—';
    if (last && last.oiBtc != null) $('oi-now').textContent = '持仓 ' + fmtN(last.oiBtc, 0) + ' BTC';
    if (state.trendFrom != null) {
      const slice = barsBetween(state.trendFrom, state.trendTo);
      const ends = slice.length >= 3 && slice[0].time === state.trendFrom && slice[slice.length - 1].time === state.trendTo;
      if (!ends) {
        state.trendFrom = null;
        state.trendTo = null;
        saveTrend();
      }
    }
    paintSummary();
    paintOverlays();
  }
  function paintSummary() {
    const view = state.view;
    const last = view && view.last;
    const kind = $('last-kind');
    if (!last || last.kind === 'na') {
      kind.className = 'kind';
      kind.textContent = '这一根还对不上持仓';
      $('last-detail').textContent = 'K 线和持仓历史的时间对齐之后才会分类。';
    } else {
      kind.className = 'kind ' + last.kind;
      kind.textContent = (OI.KINDS[last.kind] || '') + (last.strong ? ' · 强' : '') + (last.div ? ' · 背离' : '');
      const note = OI.KIND_NOTE[last.kind] || '';
      const doi = last.doi == null ? '—' : (last.doi > 0 ? '+' : '') + fmtN(last.doi, 1) + ' BTC';
      $('last-detail').textContent = note + '。价格 ' + fmtN(last.close, 1) + '，持仓变化 ' + doi
        + (last.oiUsd ? '，名义约 ' + fmtN(last.oiUsd, 0) + ' U' : '')
        + '。主动买 ' + fmtQty(last.buy) + ' / 主动卖 ' + fmtQty(last.sell) + '。';
    }
    $('tail-title').textContent = '近 ' + state.tail + ' 根';
    const counts = view ? view.counts : {};
    const list = $('counts');
    list.replaceChildren();
    ['new-long', 'short-cover', 'new-short', 'long-close', 'flat'].forEach(function (key) {
      const li = document.createElement('li');
      li.className = key;
      const name = document.createElement('span');
      name.textContent = OI.KINDS[key];
      const num = document.createElement('b');
      num.textContent = String(counts[key] || 0);
      li.appendChild(name);
      li.appendChild(num);
      list.appendChild(li);
    });
    const extra = [];
    if (view) extra.push('放量 ' + view.strongN + ' 根');
    if (view && view.divs.length) {
      const highs = view.divs.filter(function (b) { return b.div === 'high-oi-down'; }).length;
      const lows = view.divs.length - highs;
      if (highs) extra.push('新高且持仓下降 ' + highs + ' 根');
      if (lows) extra.push('新低且持仓下降 ' + lows + ' 根');
    } else extra.push('这段没有新高/新低背离');
    $('tail-extra').textContent = extra.join('。') + '。';
    renderCompare();
    const fund = state.fund;
    $('fund').textContent = fund
      ? '资金费 ' + (fund.rate * 100).toFixed(4) + '%' + (fund.mark ? ' · 标记价 ' + fmtN(fund.mark, 1) : '')
      : '资金费 —';
    const ls = state.ls;
    $('ls').textContent = ls
      ? '账户多空比 ' + ls.ratio.toFixed(2) + (ls.long != null ? ' · 多 ' + (ls.long * 100).toFixed(1) + '% · 空 ' + ((ls.short || 0) * 100).toFixed(1) + '%' : '')
      : '账户多空比 —';
  }
  function focusRange() {
    if (!state.charts || !state.view || !state.view.bars.length) return;
    const n = state.view.bars.length;
    const tf = OI.tfById(state.tf);
    const keep = tf.sec >= 86400 ? n : tf.sec >= 14400 ? Math.min(n, 120) : Math.min(n, 160);
    const range = { from: Math.max(0, n - keep), to: n + 2 };
    state.sync = true;
    state.charts.price.timeScale().setVisibleLogicalRange(range);
    state.charts.vol.timeScale().setVisibleLogicalRange(range);
    state.charts.oi.timeScale().setVisibleLogicalRange(range);
    state.sync = false;
    paintOverlays();
  }
  function upsertLive(bar, closed) {
    if (!state.bars.length) {
      state.bars = [Object.assign({ oiBtc: null, oiUsd: null, doi: null, closed: !!closed }, bar)];
    } else {
      const last = state.bars[state.bars.length - 1];
      const next = Object.assign({}, bar, { oiBtc: last.time === bar.time ? last.oiBtc : null, oiUsd: last.time === bar.time ? last.oiUsd : null, doi: null, closed: !!closed });
      if (last.time === bar.time) state.bars[state.bars.length - 1] = next;
      else if (bar.time > last.time) { last.closed = true; state.bars.push(next); }
      else return;
    }
    recomputeDoi();
    paintLive();
  }
  function paintLive() {
    const charts = state.charts;
    if (!charts) return;
    const view = OI.analyze(state.bars, { flatFrac: state.flat, tail: state.tail });
    state.view = view;
    const last = view.bars[view.bars.length - 1];
    if (!last) return;
    charts.candles.update({ time: last.time, open: last.open, high: last.high, low: last.low, close: last.close });
    charts.volume.update({ time: last.time, value: last.volume, color: 'rgba(0,0,0,0)' });
    if (last.oiBtc != null) charts.oiLine.update({ time: last.time, value: last.oiBtc });
    if (last.doi != null && last.doi !== 0) charts.doi.update({ time: last.time, value: last.doi, color: COLORS[last.kind] || COLORS.flat });
    $('last').textContent = fmtN(last.close, 1);
    paintSummary();
    paintOverlays();
  }
  function recomputeDoi() {
    let prev = null;
    for (let i = 0; i < state.bars.length; i++) {
      const oi = state.bars[i].oiBtc;
      state.bars[i].doi = oi != null && prev != null ? oi - prev : null;
      if (oi != null) prev = oi;
    }
  }
  function applyLiveOi(point) {
    state.oiNow = point;
    $('oi-now').textContent = '持仓 ' + fmtN(point.btc, 0) + ' BTC';
    if (!state.bars.length) return;
    const tf = OI.tfById(state.tf);
    const bucket = OI.alignTime(point.time || (Date.now() / 1000), tf.sec);
    const last = state.bars[state.bars.length - 1];
    if (bucket != null && last.time === bucket) {
      last.oiBtc = point.btc;
      if (state.fund && state.fund.mark) last.oiUsd = point.btc * state.fund.mark;
      recomputeDoi();
      paintLive();
    }
  }

  function stopSocket() {
    if (state.stopKline) state.stopKline();
    state.stopKline = null;
  }
  function openKline() {
    stopSocket();
    const tf = OI.tfById(state.tf);
    const gen = state.gen;
    let ws;
    let timer = 0;
    let attempt = 0;
    let closed = false;
    function connect() {
      if (closed || gen !== state.gen) return;
      try { ws = new WebSocket(OI.klineWs(tf.id)); }
      catch (e) { setConn('bad', 'K线 · 重连'); schedule(); return; }
      ws.onopen = function () { attempt = 0; setConn('ok', 'K线 · 已连接'); };
      ws.onmessage = function (ev) {
        const parsed = OI.parseKlineEvent(ev.data, tf.id);
        if (!parsed || state.sample) return;
        upsertLive(parsed.bar, parsed.closed);
      };
      ws.onerror = function () {};
      ws.onclose = function () {
        if (closed || gen !== state.gen) return;
        setConn('bad', 'K线 · 重连');
        schedule();
      };
    }
    function schedule() {
      attempt++;
      timer = setTimeout(connect, Math.min(15000, 500 * Math.pow(2, Math.min(attempt, 5))));
    }
    connect();
    state.stopKline = function () {
      closed = true;
      clearTimeout(timer);
      if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} }
    };
  }
  async function pollExtras() {
    if (state.sample) return;
    const tf = OI.tfById(state.tf);
    try {
      const oi = OI.parseOpenInterest(await getJson(OI.oiUrl()));
      if (oi) applyLiveOi(oi);
    } catch (e) {}
    try {
      const fund = OI.parsePremium(await getJson(OI.premiumUrl()));
      if (fund) { state.fund = fund; paintSummary(); }
    } catch (e2) {}
    try {
      const ls = OI.parseLongShort(await getJson(OI.lsUrl(tf.id)));
      if (ls) { state.ls = ls; paintSummary(); }
    } catch (e3) {}
  }
  function startPoll() {
    clearInterval(state.poll);
    state.poll = setInterval(pollExtras, 12000);
    pollExtras();
  }
  async function load() {
    const gen = ++state.gen;
    const tf = OI.tfById(state.tf);
    ensureCharts();
    if (state.sample) {
      setBanner('演示数据，不是交易所行情。用来看版式。fapi 在这台网络会被拒绝（HTTP 451）。');
      const sample = OI.sampleBars(180, tf.sec, Date.now() / 1000);
      if (sample.length) sample[sample.length - 1].closed = false;
      applyBars(sample, true);
      setConn('bad', '演示');
      return;
    }
    setBanner('');
    setConn('wait', 'K线 · 读取');
    try {
      const klines = await fetchPaged('k', tf);
      if (gen !== state.gen) return;
      let oiRows = [];
      try { oiRows = await fetchPaged('oi', tf); }
      catch (eOi) {
        if (gen !== state.gen) return;
        setBanner(eOi.status === 451 ? '持仓历史 HTTP 451，这台网络被币安拒绝。K 线如果读到了会先画出来。' : ('持仓历史没读到：' + (eOi.message || '')));
      }
      if (gen !== state.gen) return;
      const bars = OI.merge(klines, oiRows, tf.sec);
      if (bars.length && Date.now() / 1000 < bars[bars.length - 1].time + tf.sec) bars[bars.length - 1].closed = false;
      applyBars(bars, true);
      if (!bars.length) setBanner('没有读到 K 线。');
    } catch (e) {
      if (gen !== state.gen) return;
      setBanner(e.status === 451 || e.network
        ? 'K 线和持仓历史没有读到。这台网络访问 fapi.binance.com 会被拒绝，浏览器通常报不出 HTTP 451。实时 K 线仍会尝试连接。'
        : ('行情没读到：' + (e.message || '没读到')));
      applyBars([], true);
    }
    openKline();
    startPoll();
  }

  function fmt8(sec) {
    const d = new Date((Number(sec) + 8 * 3600) * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  function pickedBars() {
    const bars = state.view ? state.view.bars : [];
    const out = [];
    for (let i = 0; i < state.pick.length; i++) {
      for (let j = 0; j < bars.length; j++) {
        if (bars[j].time === state.pick[i]) { out.push(bars[j]); break; }
      }
    }
    return out;
  }
  function nearestBar(time) {
    const bars = state.view ? state.view.bars : [];
    const tf = OI.tfById(state.tf);
    let best = null;
    let dist = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const d = Math.abs(bars[i].time - time);
      if (d < dist) { dist = d; best = bars[i]; }
    }
    if (!best || dist > tf.sec / 2) return null;
    return best;
  }
  function selectBar(time) {
    const bar = nearestBar(time);
    if (!bar) return;
    if (state.pick.length >= 2) state.pick = [bar.time];
    else if (state.pick.length === 1 && state.pick[0] === bar.time) return;
    else state.pick.push(bar.time);
    renderCompare();
    paintOverlays();
  }
  function clearPick() {
    state.pick = [];
    renderCompare();
    paintOverlays();
  }
  function renderCompare() {
    const node = $('cmp-body');
    if (!node) return;
    const picks = pickedBars();
    if (!picks.length) {
      node.textContent = state.compareOn
        ? '点一根 K 线作为 A，再点另一根作为 B。短点选择，拖动仍然是平移。'
        : '打开「对比两根」，点一根作为 A，再点另一根作为 B。短点选择，拖动仍然是平移。';
      return;
    }
    if (picks.length < 2) {
      node.textContent = '已选 A ' + fmt8(picks[0].time) + (picks[0].closed === false ? ' · 未收盘' : '') + '。再点另一根作为 B。';
      return;
    }
    const a = picks[0];
    const b = picks[1];
    const cmp = OI.compareBars(a, b);
    function row(bar, name) {
      return name + ' ' + fmt8(bar.time) + (bar.closed === false ? ' · 未收盘' : '')
        + '\n收 ' + fmtN(bar.close, 1)
        + ' · 量 ' + fmtQty(bar.volume)
        + ' · 买 ' + fmtQty(bar.buy)
        + ' · 卖 ' + fmtQty(bar.sell)
        + ' · 持仓 ' + (bar.oiBtc == null ? '—' : fmtN(bar.oiBtc, 1) + ' BTC');
    }
    node.textContent = [
      row(a, 'A'),
      row(b, 'B'),
      'B − A',
      OI.formatDelta('量', cmp.volume.diff, cmp.volume.pct, 'BTC'),
      OI.formatDelta('主动买', cmp.buy.diff, cmp.buy.pct, 'BTC'),
      OI.formatDelta('主动卖', cmp.sell.diff, cmp.sell.pct, 'BTC'),
      OI.formatDelta('持仓', cmp.oi.diff, cmp.oi.pct, 'BTC'),
      OI.formatDelta('价格', cmp.close.diff, cmp.close.pct, 'U')
    ].join('\n');
  }
  const TREND_KEY = 'oi-vol-trend-v1';
  function fmtPct(p) {
    if (p == null || !Number.isFinite(p)) return '—';
    return (p > 0 ? '+' : '') + (p * 100).toFixed(2) + '%';
  }
  function loadTrend() {
    try {
      const raw = JSON.parse(localStorage.getItem(TREND_KEY) || 'null');
      if (!raw) return;
      const thr = Number(raw.thr);
      if (thr >= 0.005 && thr <= 0.2) state.trendThr = thr;
      if (raw.from != null && raw.to != null) {
        state.trendFrom = raw.from;
        state.trendTo = raw.to;
      }
    } catch (e) {}
  }
  function saveTrend() {
    try {
      localStorage.setItem(TREND_KEY, JSON.stringify({ from: state.trendFrom, to: state.trendTo, thr: state.trendThr }));
    } catch (e) {}
  }
  function applyTrendScroll() {
    if (!state.charts) return;
    const on = state.trendOn;
    state.charts.vol.applyOptions({
      handleScroll: { pressedMouseMove: !on, horzTouchDrag: !on, vertTouchDrag: false },
      handleScale: { pinch: true, mouseWheel: true }
    });
  }
  function renderTrend() {
    const verdict = $('trend-verdict');
    const body = $('trend-body');
    if (!verdict || !body) return;
    const slice = barsBetween(state.trendFrom, state.trendTo);
    const result = slice.length >= 3 ? OI.volumeTrend(slice, state.trendThr) : null;
    state.trend = result && result.ok ? result : null;
    const sheet = state.trendOn || !!(state.trend || state.trendMsg);
    document.body.classList.toggle('trend-sheet', sheet);
    if (!slice.length && !state.trendMsg) {
      verdict.className = 'kind';
      verdict.textContent = '—';
      body.textContent = state.trendOn
        ? '在成交量上按住横拖，至少 3 根。一根手指选区间，双指仍然缩放。'
        : '打开「量趋势」，在成交量上按住横拖，至少 3 根。拖的时候不平移，双指缩放还可以用。';
      return;
    }
    if (state.trendMsg && (!result || !result.ok)) {
      verdict.className = 'kind';
      verdict.textContent = '—';
      body.textContent = state.trendMsg;
      return;
    }
    if (!result || !result.ok) {
      verdict.className = 'kind';
      verdict.textContent = '—';
      body.textContent = (result && result.excludedLive ? '未收盘已排除。' : '') + '已收盘不足 3 根，再拉长一点。';
      return;
    }
    verdict.className = 'kind ' + result.verdict;
    verdict.textContent = result.verdictLabel;
    const lines = [
      fmt8(result.from) + ' → ' + fmt8(result.to) + ' · ' + result.n + ' 根',
      result.excludedLive ? '未收盘已排除' : '',
      '斜率 ' + (result.slope > 0 ? '+' : '') + result.slope.toFixed(2) + ' BTC/根 · ' + fmtPct(result.slopePct) + '/根',
      'R² ' + result.r2.toFixed(2) + ' · 趋势强度 ' + result.strength,
      '前半均量 ' + fmtQty(result.firstAvg) + ' · 后半 ' + fmtQty(result.secondAvg) + ' · ' + fmtPct(result.halfPct),
      '主动买量趋势 ' + result.buyDir + ' · 主动卖量趋势 ' + result.sellDir,
      '价格 ' + (result.priceDiff > 0 ? '+' : '') + fmtN(result.priceDiff, 1) + ' U · ' + fmtPct(result.pricePct),
      result.combo ? result.combo + ' · ' + result.comboNote : result.comboNote
    ];
    body.textContent = lines.filter(Boolean).join('\n');
  }
  function clearTrend() {
    state.trendFrom = null;
    state.trendTo = null;
    state.trendDrag = null;
    state.trendMsg = '';
    state.trend = null;
    saveTrend();
    renderTrend();
    paintOverlays();
  }
  function setCompare(on) {
    state.compareOn = !!on;
    $('cmp-toggle').setAttribute('aria-pressed', String(state.compareOn));
    document.body.classList.toggle('compare-on', state.compareOn);
    if (state.compareOn && state.trendOn) setTrend(false);
    renderCompare();
  }
  function setTrend(on) {
    state.trendOn = !!on;
    $('trend-toggle').setAttribute('aria-pressed', String(state.trendOn));
    document.body.classList.toggle('trend-on', state.trendOn);
    applyTrendScroll();
    if (state.trendOn && state.compareOn) {
      state.compareOn = false;
      $('cmp-toggle').setAttribute('aria-pressed', 'false');
      document.body.classList.remove('compare-on');
      renderCompare();
    }
    renderTrend();
    paintOverlays();
  }
  function timeAtVol(x) {
    if (!state.charts) return null;
    const ts = state.charts.vol.timeScale();
    let time = null;
    try { time = ts.coordinateToTime(x); } catch (e) { time = null; }
    if (typeof time === 'number') return time;
    let logical = null;
    try { logical = ts.coordinateToLogical(x); } catch (e2) { logical = null; }
    const bars = state.view ? state.view.bars : [];
    if (logical == null || !bars.length) return null;
    const i = Math.max(0, Math.min(bars.length - 1, Math.round(logical)));
    return bars[i].time;
  }
  function bindTrend() {
    loadTrend();
    const input = $('trend-thr');
    if (input) {
      input.value = String(Math.round(state.trendThr * 1000) / 10);
      input.addEventListener('change', function () {
        const v = Number(input.value);
        const pct = Math.max(0.5, Math.min(20, Number.isFinite(v) ? v : 3));
        input.value = String(pct);
        state.trendThr = pct / 100;
        saveTrend();
        renderTrend();
        paintOverlays();
      });
    }
    $('trend-toggle').addEventListener('click', function () { setTrend(!state.trendOn); });
    const plot = document.querySelector('.pane.vol .plot');
    const pointers = new Set();
    let drag = null;
    plot.addEventListener('pointerdown', function (e) {
      pointers.add(e.pointerId);
      if (!state.trendOn || pointers.size > 1 || (e.button != null && e.button !== 0)) {
        drag = null;
        state.trendDrag = null;
        return;
      }
      const rect = plot.getBoundingClientRect();
      if (e.clientX > rect.right - 96) return;
      const time = timeAtVol(e.clientX - rect.left);
      if (time == null) return;
      drag = { id: e.pointerId, time: time };
      state.trendDrag = { from: time, to: time };
      state.trendMsg = '';
      try { plot.setPointerCapture(e.pointerId); } catch (err) {}
      paintOverlays();
    });
    plot.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      const rect = plot.getBoundingClientRect();
      const time = timeAtVol(Math.min(rect.right - 97, Math.max(rect.left, e.clientX)) - rect.left);
      if (time == null) return;
      state.trendDrag = { from: drag.time, to: time };
      paintOverlays();
    });
    function endDrag(e) {
      pointers.delete(e.pointerId);
      if (!drag || e.pointerId !== drag.id) return;
      const span = state.trendDrag;
      drag = null;
      state.trendDrag = null;
      if (!span) return;
      const slice = barsBetween(span.from, span.to);
      if (slice.length < 3) {
        state.trendMsg = '至少拖过 3 根。';
        renderTrend();
        paintOverlays();
        return;
      }
      state.trendFrom = slice[0].time;
      state.trendTo = slice[slice.length - 1].time;
      state.trendMsg = '';
      saveTrend();
      renderTrend();
      paintOverlays();
    }
    plot.addEventListener('pointerup', endDrag);
    plot.addEventListener('pointercancel', endDrag);
    const handle = $('trend-handle');
    let cardDrag = null;
    handle.addEventListener('pointerdown', function (e) {
      if (window.innerWidth > 900 || e.target.closest('input, button')) return;
      const card = $('trend-card');
      const rect = card.getBoundingClientRect();
      cardDrag = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      card.style.width = rect.width + 'px';
      card.style.left = rect.left + 'px';
      card.style.top = rect.top + 'px';
      card.style.right = 'auto';
      card.style.bottom = 'auto';
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener('pointermove', function (e) {
      if (!cardDrag || e.pointerId !== cardDrag.id) return;
      const card = $('trend-card');
      const maxL = Math.max(8, window.innerWidth - card.offsetWidth - 8);
      const maxT = Math.max(8, window.innerHeight - card.offsetHeight - 8);
      const left = Math.min(maxL, Math.max(8, e.clientX - cardDrag.dx));
      const top = Math.min(maxT, Math.max(8, e.clientY - cardDrag.dy));
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    });
    handle.addEventListener('pointerup', function (e) {
      if (cardDrag && e.pointerId === cardDrag.id) cardDrag = null;
    });
  }
  function bindCompare() {
    const toggle = $('cmp-toggle');
    toggle.addEventListener('click', function () { setCompare(!state.compareOn); });
    $('cmp-clear').addEventListener('click', function () { clearPick(); clearTrend(); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '')) return;
      clearPick();
      clearTrend();
    });
    const host = $('price');
    let down = null;
    host.addEventListener('pointerdown', function (e) {
      if (!state.compareOn || (e.button != null && e.button !== 0)) return;
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    host.addEventListener('pointerup', function (e) {
      if (!down || e.pointerId !== down.id || !state.charts) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (!state.compareOn || moved > 6) return;
      const rect = host.getBoundingClientRect();
      if (e.clientX > rect.right - 96) return;
      let time = null;
      try { time = state.charts.price.timeScale().coordinateToTime(e.clientX - rect.left); } catch (err) { time = null; }
      if (typeof time === 'number') selectBar(time);
    });
  }
  function buildControls() {
    const tfs = $('tfs');
    OI.TFS.forEach(function (tf) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = tf.label;
      btn.setAttribute('aria-pressed', String(tf.id === state.tf));
      btn.addEventListener('click', function () {
        if (state.tf === tf.id) return;
        state.tf = tf.id;
        for (let i = 0; i < tfs.children.length; i++) tfs.children[i].setAttribute('aria-pressed', String(tfs.children[i] === btn));
        load();
      });
      tfs.appendChild(btn);
    });
    const tails = $('tails');
    [6, 12, 24].forEach(function (n) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '近' + n;
      btn.setAttribute('aria-pressed', String(n === state.tail));
      btn.addEventListener('click', function () {
        state.tail = n;
        for (let i = 0; i < tails.children.length; i++) tails.children[i].setAttribute('aria-pressed', String(tails.children[i] === btn));
        if (state.bars.length) applyBars(state.bars, false);
      });
      tails.appendChild(btn);
    });
    $('flat').addEventListener('change', function () {
      const v = Number($('flat').value);
      const pct = Math.max(0.01, Math.min(2, Number.isFinite(v) ? v : 0.1));
      $('flat').value = pct.toFixed(2);
      state.flat = pct / 100;
      if (state.bars.length) applyBars(state.bars, false);
    });
    $('retry').addEventListener('click', load);
    bindTrend();
    bindCompare();
    window.addEventListener('resize', paintOverlays);
  }

  buildControls();
  load();
  window.__oiStatus = function () {
    const last = state.view && state.view.last;
    return {
      tf: state.tf,
      sample: state.sample,
      bars: state.bars.length,
      banner: state.banner,
      kind: last ? last.kind : '',
      counts: state.view ? state.view.counts : null,
      oi: state.oiNow,
      pick: state.pick.slice(),
      compare: document.getElementById('cmp-body') ? document.getElementById('cmp-body').textContent : '',
      trendOn: state.trendOn,
      trend: document.getElementById('trend-body') ? document.getElementById('trend-body').textContent : '',
      verdict: document.getElementById('trend-verdict') ? document.getElementById('trend-verdict').textContent : ''
    };
  };
})();
