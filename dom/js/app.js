'use strict';
/**
 * BTCUSDT 盘口页面。只读 Binance 公开行情。
 * 深度：先订阅 /public 的 diff，再拉 fapi 快照，按序号对齐。
 * 快照失败时改看 depth20，并在横幅里写明这不是完整本地簿。
 * 成交在 /market 的 aggTrade，K 线在 /market 的 kline。
 */
(function () {
  const B = window.DOMBOOK;
  const H = window.DOM_HEAT;
  if (!B || !H) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stackedQuery = window.matchMedia('(max-width: 720px)');
  const TF_LABEL = { '1m': '1 分钟', '5m': '5 分钟', '15m': '15 分钟' };
  const FONT = '12px ui-sans-serif, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  const FONT_B = '600 12px ui-sans-serif, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  const shown = new Map();

  const state = {
    group: 0,
    viewGroup: 0.1,
    priceUser: false,
    priceHalf: 0,
    priceSpan: null,
    writingRange: false,
    scaleGesture: false,
    interval: '1m',
    book: B.createBook(),
    partial: null,
    tape: B.createTape(B.TAPE_MS),
    absorb: B.createAbsorb(),
    prices: [],
    flashes: new Map(),
    eaten: [],
    tickBadge: null,
    prevTouch: null,
    prevAt: 0,
    mode: '',
    lastPx: null,
    lastSide: '',
    midPrice: null,
    bars: [],
    liveBars: [],
    historyReady: false,
    klineNote: '',
    kGen: 0,
    depthGen: 0,
    tradeGen: 0,
    snapGen: 0,
    partialGen: 0,
    snapAttempt: 0,
    snapTimer: 0,
    depthStarted: false,
    depthDown: false,
    tradeUp: null,
    klineUp: null,
    stopDepth: null,
    stopTrade: null,
    stopKline: null,
    stopPartial: null,
    banner: '',
    hudKey: '',
    depthKey: '',
    depthAt: 0,
    depthSnap: null,
    liveAt: 0,
    hiddenAt: 0,
    chart: null,
    candle: null,
    volume: null,
    priceLine: null,
    priceLinePx: null,
    heat: H.createHeat(),
    heatOn: true,
    heatMode: 'total',
    heatNote: '',
    heatRects: [],
    heatAt: 0,
    heatJob: false
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function colors() {
    return {
      ask: cssVar('--ask'),
      bid: cssVar('--bid'),
      askBar: cssVar('--ask-bar'),
      bidBar: cssVar('--bid-bar'),
      bestAsk: cssVar('--best-ask'),
      bestBid: cssVar('--best-bid'),
      text: cssVar('--text'),
      sub: cssVar('--sub'),
      beam: cssVar('--beam'),
      amber: cssVar('--amber'),
      grid: cssVar('--grid'),
      bg: cssVar('--bg'),
      card: cssVar('--card'),
      flash: cssVar('--flash')
    };
  }

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem('dom-book-v1') || 'null');
      if (!raw) return;
      state.group = B.matchGroup(raw.group);
      state.interval = B.matchInterval(raw.interval);
      if (raw.heatOn === false) state.heatOn = false;
      if (raw.heatMode === 'delta') state.heatMode = 'delta';
    } catch (e) { /* 隐私模式读不到时用默认档 */ }
  }
  function savePrefs() {
    try {
      localStorage.setItem('dom-book-v1', JSON.stringify({
        group: state.group,
        interval: state.interval,
        heatOn: state.heatOn,
        heatMode: state.heatMode
      }));
    } catch (e) {}
  }
  function setPill(id, mode, text, title) {
    const node = $(id);
    const tip = title || text;
    if (node.dataset.mode === mode && node.textContent === text && node.title === tip) return;
    node.dataset.mode = mode;
    node.textContent = text;
    node.title = tip;
  }
  function setBanner(text) {
    state.banner = text || '';
    $('banner').hidden = !text;
    $('banner-text').textContent = text || '';
  }
  async function getText(url) {
    let res;
    try {
      res = await fetch(url, { cache: 'no-store' });
    } catch (e) {
      const err = new Error('没有读到 HTTP 状态');
      err.network = true;
      throw err;
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const body = JSON.parse(text);
        if (body && body.msg) msg = body.msg;
      } catch (e2) {}
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return text;
  }

  function view() {
    if (state.book.synced && B.bookTouch(state.book)) return { book: state.book, mode: 'synced' };
    if (state.partial && Date.now() - state.partial.at < 2000 && B.bookTouch(state.partial.book)) {
      return { book: state.partial.book, mode: 'partial' };
    }
    if (B.bookTouch(state.book)) return { book: state.book, mode: 'stale' };
    return { book: null, mode: 'empty' };
  }
  function bookStatus() {
    const v = view();
    if (v.mode === 'synced') return { mode: 'ok', text: '盘口 · 已同步', title: '本地盘口已按 diff 序号和快照对齐' };
    if (state.book.reason === 'pu' || state.book.reason === 'bridge') {
      return { mode: 'bad', text: '盘口 · 跳号重同步', title: '更新序号对不上，正在重新要深度快照' };
    }
    if (v.mode === 'partial') {
      return { mode: 'bad', text: '盘口 · 前20档', title: '深度快照还没成功。现在只显示实时前 20 档，不是完整本地簿' };
    }
    if (state.depthDown) return { mode: 'bad', text: '盘口 · 重连中', title: '深度连接断开了，正在重连并重新同步' };
    if (!state.depthStarted) return { mode: 'wait', text: '盘口 · 未连接', title: '还没有连接深度' };
    return { mode: 'wait', text: '盘口 · 同步中', title: '正在缓存 diff，并请求 /fapi/v1/depth 快照' };
  }

  function openSocket(url, genFn, handlers) {
    let attempt = 0;
    let socket = null;
    let timer = 0;
    let stopped = false;
    const gen = genFn();
    function connect() {
      if (stopped || gen !== genFn()) return;
      try { socket = new WebSocket(url); }
      catch (e) { schedule(); return; }
      socket.onopen = function () {
        if (stopped || gen !== genFn()) return;
        attempt = 0;
        if (handlers.open) handlers.open();
      };
      socket.onmessage = function (ev) {
        if (stopped || gen !== genFn()) return;
        if (handlers.message) handlers.message(ev.data);
      };
      socket.onerror = function () {};
      socket.onclose = function () {
        if (stopped || gen !== genFn()) return;
        if (handlers.down) handlers.down();
        schedule();
      };
    }
    function schedule() {
      attempt += 1;
      timer = setTimeout(connect, B.backoffMs(attempt));
    }
    connect();
    return function stop() {
      stopped = true;
      clearTimeout(timer);
      if (socket && socket.readyState < 2) {
        try { socket.close(); } catch (e) {}
      }
    };
  }

  function scheduleSnapshot(immediate) {
    state.snapGen += 1;
    const gen = state.snapGen;
    clearTimeout(state.snapTimer);
    const wait = immediate ? 0 : B.backoffMs(Math.max(1, state.snapAttempt));
    state.snapTimer = setTimeout(function () { fetchSnapshot(gen); }, wait);
  }
  async function fetchSnapshot(gen) {
    if (gen !== state.snapGen) return;
    try {
      const text = await getText(B.depthRestUrl());
      if (gen !== state.snapGen) return;
      const snap = B.parseSnapshot(text);
      if (snap.error) {
        const err = new Error(snap.error);
        err.status = 200;
        throw err;
      }
      const result = B.applySnapshot(state.book, snap);
      const touch = B.bookTouch(state.book);
      if (state.book.synced && touch && touch.spreadTicks >= 0) {
        state.snapAttempt = 0;
        setBanner('');
        stopPartial();
      } else if (result.action === 'resync' || !touch || touch.spreadTicks < 0) {
        state.snapAttempt += 1;
        state.book.synced = false;
        state.book.hasSnapshot = false;
        if (!state.book.reason || state.book.reason === 'live' || state.book.reason === 'snapshot') state.book.reason = 'bridge';
        ensurePartial();
        scheduleSnapshot(false);
      } else {
        setTimeout(function () {
          if (!state.book.synced) ensurePartial();
        }, 1200);
      }
      onBookView();
    } catch (e) {
      if (gen !== state.snapGen) return;
      state.snapAttempt += 1;
      const status = e.status ? ('HTTP ' + e.status + ' ') : '';
      setBanner('深度快照失败（' + status + (e.message || '没有读到状态') + '）。正在重试。下面先显示实时前 20 档，快照恢复后会换成完整本地盘口。');
      ensurePartial();
      scheduleSnapshot(false);
    }
  }
  function ensurePartial() {
    if (state.stopPartial || state.book.synced) return;
    state.partialGen += 1;
    const gen = state.partialGen;
    state.stopPartial = openSocket(B.partialWsUrl(), function () { return state.partialGen; }, {
      message: function (data) {
        if (state.book.synced || gen !== state.partialGen) return;
        const ev = B.parseDepthMessage(data);
        if (!ev) return;
        state.partial = { book: B.bookFromLevels(ev.b, ev.a), at: Date.now() };
        onBookView();
      }
    });
  }
  function stopPartial() {
    state.partialGen += 1;
    if (state.stopPartial) state.stopPartial();
    state.stopPartial = null;
    state.partial = null;
  }
  function startDepth() {
    if (state.stopDepth) state.stopDepth();
    const prev = state.book;
    state.depthGen += 1;
    state.book = B.createBook();
    if (prev && (prev.bids.size || prev.asks.size)) {
      state.book.bids = prev.bids;
      state.book.asks = prev.asks;
      state.book.reason = 'reconnect';
    }
    state.depthStarted = true;
    state.depthDown = false;
    state.stopDepth = openSocket(B.depthWsUrl(), function () { return state.depthGen; }, {
      open: function () {
        state.depthDown = false;
        state.book.synced = false;
        state.book.hasSnapshot = false;
        state.book.buffer = [];
        state.book.prevU = null;
        scheduleSnapshot(true);
      },
      down: function () {
        state.depthDown = true;
        state.book.synced = false;
        state.book.hasSnapshot = false;
        state.book.buffer = [];
        state.book.reason = 'reconnect';
        ensurePartial();
      },
      message: function (data) {
        const result = B.pushDepth(state.book, data);
        if (result.action === 'resync') {
          state.snapAttempt = Math.max(1, state.snapAttempt);
          ensurePartial();
          scheduleSnapshot(false);
        }
        const touch = B.bookTouch(state.book);
        if (state.book.synced && touch && touch.spreadTicks < 0) {
          state.book.synced = false;
          state.book.hasSnapshot = false;
          state.book.reason = 'bridge';
          scheduleSnapshot(false);
        }
        onBookView();
      }
    });
  }
  function startTrades() {
    if (state.stopTrade) state.stopTrade();
    state.tradeGen += 1;
    state.stopTrade = openSocket(B.tradeWsUrl(), function () { return state.tradeGen; }, {
      open: function () { state.tradeUp = true; },
      down: function () { state.tradeUp = false; },
      message: function (data) {
        const tr = B.parseAggTrade(data);
        if (!tr) return;
        const now = Date.now();
        const tick = B.toTick(tr.price);
        if (tick != null) H.addPrint(state.heat, { id: tr.id, tick: tick, time: tr.time || now, qty: tr.qty, side: tr.side }, now);
        B.pushTrade(state.tape, { price: tr.price, qty: tr.qty, side: tr.side, t: tr.time || now }, now);
        state.lastPx = tr.price;
        if (state.drawLayer && state.drawLayer.onPrice) state.drawLayer.onPrice(tr.price, tr.time || now);
        state.lastSide = tr.side;
        const v = view();
        if (v.book) B.absorbOnTrade(state.absorb, tr, v.book, state.group, now);
        if (tick != null) {
          const g = B.groupTicks(state.viewGroup || 0.1);
          const side = tr.side === 'buy' ? 'ask' : 'bid';
          const bucket = side === 'ask' ? B.askBucket(tick, g) : B.bidBucket(tick, g);
          state.flashes.set(side + ':' + bucket, now);
        }
      }
    });
  }

  function clock(time) {
    const d = new Date(Number(time) * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function ensureChart() {
    if (state.chart || !window.LightweightCharts) {
      if (!window.LightweightCharts && $('chart') && !$('chart').dataset.missing) {
        $('chart').dataset.missing = '1';
        $('chart').appendChild(el('p', '', 'K 线组件没有加载'));
      }
      return;
    }
    const LW = window.LightweightCharts;
    const node = $('chart');
    try {
      const chart = LW.createChart(node, {
        layout: { background: { color: 'rgba(0,0,0,0)' }, textColor: cssVar('--sub') || '#9aa3b2', fontFamily: '-apple-system, "PingFang SC", sans-serif', fontSize: 11 },
        grid: { vertLines: { color: cssVar('--grid') }, horzLines: { color: cssVar('--grid') } },
        rightPriceScale: { borderVisible: false, autoScale: true, scaleMargins: { top: 0.06, bottom: 0.22 } },
        timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 5, barSpacing: 7 },
        crosshair: { mode: LW.CrosshairMode ? LW.CrosshairMode.Normal : 0 },
        handleScroll: { vertTouchDrag: false, horzTouchDrag: true, mouseWheel: true, pressedMouseMove: true },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: false } },
        localization: { locale: 'zh-CN', timeFormatter: clock }
      });
      const candle = chart.addCandlestickSeries({
        upColor: cssVar('--bid'),
        downColor: cssVar('--ask'),
        borderVisible: false,
        wickUpColor: cssVar('--bid'),
        wickDownColor: cssVar('--ask'),
        priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
        autoscaleInfoProvider: function (original) {
          if (state.priceSpan && state.priceSpan.max > state.priceSpan.min) {
            return { priceRange: { minValue: state.priceSpan.min, maxValue: state.priceSpan.max } };
          }
          return original ? original() : null;
        }
      });
      const volume = chart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol',
        priceLineVisible: false,
        lastValueVisible: false
      });
      chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.78, bottom: 0 } });
      chart.timeScale().applyOptions({ tickMarkFormatter: function (time) { return clock(time); } });
      const ro = new ResizeObserver(function () {
        const w = node.clientWidth;
        const h = node.clientHeight;
        if (w > 0 && h > 0) chart.resize(w, h);
      });
      ro.observe(node);
      if (node.clientWidth > 0 && node.clientHeight > 0) chart.resize(node.clientWidth, node.clientHeight);
      state.chart = chart;
      state.candle = candle;
      state.volume = volume;
      if (window.DOM_DRAW && $('draw-layer') && $('drawbar')) {
        state.drawLayer = window.DOM_DRAW.attach({
          chart: chart,
          series: candle,
          host: $('chart-wrap') || node,
          canvas: $('draw-layer'),
          bar: $('drawbar'),
          getBars: function () { return state.bars; }
        });
      }
    } catch (e) {
      window.__domError = String(e && e.stack || e);
      node.appendChild(el('p', '', 'K 线没有建起来'));
    }
  }
  function barPoint(bar) {
    return { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
  }
  function volPoint(bar) {
    return { time: bar.time, value: bar.volume, color: bar.close >= bar.open ? cssVar('--bid-bar') : cssVar('--ask-bar') };
  }
  function paintChart(bars) {
    ensureChart();
    if (!state.candle) return;
    state.candle.setData(bars.map(barPoint));
    state.volume.setData(bars.map(volPoint));
  }
  function paintBar(bar) {
    ensureChart();
    if (!state.candle) return;
    try {
      state.candle.update(barPoint(bar));
      state.volume.update(volPoint(bar));
      if (state.drawLayer && state.drawLayer.onPrice && bar.close > 0) state.drawLayer.onPrice(bar.close, Date.now());
    } catch (e) {
      paintChart(state.bars);
    }
  }
  async function loadHistory(gen) {
    state.historyReady = false;
    try {
      const text = await getText(B.klineRestUrl(state.interval));
      if (gen !== state.kGen) return;
      const parsed = B.parseKlineResponse(text);
      let bars = parsed.bars;
      for (let i = 0; i < state.liveBars.length; i++) bars = B.upsertBar(bars, state.liveBars[i]);
      state.bars = bars;
      state.historyReady = true;
      state.klineNote = bars.length ? '' : '历史 K 线是空的';
      paintChart(state.bars);
    } catch (e) {
      if (gen !== state.kGen) return;
      state.bars = state.liveBars.slice();
      state.historyReady = true;
      state.klineNote = e.status ? ('历史 K 线 HTTP ' + e.status) : ('历史 K 线没读到：' + (e.message || ''));
      paintChart(state.bars);
    }
  }
  function startKlines() {
    if (state.stopKline) state.stopKline();
    state.kGen += 1;
    const gen = state.kGen;
    state.bars = [];
    state.liveBars = [];
    state.historyReady = false;
    state.klineNote = '';
    paintChart([]);
    loadHistory(gen);
    state.stopKline = openSocket(B.klineWsUrl(state.interval), function () { return state.kGen; }, {
      open: function () { state.klineUp = true; },
      down: function () { state.klineUp = false; },
      message: function (data) {
        const parsed = B.parseKlineEvent(data);
        if (!parsed || parsed.interval !== state.interval) return;
        state.liveBars = B.upsertBar(state.liveBars, parsed.bar);
        if (!state.historyReady) return;
        state.bars = B.upsertBar(state.bars, parsed.bar);
        paintBar(parsed.bar);
      }
    });
  }

  function onBookView() {
    const v = view();
    const now = Date.now();
    if (v.mode !== state.mode) {
      state.mode = v.mode;
      state.prevTouch = null;
      B.resetAbsorb(state.absorb);
    }
    if (!v.book) return;
    const touch = B.bookTouch(v.book);
    if (!touch) return;
    if (state.prevTouch && now - state.prevAt < 700) {
      const step = B.tickStep(state.prevTouch, touch);
      if (step) state.tickBadge = { text: step.text, dir: step.dir, until: now + 1600 };
      const hits = B.eaten(state.prevTouch, touch, state.tape, now);
      for (let i = 0; i < hits.length; i++) {
        state.eaten.push({ tick: hits[i].tick, side: hits[i].side, text: hits[i].text, until: now + 1200 });
      }
      if (state.eaten.length > 6) state.eaten.splice(0, state.eaten.length - 6);
    }
    state.prevTouch = { bidTick: touch.bidTick, askTick: touch.askTick, bidQty: touch.bidQty, askQty: touch.askQty };
    state.prevAt = now;
    B.pushPrice(state.prices, touch, now);
    state.midPrice = (touch.bidTick + touch.askTick) / 20;
    B.absorbOnBook(state.absorb, v.book, state.viewGroup || 0.1, now);
  }

  function paintControls() {
    const groups = $('groups');
    groups.replaceChildren();
    [{ v: 0, label: '自动', tip: '按右边价格轴自动聚合，和K线同一条竖轴' }].concat(B.GROUPS.map(function (g) {
      return { v: g, label: String(g), tip: '按 ' + g + ' USDT 聚合' };
    })).forEach(function (opt) {
      const b = el('button', '', opt.label);
      b.type = 'button';
      b.title = opt.tip;
      const on = opt.v === 0 ? state.group === 0 : Math.abs(opt.v - state.group) < 1e-9;
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', function () {
        if (on) return;
        state.group = opt.v;
        B.resetAbsorb(state.absorb);
        savePrefs();
        paintControls();
      });
      groups.appendChild(b);
    });
    const tfs = $('tfs');
    tfs.replaceChildren();
    B.INTERVALS.forEach(function (iv) {
      const b = el('button', '', iv === '1m' ? '1分' : iv === '5m' ? '5分' : '15分');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(iv === state.interval));
      b.addEventListener('click', function () {
        if (state.interval === iv) return;
        state.interval = iv;
        savePrefs();
        $('chart-title').textContent = TF_LABEL[iv];
        paintControls();
        startKlines();
      });
      tfs.appendChild(b);
    });
    $('chart-title').textContent = TF_LABEL[state.interval] || '1 分钟';
  }
  function renderHud(now) {
    const sum = B.tapeSummary(state.tape, now);
    const v = view();
    const touch = v.book ? B.bookTouch(v.book) : null;
    const stuck = B.evaluateStuck(
      state.prices,
      state.tape,
      now,
      B.stuckThreshold(touch ? touch.askQty : 0),
      B.stuckThreshold(touch ? touch.bidQty : 0)
    );
    const key = [sum.buyN, sum.buyQty.toFixed(3), sum.sellN, sum.sellQty.toFixed(3), stuck.text, stuck.sub].join('|');
    if (key !== state.hudKey) {
      state.hudKey = key;
      const body = $('hud-body');
      body.replaceChildren();
      const buy = el('div', 'row buy');
      buy.appendChild(el('span', '', '主动买'));
      buy.appendChild(el('b', '', sum.buyN + ' 笔  ' + sum.buyQty.toFixed(3)));
      const sell = el('div', 'row sell');
      sell.appendChild(el('span', '', '主动卖'));
      sell.appendChild(el('b', '', sum.sellN + ' 笔  ' + sum.sellQty.toFixed(3)));
      body.appendChild(buy);
      body.appendChild(sell);
      if (stuck.stuck) {
        body.appendChild(el('div', 'stuck', stuck.text));
        if (stuck.sub) body.appendChild(el('div', 'sub', stuck.sub));
      }
      settleHud();
    }
    if (now - state.liveAt > 2000) {
      state.liveAt = now;
      const px = state.lastPx ? B.fmtTick(B.toTick(state.lastPx)) : '—';
      $('live').textContent = 'BTCUSDT ' + px + '。' + bookStatus().text + '。主动买 ' + sum.buyN + ' 笔，主动卖 ' + sum.sellN + ' 笔。' + (stuck.text || '');
    }
  }
  function renderChrome(touch, now) {
    const last = $('last');
    const px = state.lastPx != null ? state.lastPx : (touch ? (touch.bidTick + touch.askTick) / 20 : null);
    const text = px != null ? B.fmtTick(B.toTick(px)) : '—';
    if (last.textContent !== text) last.textContent = text;
    const cls = state.lastSide === 'buy' ? 'buy' : state.lastSide === 'sell' ? 'sell' : '';
    if (last.className !== cls) last.className = cls;
    const spread = touch && touch.spreadTicks >= 0 ? ('价差 ' + B.fmtTick(touch.spreadTicks)) : '价差 —';
    if ($('spread').textContent !== spread) $('spread').textContent = spread;
    const st = bookStatus();
    setPill('st-book', st.mode, st.text, st.title);
    if (state.tradeUp === true) setPill('st-trade', 'ok', '成交 · 已连接', 'btcusdt@aggTrade 已连接');
    else if (state.tradeUp === false) setPill('st-trade', 'bad', '成交 · 重连', '主动成交流断开了，正在重连');
    else setPill('st-trade', 'wait', '成交 · 未连接', '正在连接主动成交');
    if (state.klineUp === true) setPill('st-kline', state.klineNote ? 'bad' : 'ok', 'K线 · 已连接', state.klineNote || '实时 K 线已连接');
    else if (state.klineUp === false) setPill('st-kline', 'bad', 'K线 · 重连', state.klineNote || 'K 线连接断开了');
    else setPill('st-kline', 'wait', 'K线 · 未连接', '正在连接 K 线');
    const note = $('chart-note');
    const noteText = state.klineNote && state.bars.length < 2 ? state.klineNote + '。图上只画已经收到的实时 K 线。' : '';
    note.hidden = !noteText;
    note.textContent = noteText;
    const tick = $('tick');
    if (state.tickBadge && state.tickBadge.until > now) {
      tick.hidden = false;
      tick.textContent = state.tickBadge.text;
      tick.className = 'tick ' + (state.tickBadge.dir === 'up' ? 'up' : 'dn');
    } else if (!tick.hidden) {
      tick.hidden = true;
      tick.textContent = '';
    }
  }

  function smooth(key, target) {
    const prev = shown.has(key) ? shown.get(key) : target;
    const next = reduceMotion ? target : prev + (target - prev) * 0.38;
    const value = Math.abs(next - target) < 0.01 ? target : next;
    shown.set(key, value);
    return value;
  }
  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, radius);
    else {
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }
  }
  function syncPriceLine() {
    if (!state.candle || !(state.midPrice > 0)) return;
    if (state.priceLine && state.priceLinePx != null && Math.abs(state.priceLinePx - state.midPrice) < 0.04) return;
    const color = cssVar('--beam');
    if (!state.priceLine) {
      state.priceLine = state.candle.createPriceLine({
        price: state.midPrice,
        color: color,
        lineWidth: 1,
        axisLabelVisible: true,
        title: ''
      });
    } else {
      state.priceLine.applyOptions({ price: state.midPrice, color: color });
    }
    state.priceLinePx = state.midPrice;
  }
  function alignBeam() {
    const beam = $('beam');
    if (stackedQuery.matches || !(state.midPrice > 0) || !state.candle) {
      beam.hidden = true;
      return null;
    }
    let y = null;
    try { y = state.candle.priceToCoordinate(state.midPrice); } catch (e) { y = null; }
    if (y == null || !Number.isFinite(y)) {
      beam.hidden = true;
      return null;
    }
    const stage = $('stage').getBoundingClientRect();
    const chart = $('chart').getBoundingClientRect();
    const canvas = $('ladder').getBoundingClientRect();
    beam.hidden = false;
    beam.style.top = (chart.top - stage.top + y) + 'px';
    return chart.top + y - canvas.top;
  }
  function flashAlpha(key, now) {
    const t = state.flashes.get(key);
    if (!t) return 0;
    const age = now - t;
    if (age > 280) {
      state.flashes.delete(key);
      return 0;
    }
    return 1 - age / 280;
  }
  function rowLabel(row, now) {
    const parts = [];
    if (row.ask > 0 || row.bestAsk) {
      const ask = B.absorbAt(state.absorb, 'ask', row.tick, now);
      if (ask && ask.refillText) parts.push(ask.refillText);
      if (ask && ask.label) parts.push(ask.label);
    }
    if (row.bid > 0 || row.bestBid) {
      const bid = B.absorbAt(state.absorb, 'bid', row.tick, now);
      if (bid && bid.refillText && parts.indexOf(bid.refillText) < 0) parts.push(bid.refillText);
      if (bid && bid.label && parts.indexOf(bid.label) < 0) parts.push(bid.label);
    }
    return parts.join(' ');
  }

  function readRange() {
    return state.priceSpan && state.priceSpan.max > state.priceSpan.min ? state.priceSpan : null;
  }
  function writeRange(min, max) {
    if (!state.chart || !(max > min) || !(min > 0)) return;
    const prev = state.priceSpan;
    if (prev && Math.abs(prev.min - min) < 0.02 && Math.abs(prev.max - max) < 0.02) return;
    state.priceSpan = { min: min, max: max };
    try { state.chart.priceScale('right').applyOptions({ autoScale: true }); } catch (e) {}
  }
  function ensureRange() {
    if (!state.candle || !(state.midPrice > 0) || state.priceUser) return;
    const half = state.priceHalf > 1 ? state.priceHalf : Math.max(20, state.midPrice * 0.0016);
    writeRange(state.midPrice - half, state.midPrice + half);
  }
  function axisNow() {
    const r = readRange();
    if (!r || !state.candle) return null;
    let yMin = null;
    let yMax = null;
    try {
      yMin = state.candle.priceToCoordinate(r.min);
      yMax = state.candle.priceToCoordinate(r.max);
    } catch (e) {}
    const chart = $('chart').getBoundingClientRect();
    const ladder = $('ladder').getBoundingClientRect();
    const stacked = stackedQuery.matches;
    const height = Math.max(1, ladder.height);
    return {
      range: r,
      stacked: stacked,
      priceToY: function (price) {
        if (stacked || yMin == null || yMax == null || yMin === yMax) return B.yFromPrice(price, height, r.min, r.max);
        const cy = yMin + (price - r.min) * (yMax - yMin) / (r.max - r.min);
        return B.alignedY(cy, chart.top, ladder.top);
      },
      yToPrice: function (y) {
        if (stacked || yMin == null || yMax == null || yMin === yMax) return B.priceFromY(y, height, r.min, r.max);
        const cy = y - chart.top + ladder.top;
        return r.min + (cy - yMin) * (r.max - r.min) / (yMax - yMin);
      }
    };
  }
  function zoomAt(price, factor) {
    const r = readRange();
    if (!r || !Number.isFinite(price)) return;
    const next = B.zoomRange(r.min, r.max, price, factor, {
      minSpan: 1,
      maxSpan: Math.max(80, (state.midPrice || price) * 0.08)
    });
    if (!next) return;
    state.priceUser = true;
    state.priceHalf = (next.max - next.min) / 2;
    writeRange(next.min, next.max);
  }
  function panBy(delta) {
    const r = readRange();
    if (!r) return;
    const next = B.panRange(r.min, r.max, delta);
    if (!next) return;
    state.priceUser = true;
    state.priceHalf = (next.max - next.min) / 2;
    writeRange(next.min, next.max);
  }
  function bindScale() {
    const canvas = $('ladder');
    const pointers = new Map();
    let pan = null;
    let pinch = null;
    canvas.title = '滚轮或双指缩放价格，上下拖动平移。双击回到现价。和右侧K线共用一条价格轴。';
    canvas.style.touchAction = 'none';
    canvas.addEventListener('wheel', function (e) {
      const axis = axisNow();
      if (!axis) return;
      e.preventDefault();
      zoomAt(axis.yToPrice(e.offsetY), Math.exp(e.deltaY * 0.0011));
    }, { passive: false });
    canvas.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2) {
        pan = null;
        const pts = Array.from(pointers.values());
        pinch = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, range: readRange() };
      } else {
        pan = { y: e.clientY, range: readRange(), moved: false };
      }
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2 && pinch && pinch.range) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (pinch.dist > 12 && dist > 12) {
          const rect = canvas.getBoundingClientRect();
          const y = (pts[0].y + pts[1].y) / 2 - rect.top;
          const axis = axisNow();
          zoomAt(axis ? axis.yToPrice(y) : (pinch.range.min + pinch.range.max) / 2, pinch.dist / dist);
          pinch.dist = dist;
          pinch.range = readRange();
        }
        return;
      }
      if (!pan || !pan.range || pointers.size !== 1) return;
      const dy = e.clientY - pan.y;
      if (!pan.moved && Math.abs(dy) < 5) return;
      pan.moved = true;
      const rect = canvas.getBoundingClientRect();
      const span = pan.range.max - pan.range.min;
      panBy(dy / Math.max(1, rect.height) * span);
      pan.y = e.clientY;
      pan.range = readRange() || pan.range;
    });
    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) pan = null;
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('dblclick', function () {
      state.priceUser = false;
      state.priceHalf = 0;
      ensureRange();
    });
    const chartHost = $('chart-wrap') || $('chart');
    let axisDrag = null;
    chartHost.addEventListener('wheel', function (e) {
      const box = $('chart').getBoundingClientRect();
      const onAxis = e.clientX > box.right - 76;
      if (!onAxis && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const localY = e.clientY - box.top;
      let price = state.midPrice;
      try {
        const v = state.candle && state.candle.coordinateToPrice(localY);
        if (Number.isFinite(v)) price = v;
      } catch (err) {}
      zoomAt(price, Math.exp(e.deltaY * 0.0011));
    }, { passive: false, capture: true });
    chartHost.addEventListener('pointerdown', function (e) {
      const box = $('chart').getBoundingClientRect();
      if (e.clientX <= box.right - 76) return;
      if (e.button != null && e.button !== 0) return;
      axisDrag = { y: e.clientY, range: readRange() };
      state.priceUser = true;
    });
    chartHost.addEventListener('pointermove', function (e) {
      if (!axisDrag || !axisDrag.range) return;
      const box = $('chart').getBoundingClientRect();
      const span = axisDrag.range.max - axisDrag.range.min;
      const next = B.panRange(axisDrag.range.min, axisDrag.range.max, (e.clientY - axisDrag.y) / Math.max(1, box.height) * span);
      if (!next) return;
      state.priceHalf = (next.max - next.min) / 2;
      writeRange(next.min, next.max);
    });
    chartHost.addEventListener('pointerup', function () { axisDrag = null; });
    chartHost.addEventListener('pointercancel', function () { axisDrag = null; });
  }
  function draw() {
    ensureRange();
    const now = Date.now();
    renderHud(now);
    syncPriceLine();
    const canvas = $('ladder');
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const c = colors();
    const v = view();
    const touch = v.book ? B.bookTouch(v.book) : null;
    renderChrome(touch, now);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    if (!v.book || !touch) {
      ctx.fillStyle = c.sub;
      ctx.textAlign = 'center';
      ctx.fillText('正在同步盘口…', w / 2, h / 2);
      $('beam').hidden = true;
      paintDepth(now, [], null, null);
      return;
    }
    const axis = axisNow();
    let ladder = null;
    let group = state.viewGroup || 0.1;
    if (axis) {
      const pTop = axis.yToPrice(-12);
      const pBot = axis.yToPrice(h + 12);
      const span = Math.abs((pTop || 0) - (pBot || 0));
      const perPx = h > 0 ? span / h : 1;
      group = B.displayGroup(state.group, perPx, 16);
      if (Math.abs(group - (state.viewGroup || 0)) > 1e-9) {
        state.viewGroup = group;
        B.resetAbsorb(state.absorb);
      }
      if (pTop != null && pBot != null) ladder = B.buildRangeLadder(v.book, group, Math.max(pTop, pBot), Math.min(pTop, pBot));
    }
    if (!ladder) {
      ladder = B.buildLadder(v.book, group, B.rowsEachSide(h));
      if (!ladder) return;
    }
    const buckets = B.tapeByBucket(state.tape, group, now);
    const linkY = alignBeam();
    function rowY(tick) {
      const price = B.tickToPrice(tick);
      if (axis) {
        const y = axis.priceToY(price);
        if (y != null && Number.isFinite(y)) return y;
      }
      if (linkY == null) return h / 2;
      const gStep = ladder.groupTicks || 1;
      return linkY - ((tick - ladder.midTick) / gStep) * 18;
    }
    let maxQty = 0;
    const visible = [];
    const onScreen = [];
    for (let i = 0; i < ladder.rows.length; i++) {
      const y = rowY(ladder.rows[i].tick);
      if (y == null || y < -40 || y > h + 40) continue;
      visible.push({ row: ladder.rows[i], y: y });
      if (y >= 0 && y <= h) onScreen.push(ladder.rows[i]);
      maxQty = Math.max(maxQty, ladder.rows[i].bid, ladder.rows[i].ask);
    }
    paintDepth(now, onScreen, state.midPrice, v.book);
    const priceW = Math.min(84, Math.max(64, w * 0.18));
    const tagW = w < 460 ? 118 : 156;
    const tradeW = 52;
    const barX = priceW + 8;
    const barMax = Math.max(28, w - barX - tradeW - tagW - 12);

    const midPx = state.midPrice ? B.tickToPrice(Math.round(state.midPrice / B.TICK)) : null;
    for (let i = 0; i < visible.length; i++) {
      const row = visible[i].row;
      const y = visible[i].y;
      const next = visible[i + 1];
      const rowH = next ? Math.abs(next.y - y) : 18;
      const band = Math.max(8, Math.min(rowH * 0.86, 26));
      const dist = midPx ? Math.abs(B.tickToPrice(row.tick) - midPx) : 0;
      const fade = (row.bestBid || row.bestAsk) ? 1 : Math.max(0.45, 1 - dist / Math.max(40, (axis && axis.range ? (axis.range.max - axis.range.min) : 80)));
      ctx.globalAlpha = fade;
      if (row.bestAsk || row.bestBid) {
        ctx.fillStyle = row.bestAsk && row.bestBid ? c.grid : row.bestAsk ? c.bestAsk : c.bestBid;
        ctx.fillRect(0, y - band / 2, w, band);
      }
      const askFlash = flashAlpha('ask:' + row.tick, now);
      const bidFlash = flashAlpha('bid:' + row.tick, now);
      if (askFlash || bidFlash) {
        ctx.fillStyle = c.flash;
        ctx.globalAlpha = Math.max(askFlash, bidFlash) * 0.85;
        ctx.fillRect(barX, y - band / 2 + 1, barMax, band - 2);
        ctx.globalAlpha = fade;
      }
      drawSide(ctx, c, row, y, band, barX, barMax, maxQty);
      ctx.fillStyle = row.bestAsk && !(row.bestBid && row.bid > row.ask) ? c.ask : row.bid > 0 || row.bestBid ? c.bid : c.sub;
      if (row.bestAsk && row.bestBid) ctx.fillStyle = c.text;
      ctx.font = (row.bestBid || row.bestAsk) ? FONT_B : FONT;
      ctx.textAlign = 'right';
      ctx.fillText(B.fmtTick(row.tick), priceW, y);
      const askTrade = buckets.get('ask:' + row.tick);
      const bidTrade = buckets.get('bid:' + row.tick);
      const tradeQty = Math.max(askTrade ? askTrade.qty : 0, bidTrade ? bidTrade.qty : 0);
      const tradeBuy = askTrade && (!bidTrade || askTrade.qty >= bidTrade.qty);
      if (tradeQty > 0) {
        ctx.font = FONT;
        ctx.fillStyle = tradeBuy ? c.bid : c.ask;
        ctx.textAlign = 'right';
        ctx.fillText(B.fmtQty(tradeQty), barX + barMax + tradeW - 4, y);
      }
      const label = rowLabel(row, now);
      if (label) {
        ctx.font = '600 11px ui-sans-serif, -apple-system, "PingFang SC", sans-serif';
        ctx.fillStyle = c.amber;
        ctx.textAlign = 'left';
        ctx.fillText(label, w - tagW + 2, y);
      }
      ctx.globalAlpha = 1;
    }

    const beamY = state.midPrice && axis ? axis.priceToY(state.midPrice) : linkY;
    if (beamY != null && stackedQuery.matches) {
      ctx.save();
      ctx.strokeStyle = c.beam;
      ctx.lineWidth = 1.5;
      ctx.shadowColor = c.beam;
      ctx.shadowBlur = reduceMotion ? 0 : 10;
      ctx.beginPath();
      ctx.moveTo(0, beamY);
      ctx.lineTo(w, beamY);
      ctx.stroke();
      ctx.restore();
    }
    if (axis && state.candle && state.midPrice) {
      const chartBox = $('chart').getBoundingClientRect();
      const ladderBox = canvas.getBoundingClientRect();
      let chartLocal = null;
      try { chartLocal = state.candle.priceToCoordinate(state.midPrice); } catch (e) { chartLocal = null; }
      let yEdge = null;
      try { yEdge = { lo: state.candle.priceToCoordinate(axis.range.min), hi: state.candle.priceToCoordinate(axis.range.max) }; } catch (e2) { yEdge = null; }
      window.__scaleDebug = {
        min: axis.range.min,
        max: axis.range.max,
        group: group,
        stacked: !!axis.stacked,
        mid: state.midPrice,
        yEdge: yEdge,
        beamY: beamY,
        ladderMid: beamY == null ? null : ladderBox.top + beamY,
        chartMid: chartLocal == null ? null : chartBox.top + chartLocal,
        chartTop: chartBox.top,
        ladderTop: ladderBox.top
      };
    }
    state.eaten = state.eaten.filter(function (mark) { return mark.until > now; });
    for (let i = 0; i < state.eaten.length; i++) {
      const mark = state.eaten[i];
      const bucket = mark.side === 'ask' ? B.askBucket(mark.tick, ladder.groupTicks) : B.bidBucket(mark.tick, ladder.groupTicks);
      const y = rowY(bucket);
      if (y < 8 || y > h - 8) continue;
      drawPill(ctx, c, mark.text, w - tagW + 2, y - 10, '#1d1d1f', c.amber);
    }
  }
  function drawSide(ctx, c, row, y, rowH, barX, barMax, maxQty) {
    const both = row.ask > 0 && row.bid > 0;
    if (row.ask > 0) {
      const qty = smooth('a' + row.tick, row.ask);
      const width = maxQty > 0 ? Math.max(2, qty / maxQty * barMax) : 2;
      const top = both ? y - rowH / 2 + 2 : y - Math.min(8, rowH / 2 - 2);
      const height = both ? rowH / 2 - 3 : Math.min(14, rowH - 6);
      ctx.fillStyle = c.askBar;
      ctx.fillRect(barX, top, width, height);
      paintQty(ctx, B.fmtQty(row.ask), barX, width, both ? top + height / 2 : y);
    }
    if (row.bid > 0) {
      const qty = smooth('b' + row.tick, row.bid);
      const width = maxQty > 0 ? Math.max(2, qty / maxQty * barMax) : 2;
      const top = both ? y + 1 : y - Math.min(8, rowH / 2 - 2);
      const height = both ? rowH / 2 - 3 : Math.min(14, rowH - 6);
      ctx.fillStyle = c.bidBar;
      ctx.fillRect(barX, top, width, height);
      paintQty(ctx, B.fmtQty(row.bid), barX, width, both ? top + height / 2 : y);
    }
  }
  function paintQty(ctx, text, barX, width, y) {
    if (!text) return;
    ctx.font = FONT_B;
    if (width > 46) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.45)';
      ctx.shadowBlur = 2;
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'right';
      ctx.fillText(text, barX + width - 5, y);
      ctx.restore();
    } else {
      ctx.fillStyle = cssVar('--text');
      ctx.textAlign = 'left';
      ctx.fillText(text, barX + width + 4, y);
    }
  }
  function drawPill(ctx, c, text, x, y, color, border) {
    ctx.font = FONT_B;
    const tw = ctx.measureText(text).width;
    const w = tw + 14;
    const h = 18;
    ctx.fillStyle = c.bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    roundRect(ctx, x, y - h / 2, w, h, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.fillText(text, x + 7, y);
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function xOfTime(sec) {
    let x = null;
    try { x = state.chart.timeScale().timeToCoordinate(sec); } catch (e) { x = null; }
    if (x != null && Number.isFinite(x)) return x;
    const lib = window.DOM_DRAWINGS;
    if (!lib) return null;
    const logical = lib.timeToLogical(state.bars, sec);
    if (logical == null) return null;
    try { x = state.chart.timeScale().logicalToCoordinate(logical); } catch (e2) { x = null; }
    return x != null && Number.isFinite(x) ? x : null;
  }
  function hideTip() {
    const tip = $('heat-tip');
    if (tip) tip.hidden = true;
  }
  function syncHeatChrome() {
    const toggle = $('heat-toggle');
    const mode = $('heat-mode');
    const legend = $('heat-legend');
    const delta = state.heatMode === 'delta';
    if (toggle) toggle.setAttribute('aria-pressed', String(!!state.heatOn));
    if (mode) {
      mode.disabled = !state.heatOn;
      mode.textContent = delta ? '买卖' : '合计';
      mode.setAttribute('aria-pressed', String(delta));
    }
    if (legend) legend.hidden = !state.heatOn;
    const name = $('heat-legend-name');
    const end = $('heat-legend-end');
    const bar = $('heat-legend-bar');
    const note = $('heat-legend-note');
    if (name) name.textContent = delta ? '买卖' : '合计';
    if (end) end.textContent = delta ? '买' : '多';
    if (bar) bar.className = delta ? 'delta' : 'total';
    if (note && note.textContent !== (state.heatNote || '')) note.textContent = state.heatNote || '';
    if (!state.heatOn) hideTip();
  }
  function paintHeat() {
    const canvas = $('heat');
    if (!canvas || !state.chart || !state.candle) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = cssVar('--bg') || '#0c0e12';
    ctx.fillRect(0, 0, w, h);
    state.heatRects = [];
    if (!state.heatOn) return;
    let px = 8;
    try { px = state.chart.timeScale().options().barSpacing || 8; } catch (e) { px = 8; }
    const step = H.displayStepSec(state.interval, px);
    const g = B.groupTicks(state.viewGroup || 0.1);
    const groupPrice = g * B.TICK;
    let from = null;
    let to = null;
    try {
      const range = state.chart.timeScale().getVisibleRange();
      if (range && Number.isFinite(+range.from) && Number.isFinite(+range.to)) {
        from = +range.from;
        to = +range.to;
      }
    } catch (e2) {}
    if (from == null && state.bars.length) {
      const span = H.intervalSec(state.interval);
      from = state.bars[0].time - span;
      to = state.bars[state.bars.length - 1].time + span * 2;
    }
    if (from == null || to == null) return;
    const cells = H.project(state.heat, from - step, to + step, step, g);
    const cap = H.intensityCap(cells);
    const plotW = Math.max(0, w - 64);
    const buyColor = cssVar('--bid') || '#0f9d58';
    const sellColor = cssVar('--ask') || '#d7263d';
    const mixColor = cssVar('--amber') || '#b86e00';
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const ink = H.cellInk(cell, state.heatMode, cap);
      if (!(ink.alpha > 0)) continue;
      const x0 = xOfTime(cell.t);
      const x1 = xOfTime(cell.t + step);
      if (x0 == null && x1 == null) continue;
      let left = x0;
      let width = px * (step / H.intervalSec(state.interval)) * 0.86;
      if (x0 != null && x1 != null && Math.abs(x1 - x0) > 1) {
        left = Math.min(x0, x1);
        width = Math.max(2, Math.abs(x1 - x0) - 1);
      } else if (x0 != null) {
        left = x0 - width / 2;
      } else {
        left = x1 - width / 2;
      }
      if (left > plotW || left + width < 0) continue;
      const price = B.tickToPrice(cell.tick);
      let y = null;
      let y2 = null;
      try {
        y = state.candle.priceToCoordinate(price);
        y2 = state.candle.priceToCoordinate(price + groupPrice);
      } catch (e3) { y = null; }
      if (y == null || !Number.isFinite(y)) continue;
      const band = y2 != null && Number.isFinite(y2) ? Math.abs(y2 - y) : 8;
      const height = Math.max(3, band - 1);
      const top = y - height / 2;
      if (top > h || top + height < 0) continue;
      ctx.globalAlpha = ink.alpha;
      ctx.fillStyle = ink.side === 'buy' ? buyColor : ink.side === 'sell' ? sellColor : ink.side === 'mix' ? mixColor : 'rgb(255,149,0)';
      ctx.fillRect(left, top, width, height);
      state.heatRects.push({
        x: left, y: top, w: width, h: height,
        t: cell.t, tick: cell.tick, step: step,
        buy: ink.buy, sell: ink.sell
      });
    }
    ctx.globalAlpha = 1;
    window.__heatRects = state.heatRects;
  }
  function showTip(e) {
    const layer = $('draw-layer');
    if (layer && layer.classList.contains('on')) return;
    const host = $('chart-wrap');
    const tip = $('heat-tip');
    if (!host || !tip || !state.heatOn) return;
    const box = host.getBoundingClientRect();
    const hit = H.hitCell(state.heatRects, e.clientX - box.left, e.clientY - box.top);
    if (!hit) {
      tip.hidden = true;
      return;
    }
    tip.replaceChildren();
    tip.appendChild(el('div', '', H.formatBucket(hit.t, hit.step) + '  ' + B.fmtTick(hit.tick)));
    const buy = el('div', '', '主动买 ');
    buy.appendChild(el('b', 'buy', B.fmtQty(hit.buy) || '0'));
    const sell = el('div', '', '主动卖 ');
    sell.appendChild(el('b', 'sell', B.fmtQty(hit.sell) || '0'));
    tip.appendChild(buy);
    tip.appendChild(sell);
    tip.hidden = false;
    const tw = tip.offsetWidth || 140;
    const th = tip.offsetHeight || 54;
    let left = e.clientX - box.left + 12;
    let top = e.clientY - box.top + 12;
    if (left + tw > box.width - 8) left = e.clientX - box.left - tw - 12;
    if (top + th > box.height - 8) top = e.clientY - box.top - th - 12;
    tip.style.left = Math.max(4, left) + 'px';
    tip.style.top = Math.max(4, top) + 'px';
  }
  function bindHeat() {
    syncHeatChrome();
    $('heat-toggle').addEventListener('click', function () {
      state.heatOn = !state.heatOn;
      savePrefs();
      syncHeatChrome();
    });
    $('heat-mode').addEventListener('click', function () {
      if (!state.heatOn) return;
      state.heatMode = state.heatMode === 'delta' ? 'total' : 'delta';
      savePrefs();
      syncHeatChrome();
    });
    const host = $('chart-wrap');
    let tap = null;
    host.addEventListener('pointermove', function (e) {
      if (!state.heatOn) return;
      showTip(e);
    });
    host.addEventListener('pointerleave', hideTip);
    host.addEventListener('pointerdown', function (e) {
      tap = { x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    host.addEventListener('pointerup', function (e) {
      if (!tap || e.pointerId !== tap.id) return;
      const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8;
      tap = null;
      if (!state.heatOn || moved) return;
      showTip(e);
    });
  }
  async function backfillHeat() {
    if (state.heatJob) return;
    state.heatJob = true;
    const end = Date.now();
    const start = end - H.WINDOW_MS;
    let fromId = null;
    let pages = 0;
    try {
      while (pages < H.MAX_PAGES) {
        const url = fromId == null ? H.aggTradesUrl(start, end, null) : H.aggTradesUrl(null, null, fromId);
        const text = await getText(url);
        const parsed = H.parseAggTrades(text);
        if (parsed.error) throw new Error(parsed.error);
        const rows = parsed.trades;
        if (!rows.length) break;
        for (let i = 0; i < rows.length; i++) {
          const tr = rows[i];
          if (tr.time < start || tr.time > end) continue;
          const tick = B.toTick(tr.price);
          if (tick == null) continue;
          H.addPrint(state.heat, { id: tr.id, tick: tick, time: tr.time, qty: tr.qty, side: tr.side }, end);
        }
        pages += 1;
        const next = H.nextFromId(rows, end);
        if (next == null || rows.length < 1000) break;
        fromId = next;
        await sleep(H.PAGE_GAP_MS);
      }
      state.heatNote = '';
    } catch (e) {
      state.heatNote = e.status ? ('历史成交 HTTP ' + e.status + '，只累实时') : '历史成交没读到，只累实时';
    }
    state.heatJob = false;
    H.prune(state.heat, Date.now());
    syncHeatChrome();
  }

  let raf = 0;
  function frame() {
    raf = requestAnimationFrame(frame);
    try {
      draw();
      paintHeat();
      if (state.drawLayer) state.drawLayer.render();
    } catch (e) { window.__domError = String(e && e.stack || e); }
  }
  function fmtBtc(q) {
    if (!(q > 0)) return '0';
    return B.fmtQty(q);
  }
  function paintDepth(now, rows, midPrice, book) {
    const askEl = $('depth-ask');
    if (!askEl) return;
    if (now - state.depthAt < 200 && state.depthKey) return;
    const vis = B.restingSplit(rows, midPrice);
    const all = B.bookResting(book);
    const bal = B.restingBalance(vis.bidBtc, vis.askBtc);
    const key = [
      vis.askBtc.toFixed(3), vis.bidBtc.toFixed(3),
      Math.round(vis.askNotional), Math.round(vis.bidNotional),
      all.askBtc.toFixed(2), all.bidBtc.toFixed(2)
    ].join('|');
    state.depthAt = now;
    state.depthSnap = { vis: vis, all: all, bal: bal, mid: midPrice };
    if (key === state.depthKey) return;
    state.depthKey = key;
    askEl.textContent = fmtBtc(vis.askBtc) + ' BTC';
    $('depth-bid').textContent = fmtBtc(vis.bidBtc) + ' BTC';
    $('depth-ask-u').textContent = '≈ ' + B.fmtNotional(vis.askNotional) + ' U';
    $('depth-bid-u').textContent = '≈ ' + B.fmtNotional(vis.bidNotional) + ' U';
    const bidBar = $('depth-bid-bar');
    const askBar = $('depth-ask-bar');
    const bar = bidBar && bidBar.parentNode;
    const empty = !(vis.askBtc > 0) && !(vis.bidBtc > 0);
    if (bar) bar.classList.toggle('empty', empty);
    if (bidBar) bidBar.style.width = (bal.bidShare * 100) + '%';
    if (askBar) askBar.style.width = ((1 - bal.bidShare) * 100) + '%';
    const diff = $('depth-diff');
    const signed = !(Math.abs(bal.diff) > 5e-4) ? '0' : (bal.diff > 0 ? '+' : '-') + fmtBtc(Math.abs(bal.diff));
    diff.textContent = '差额 ' + signed;
    diff.className = bal.diff > 5e-4 ? 'up' : bal.diff < -5e-4 ? 'dn' : '';
    const ratio = $('depth-ratio');
    ratio.textContent = '买/卖 ' + (bal.ratio == null ? '—' : (bal.ratio >= 100 ? '>99' : bal.ratio.toFixed(2)));
    $('depth-all').textContent = '本地簿 卖 ' + fmtBtc(all.askBtc) + ' · 买 ' + fmtBtc(all.bidBtc);
  }
  const HUD_POS_KEY = 'dom-hud-pos-v1';
  const DEPTH_POS_KEY = 'dom-depth-pos-v1';
  function hudPad() {
    function n(name) {
      const v = parseFloat(cssVar(name));
      return Number.isFinite(v) ? v : 0;
    }
    return { l: 8 + n('--safe-l'), t: 8 + n('--safe-t'), r: 8 + n('--safe-r'), b: 8 + n('--safe-b') };
  }
  let settleHud = function () {};
  function bindPanel(panelId, handleId, resetId, storageKey) {
    const panel = $(panelId);
    const handle = $(handleId);
    const reset = $(resetId);
    let drag = null;
    let lastTap = 0;
    function clamp(left, top) {
      const rect = panel.getBoundingClientRect();
      return B.clampBox(left, top, rect.width, rect.height, window.innerWidth, window.innerHeight, hudPad());
    }
    function readPos() {
      try {
        const raw = JSON.parse(localStorage.getItem(storageKey) || 'null');
        if (!raw || !Number.isFinite(+raw.l) || !Number.isFinite(+raw.t)) return null;
        return { l: +raw.l, t: +raw.t };
      } catch (e) { return null; }
    }
    function writePos(pos) {
      try {
        if (!pos) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, JSON.stringify({ l: Math.round(pos.l), t: Math.round(pos.t) }));
      } catch (e) {}
    }
    function place(pos) {
      if (!pos) {
        panel.classList.remove('placed');
        panel.style.left = '';
        panel.style.top = '';
        return null;
      }
      const next = clamp(pos.l, pos.t);
      panel.classList.add('placed');
      panel.style.left = next.l + 'px';
      panel.style.top = next.t + 'px';
      return next;
    }
    function resetPanel() {
      writePos(null);
      place(null);
    }
    function settle() {
      if (!panel.classList.contains('placed')) return;
      const rect = panel.getBoundingClientRect();
      const next = clamp(rect.left, rect.top);
      panel.style.left = next.l + 'px';
      panel.style.top = next.t + 'px';
      writePos(next);
    }
    reset.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    reset.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      resetPanel();
    });
    handle.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('#' + resetId)) return;
      const rect = panel.getBoundingClientRect();
      drag = {
        id: e.pointerId,
        dx: e.clientX - rect.left,
        dy: e.clientY - rect.top,
        x: e.clientX,
        y: e.clientY,
        moved: false
      };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 6) drag.moved = true;
      if (!drag.moved) return;
      panel.classList.add('dragging');
      const next = clamp(e.clientX - drag.dx, e.clientY - drag.dy);
      panel.classList.add('placed');
      panel.style.left = next.l + 'px';
      panel.style.top = next.t + 'px';
      if (e.cancelable) e.preventDefault();
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      panel.classList.remove('dragging');
      try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
      if (moved) {
        const rect = panel.getBoundingClientRect();
        writePos(clamp(rect.left, rect.top));
        return;
      }
      const t = Date.now();
      if (t - lastTap < 320) {
        lastTap = 0;
        resetPanel();
      } else lastTap = t;
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      panel.classList.remove('dragging');
      if (!moved) return;
      const rect = panel.getBoundingClientRect();
      writePos(clamp(rect.left, rect.top));
    });
    window.addEventListener('resize', settle);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', settle);
    const saved = readPos();
    if (saved) place(saved);
    return { settle: settle };
  }
  function bindHudDrag() {
    const hud = bindPanel('hud', 'hud-handle', 'hud-reset', HUD_POS_KEY);
    bindPanel('depth', 'depth-handle', 'depth-reset', DEPTH_POS_KEY);
    settleHud = hud.settle;
  }
  function boot() {
    loadPrefs();
    paintControls();
    bindHudDrag();
    bindScale();
    const note = document.querySelector('.brand span');
    if (note) note.title = '快照 GET https://fapi.binance.com/fapi/v1/depth · 深度 wss://fstream.binance.com/public/ws/btcusdt@depth@100ms · 成交和 K 线在 /market';
    ensureChart();
    bindHeat();
    startDepth();
    startTrades();
    backfillHeat();
    startKlines();
    $('banner-retry').addEventListener('click', function () {
      state.snapAttempt = 0;
      scheduleSnapshot(true);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        state.hiddenAt = Date.now();
        cancelAnimationFrame(raf);
        return;
      }
      frame();
      if (state.hiddenAt && Date.now() - state.hiddenAt > 10000) startDepth();
    });
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    if (scheme.addEventListener) {
      scheme.addEventListener('change', function () {
        if (!state.chart) return;
        state.chart.applyOptions({
          layout: { background: { color: 'rgba(0,0,0,0)' }, textColor: cssVar('--sub') },
          grid: { vertLines: { color: cssVar('--grid') }, horzLines: { color: cssVar('--grid') } }
        });
        if (state.candle) {
          state.candle.applyOptions({ upColor: cssVar('--bid'), downColor: cssVar('--ask'), wickUpColor: cssVar('--bid'), wickDownColor: cssVar('--ask') });
        }
        if (state.bars.length) paintChart(state.bars);
      });
    }
    frame();
  }

  window.__domStatus = function () {
    const v = view();
    const touch = v.book ? B.bookTouch(v.book) : null;
    const sum = B.tapeSummary(state.tape, Date.now());
    return {
      mode: v.mode,
      synced: !!state.book.synced,
      reason: state.book.reason,
      banner: state.banner,
      bid: touch ? B.fmtTick(touch.bidTick) : '',
      ask: touch ? B.fmtTick(touch.askTick) : '',
      spread: touch ? touch.spreadTicks : null,
      buyN: sum.buyN,
      sellN: sum.sellN,
      bars: state.bars.length,
      group: state.group,
      interval: state.interval,
      error: window.__domError || ''
    };
  };
  window.__depthStatus = function () {
    const snap = state.depthSnap;
    if (!snap) return null;
    return {
      askBtc: snap.vis.askBtc,
      bidBtc: snap.vis.bidBtc,
      askU: snap.vis.askNotional,
      bidU: snap.vis.bidNotional,
      diff: snap.bal.diff,
      ratio: snap.bal.ratio,
      bookAsk: snap.all.askBtc,
      bookBid: snap.all.bidBtc,
      text: $('depth-ask') ? $('depth-ask').textContent : '',
      all: $('depth-all') ? $('depth-all').textContent : ''
    };
  };
  window.__heatStatus = function () {
    let buy = 0;
    let sell = 0;
    let n = 0;
    state.heat.slots.forEach(function (col) {
      col.forEach(function (cell) {
        n += 1;
        buy += cell.buy;
        sell += cell.sell;
      });
    });
    return {
      on: state.heatOn,
      mode: state.heatMode,
      cells: n,
      rects: state.heatRects.length,
      buy: buy,
      sell: sell,
      note: state.heatNote
    };
  };

  boot();
})();
