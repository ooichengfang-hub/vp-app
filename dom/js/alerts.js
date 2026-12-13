'use strict';
/**
 * 画线触及提醒的纯计算。不发请求，不播声音。
 * 水平线一直有效。射线（这条页面上的水平射线）从锚点时间起向右，价格不变。
 * 趋势线在两端时间之间有效；延伸打开后，按两端外推。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.DOM_ALERTS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const COOLDOWN_MS = 15000;
  const BUFFER = 0.0015;
  const BAND = 0.1;
  const PREF_KEY = 'dom-alert-prefs-v1';
  const NAMES = { hline: '水平线', hray: '射线', trend: '趋势线' };
  const DIRS = { up: '上穿', down: '下穿', touch: '触及' };

  function isAlertable(type) {
    return type === 'hline' || type === 'hray' || type === 'trend';
  }
  function copyAlert(raw) {
    const src = raw || {};
    const at = Number(src.alertTriggeredAt);
    return {
      alertEnabled: src.alertEnabled === true,
      alertMode: src.alertMode === 'repeat' ? 'repeat' : 'once',
      alertTriggered: src.alertTriggered === true,
      alertTriggeredAt: Number.isFinite(at) && at > 0 ? at : 0
    };
  }
  function priceAt(drawing, now) {
    if (!drawing || !drawing.a || !Number.isFinite(now)) return null;
    const price = Number(drawing.a.price);
    if (!(price > 0)) return null;
    if (drawing.type === 'hline') return price;
    if (drawing.type === 'hray') {
      if (!(now >= drawing.a.time)) return null;
      return price;
    }
    if (drawing.type !== 'trend' || !drawing.b) return null;
    const t1 = Number(drawing.a.time);
    const t2 = Number(drawing.b.time);
    const p2 = Number(drawing.b.price);
    if (!Number.isFinite(t1) || !Number.isFinite(t2) || !(p2 > 0)) return null;
    const dt = t2 - t1;
    if (!(Math.abs(dt) > 0)) return null;
    const lo = Math.min(t1, t2);
    const hi = Math.max(t1, t2);
    if (!drawing.extend && (now < lo || now > hi)) return null;
    return price + (p2 - price) * ((now - t1) / dt);
  }
  function crossDirection(prev, curr, level, band) {
    if (prev == null || !Number.isFinite(Number(prev)) || !Number.isFinite(curr) || !Number.isFinite(level)) return '';
    const width = band > 0 ? band : BAND;
    const product = (prev - level) * (curr - level);
    const near = Math.abs(curr - level) <= width;
    if (!(product <= 0 || near)) return '';
    if (prev < level && curr >= level) return 'up';
    if (prev > level && curr <= level) return 'down';
    return 'touch';
  }
  function evaluate(alert, prev, curr, nowMs, level, opts) {
    const opt = opts || {};
    const cooldown = opt.cooldownMs > 0 ? opt.cooldownMs : COOLDOWN_MS;
    const buffer = opt.buffer > 0 ? opt.buffer : BUFFER;
    const next = copyAlert(alert);
    if (!next.alertEnabled || level == null || !Number.isFinite(level) || !Number.isFinite(curr)) {
      return { fire: false, direction: '', alert: next };
    }
    if (next.alertMode === 'repeat' && next.alertTriggered) {
      const cooled = nowMs - next.alertTriggeredAt >= cooldown;
      const away = level > 0 && Math.abs(curr - level) / level >= buffer;
      if (cooled || away) {
        next.alertTriggered = false;
        next.alertTriggeredAt = 0;
      }
    }
    if (next.alertTriggered) return { fire: false, direction: '', alert: next };
    const direction = crossDirection(prev, curr, level, opt.band);
    if (!direction) return { fire: false, direction: '', alert: next };
    next.alertTriggered = true;
    next.alertTriggeredAt = Number.isFinite(nowMs) ? nowMs : Date.now();
    return { fire: true, direction: direction, alert: next };
  }
  function label(type, direction) {
    return (NAMES[type] || '画线') + ' ' + (DIRS[direction] || '触及');
  }
  function clock8(ms) {
    const d = new Date(Number(ms) + 8 * 3600 * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }

  return {
    COOLDOWN_MS: COOLDOWN_MS,
    BUFFER: BUFFER,
    BAND: BAND,
    PREF_KEY: PREF_KEY,
    NAMES: NAMES,
    DIRS: DIRS,
    isAlertable: isAlertable,
    copyAlert: copyAlert,
    priceAt: priceAt,
    crossDirection: crossDirection,
    evaluate: evaluate,
    label: label,
    clock8: clock8
  };
});
