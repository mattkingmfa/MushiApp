/* Mushi: a shared free-time calendar for two players.
   Plain JavaScript, no libraries. Talks only to the database functions named mushi_*.
   Nothing here names a real person or place: players pick code names inside the app. */
(function () {
  'use strict';

  var CFG = window.MUSHI_CONFIG || {};
  var app = document.getElementById('app');
  var dlg = document.getElementById('dlg');
  var toastEl = document.getElementById('toast');

  var BUGS = ['🐞', '🦋', '🐝', '🐛', '🪲', '🐌', '🦗', '🐜'];
  var COLORS = ['raspberry', 'tangerine', 'grape', 'sky', 'lime', 'sunflower'];
  var ICONS = ['🩰', '🥋', '📚', '🎒', '🎨', '🎹', '⚽', '🏊', '🎭', '🚗', '✈️', '🍽️', '🏠', '⭐'];
  var PARTY = ['🎉', '🎂', '🎭', '🏆', '🎄', '🏖️', '🛌', '⭐'];
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var WDL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MIN_CALL = 20;      // shortest shared gap worth showing, in minutes
  var MIN_HANG = 90;      // a gap this long is hangout-sized

  var S = { pass: null, me: null, data: null, tab: 'cal', view: 'month', week: null, month: null, day: null, busy: false, stay: false };

  // ---------- colours: each player's colour, and the true mix where the two circles overlap ----------
  var PRESET = { raspberry: '#E8437A', tangerine: '#FF8A3C', grape: '#7B5CFF', sky: '#2E9BFF', lime: '#8CCB2F', sunflower: '#F2B100' };
  function isHex(c) { return /^#[0-9a-fA-F]{6}$/.test(c || ''); }
  function hexOf(c) { return PRESET[c] || (isHex(c) ? c.toUpperCase() : PRESET.grape); }
  function rgbOf(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; }
  function toHex(rgb) { return '#' + rgb.map(function (v) { v = Math.max(0, Math.min(255, Math.round(v))); return (v < 16 ? '0' : '') + v.toString(16); }).join('').toUpperCase(); }
  // Paint mixes differently from light: yellow and blue make green, red and yellow make orange.
  // So the two colours are mixed on the painter's colour wheel (red, yellow, blue), where the
  // mix sits halfway between them. Opposite colours cancel toward gray, as real paint does.
  var WHEEL = [[0, 0], [30, 60], [60, 120], [120, 180], [240, 240], [280, 300], [360, 360]];   // [screen hue, paint hue]
  function turn(hue, from, to) {
    for (var i = 0; i < WHEEL.length - 1; i++) {
      var p = WHEEL[i], q = WHEEL[i + 1];
      if (hue <= q[from]) return p[to] + (hue - p[from]) / (q[from] - p[from]) * (q[to] - p[to]);
    }
    return 0;
  }
  function rgb2hsv(c) {
    var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, hue = 0;
    if (d) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(hue * 60 + 360) % 360, mx ? d / mx : 0, mx];
  }
  function hsv2rgb(hue, sat, v) {
    var c = v * sat, x = c * (1 - Math.abs((hue / 60) % 2 - 1)), m = v - c, k = Math.floor(hue / 60) % 6;
    var t = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][k];
    return [(t[0] + m) * 255, (t[1] + m) * 255, (t[2] + m) * 255];
  }
  function mixHex(a, b) {
    var A = rgb2hsv(rgbOf(a)), B = rgb2hsv(rgbOf(b)), RAD = Math.PI / 180;
    var ha = turn(A[0], 0, 1), hb = turn(B[0], 0, 1), d = Math.abs(ha - hb), plain = A[1] < 0.06 || B[1] < 0.06;
    if (d > 180) d = 360 - d;
    var wa = A[1] + 0.0001, wb = B[1] + 0.0001;                    // a grayer colour pulls the hue less
    var x = wa * Math.cos(ha * RAD) + wb * Math.cos(hb * RAD), y = wa * Math.sin(ha * RAD) + wb * Math.sin(hb * RAD);
    var hue = Math.abs(x) + Math.abs(y) < 1e-6 ? ha : (Math.atan2(y, x) / RAD + 360) % 360;
    var keep = plain || d <= 120 ? 1 : Math.max(0, 1 - Math.pow((d - 120) / 60, 1.5));   // opposites lose their colour
    return toHex(hsv2rgb(turn(hue, 1, 0), (A[1] + B[1]) / 2 * keep, (A[2] + B[2]) / 2 * (0.6 + 0.4 * keep)));
  }
  function onColor(hex) {
    var c = rgbOf(hex).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.3 ? '#1B1F4B' : '#FFFFFF';
  }
  // Naming a colour: compare it with every named colour in colornames.js and take the closest,
  // measured in OKLab, a colour space where distance matches how different two colours look.
  var NAMED = null;
  function labOf(hex) {
    var c = rgbOf(hex).map(function (v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    var l = Math.cbrt(0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]);
    var m = Math.cbrt(0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]);
    var q = Math.cbrt(0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * q, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * q, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * q];
  }
  function colorName(hex) {
    if (!NAMED) NAMED = String(window.MUSHI_COLORS || '').split(';').map(function (e) { var p = e.split('|'); return isHex('#' + p[1]) ? { n: p[0], l: labOf('#' + p[1]) } : null; }).filter(Boolean);
    var q = labOf(hex), best = 'A brand new color', bd = Infinity, i, d, a;
    for (i = 0; i < NAMED.length; i++) {
      a = NAMED[i].l; d = (q[0] - a[0]) * (q[0] - a[0]) + (q[1] - a[1]) * (q[1] - a[1]) + (q[2] - a[2]) * (q[2] - a[2]);
      if (d < bd) { bd = d; best = NAMED[i].n; }
    }
    return best;
  }
  // The two-circle mark, drawn from the two players' colours.
  function venn(c1, c2) {
    var NS = 'http://www.w3.org/2000/svg', a = hexOf(c1), b = hexOf(c2), svg = document.createElementNS(NS, 'svg');
    function el(tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; }
    svg.setAttribute('viewBox', '0 0 34 24'); svg.setAttribute('aria-hidden', 'true');
    el('circle', { cx: 11, cy: 12, r: 10, fill: a });
    el('circle', { cx: 23, cy: 12, r: 10, fill: b });
    el('path', { d: 'M17 4a10 10 0 0 1 0 16a10 10 0 0 1 0-16z', fill: mixHex(a, b), 'class': 'lens' });
    return svg;
  }
  function pairColors(over) {   // over: a colour being tried for the signed-in player, before saving
    var m = S.data && S.data.members || [], c1 = (m[0] && m[0].color) || 'raspberry', c2 = (m[1] && m[1].color) || 'grape';
    if (over && S.me === 1) c1 = over;
    if (over && S.me === 2) c2 = over;
    return [c1, c2];
  }
  function paintLogos(over) {
    var pc = pairColors(over);
    Array.prototype.forEach.call(document.querySelectorAll('.logo'), function (box) { box.textContent = ''; box.appendChild(venn(pc[0], pc[1])); });
  }

  // ---------- small helpers ----------
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem('mushi.' + k);
      if (v === null) localStorage.removeItem('mushi.' + k); else localStorage.setItem('mushi.' + k, v);
    } catch (e) { return null; }
  }
  function h(tag, attrs) {
    var el = document.createElement(tag), i, k;
    attrs = attrs || {};
    for (k in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, k) || attrs[k] == null || attrs[k] === false) continue;
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k === 'html') el.innerHTML = attrs[k];            // static, trusted strings only
      else if (k === 'css') { for (var p in attrs[k]) el.style.setProperty(p, attrs[k][p]); }
      else if (k === 'data-color' && isHex(attrs[k])) { el.style.setProperty('--c', attrs[k]); el.style.setProperty('--on-c', onColor(attrs[k])); }
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else if (k === 'checked' || k === 'disabled' || k === 'required') el[k] = !!attrs[k];
      else if (k === 'value') el.value = attrs[k];
      else el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    for (i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(d, n) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return x; }
  function today() { var n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  function nowMin() { var n = new Date(); return n.getHours() * 60 + n.getMinutes(); }
  function sunday(d) { return addDays(d, -d.getDay()); }
  function clock(m) { var hh = Math.floor(m / 60) % 24, mm = m % 60; return ((hh + 11) % 12 + 1) + ':' + pad(mm); }
  function ampm(m) { return (Math.floor(m / 60) % 24) < 12 ? 'AM' : 'PM'; }
  function span(a, b) { return ampm(a) === ampm(b) ? clock(a) + ' – ' + clock(b) + ' ' + ampm(b) : clock(a) + ' ' + ampm(a) + ' – ' + clock(b) + ' ' + ampm(b); }
  function dur(m) { var hh = Math.floor(m / 60), mm = m % 60; return (hh ? hh + 'h' : '') + (hh && mm ? ' ' : '') + (mm || !hh ? mm + 'm' : ''); }
  function hhmm(m) { return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
  function mins(s) { if (!s) return null; var p = s.split(':'); return +p[0] * 60 + +p[1]; }
  function shortDate(d) { return WD[d.getDay()] + ', ' + MO[d.getMonth()] + ' ' + d.getDate(); }
  function longDate(d) { return WDL[d.getDay()] + ', ' + MO[d.getMonth()] + ' ' + d.getDate(); }
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(function () { toastEl.classList.remove('on'); }, 2200);
  }
  function member(slot) { return (S.data.members || []).filter(function (m) { return m.slot === slot; })[0] || { slot: slot, name: 'Player ' + slot, emoji: '🐞', color: 'grape' }; }
  function other() { return member(S.me === 1 ? 2 : 1); }

  // ---------- talking to the database ----------
  function api(fn, args) {
    return fetch(CFG.url + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.key, Authorization: 'Bearer ' + CFG.key },
      body: JSON.stringify(args || {}),
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) {
        if (!r.ok) { var e = new Error('http'); e.status = r.status; e.body = j; throw e; }
        return j;
      });
    });
  }
  // Runs a change, then redraws from the fresh copy the database sends back.
  function change(fn, args, okMsg) {
    if (S.busy) return Promise.resolve(false);
    S.busy = true;
    args.p_pass = S.pass;
    var had = {};
    ((S.data && S.data.requests) || []).forEach(function (r) { had[r.id] = 1; });
    return api(fn, args).then(function (j) {
      S.busy = false;
      if (j && j.error) { fail(j.error); return false; }
      if (j && j.members) S.data = j;
      if (fn === 'mushi_request_send') (j.requests || []).forEach(function (r) { if (!had[r.id]) tellOther(r.id); });
      if (fn === 'mushi_request_act' && args.p_action !== 'seen') tellOther(args.p_id);
      render();
      if (okMsg) toast(okMsg);
      return true;
    }, function (e) { S.busy = false; toast(e && e.status === 404 ? 'This needs the database update first.' : 'No connection. Try again.'); return false; });
  }
  function fail(code) {
    if (code === 'bad_pass') { S.pass = null; S.shade = null; store('pass', null); store('shade', null); gate('enter', 'That passcode no longer works. Enter the new one.'); return; }
    if (code === 'locked') { toast('Too many wrong passcodes. Wait 15 minutes.'); return; }
    if (code === 'too_many') { toast('That list is full. Delete something first.'); return; }
    if (code === 'gone') { toast('That was already deleted.'); refresh(); return; }
    if (code === 'changed') { toast('That request just changed. Showing the latest.'); refresh(); return; }
    toast('That did not save. Check the times and try again.');
  }
  function refresh(quiet) {
    if (!S.pass || S.busy) return;
    api('mushi_load', { p_pass: S.pass }).then(function (j) {
      if (j && j.error) { if (!quiet || j.error === 'bad_pass') fail(j.error); return; }
      var before = JSON.stringify(S.data);
      S.data = j;
      if (!dlg.open && JSON.stringify(j) !== before) render();
    }, function () { if (!quiet) toast('No connection.'); });
  }

  // ---------- notifications ----------
  function push(body) {
    body.pass = S.pass;
    return fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', keepalive: true })
      .then(function (r) { return r.json(); }).then(function (j) { if (!j || j.error) throw new Error(j && j.error || 'failed'); return j; });
  }
  function tellOther(id) { push({ action: 'event', id: id }).catch(function () {}); }
  function canPush() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function pushOn() { return canPush() && Notification.permission === 'granted' && store('push') === '1'; }
  function bytes(b64) {
    var t = atob((b64 + '==='.slice((b64.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/')), out = new Uint8Array(t.length), i;
    for (i = 0; i < t.length; i++) out[i] = t.charCodeAt(i);
    return out;
  }
  function currentSub() { return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; }); }
  // Ties this device to whoever is signed in on it. Safe to repeat: it also repairs an expired link.
  function linkPush() {
    return navigator.serviceWorker.register('sw.js').then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        return sub || push({ action: 'key' }).then(function (j) { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(j.key) }); });
      });
    }).then(function (sub) { return push({ action: 'on', slot: S.me, sub: sub.toJSON() }).then(function () { store('push', '1'); return sub; }); });
  }
  function keepPush() { if (S.me && S.pass && pushOn()) linkPush().catch(function () {}); }
  function dropPush() {      // call before the passcode is cleared
    if (store('push') !== '1' || !canPush()) return;
    store('push', null);
    var pass = S.pass;
    currentSub().then(function (sub) {
      if (!sub) return;
      fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'off', pass: pass, endpoint: sub.endpoint }) }).catch(function () {});
      return sub.unsubscribe();
    }).catch(function () {});
  }
  function pushBox() {
    var box = h('div', { class: 'form' });
    function draw(msg) {
      box.textContent = '';
      var note = h('p', { class: 'note', role: 'status', text: msg || '' });
      if (!canPush()) { add(box, h('p', { class: 'note', text: 'To get notifications, open this from its Home Screen icon. On an iPhone they only work there.' })); return; }
      if (Notification.permission === 'denied') { add(box, h('p', { class: 'note', text: 'Notifications are blocked for this app. Turn them on in this device’s Settings, under Notifications, then come back.' })); return; }
      if (pushOn()) {
        add(box, [h('p', { class: 'note', text: 'On. This device hears about ' + other().name + '’s requests and answers. It stays quiet from 8 PM to 8 AM, and anything sent overnight arrives at 8 AM.' }),
          h('button', { class: 'btn wide', type: 'button', onclick: function () {
            note.textContent = 'Sending…';
            currentSub().then(function (sub) { return push({ action: 'test', endpoint: sub ? sub.endpoint : '' }); })
              .then(function (j) { note.textContent = j.sent ? 'Sent. It should show up in a few seconds.' : 'It did not go through. Turn notifications off and on again.'; },
                function () { note.textContent = 'It did not go through. Turn notifications off and on again.'; });
          }, text: 'Send me a test' }),
          h('button', { class: 'btn quiet wide', type: 'button', onclick: function () { dropPush(); draw('Notifications are off on this device.'); }, text: 'Turn off notifications' }), note]);
        return;
      }
      add(box, [h('p', { class: 'note', text: 'Hear about it when ' + other().name + ' asks for a call or meetup, or answers you.' }),
        h('button', { class: 'btn main wide', type: 'button', onclick: function (ev) {
          var b = ev.currentTarget; b.disabled = true; note.textContent = 'Turning on…';
          Promise.resolve(Notification.requestPermission()).then(function (p) {
            if (p !== 'granted') { draw('Notifications were not allowed.'); return; }
            return linkPush().then(function () { draw(); toast('Notifications are on'); });
          }).catch(function () { draw('That did not work. Check the connection and try again.'); });
        }, text: 'Turn on notifications' }), note]);
    }
    draw();
    return box;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (e) {
    var d = e.data || {};
    if (!S.data || !S.me) return;
    if (d.type === 'fresh') refresh(true);
    if (d.type === 'open') openFromNotice(d.day);
  });
  function openFromNotice(day) {
    api('mushi_load', { p_pass: S.pass }).then(function (j) { if (j && j.members) S.data = j; }, function () {}).then(function () {
      if (dlg.open) hideDlg();
      if (/^\d{4}-\d\d-\d\d$/.test(day || '')) showDay(parse(day)); else go('cal');
    });
  }

  // ---------- working out who is busy and when both are free ----------
  function windowFor(d) {
    var s = S.data.settings, we = d.getDay() === 0 || d.getDay() === 6;
    return we ? [s.we_start, s.we_end] : [s.wk_start, s.wk_end];
  }
  function skipped(id, day) {
    return (S.data.skips || []).some(function (k) { return k.block_id === id && k.day === day; });
  }
  // Every block of one player that lands on a date. includeSkipped keeps the crossed-out ones.
  function blocksOn(slot, d, includeSkipped) {
    var day = ymd(d), out = [];
    (S.data.blocks || []).forEach(function (b) {
      if (b.slot !== slot) return;
      var hit;
      if (b.kind === 'weekly') {
        hit = b.days.indexOf(d.getDay()) >= 0 && (!b.start_date || b.start_date <= day) && (!b.end_date || b.end_date >= day);
      } else {
        hit = b.start_date <= day && (b.end_date || b.start_date) >= day;
      }
      if (!hit) return;
      var sk = b.kind === 'weekly' && skipped(b.id, day);
      if (sk && !includeSkipped) return;
      out.push({ b: b, s: b.all_day ? 0 : b.start_min, e: b.all_day ? 1440 : b.end_min, skipped: sk });
    });
    return out.sort(function (x, y) { return x.s - y.s; });
  }
  function freeOn(d, fromMin) {
    var w = windowFor(d), lo = Math.max(w[0], fromMin || 0), hi = w[1], busy = [], out = [], cur = lo;
    if (hi - lo < MIN_CALL) return out;
    [1, 2].forEach(function (slot) { blocksOn(slot, d).forEach(function (x) { busy.push([x.s, x.e]); }); });
    (S.data.requests || []).forEach(function (r) { if (r.status === 'agreed' && r.day === ymd(d)) busy.push([r.start_min, r.end_min]); });
    busy.sort(function (a, b) { return a[0] - b[0]; });
    busy.forEach(function (iv) {
      if (iv[1] <= cur) return;
      if (iv[0] - cur >= MIN_CALL && iv[0] > cur) out.push([cur, Math.min(iv[0], hi)]);
      cur = Math.max(cur, iv[1]);
    });
    if (hi - cur >= MIN_CALL) out.push([cur, hi]);
    return out.filter(function (f) { return f[1] - f[0] >= MIN_CALL && f[0] < hi; });
  }
  function nextFree() {
    var t = today(), i, d, from, f;
    for (i = 0; i < 28; i++) {
      d = addDays(t, i);
      from = i === 0 ? Math.ceil(nowMin() / 5) * 5 : 0;
      f = freeOn(d, from);
      if (f.length) return { d: d, s: f[0][0], e: f[0][1] };
    }
    return null;
  }
  function sizeWord(m) { return m >= MIN_HANG ? 'room for a hangout' : 'good for a call'; }
  function repeatText(b) {
    if (b.kind === 'weekly') {
      var u = b.end_date ? parse(b.end_date) : null, st = b.start_date && b.start_date > ymd(today()) ? parse(b.start_date) : null;
      return 'Every ' + b.days.map(function (x) { return WD[x]; }).join(', ') + (st ? ', from ' + MO[st.getMonth()] + ' ' + st.getDate() : '') + (u ? ', until ' + MO[u.getMonth()] + ' ' + u.getDate() : '');
    }
    var a = parse(b.start_date), z = parse(b.end_date || b.start_date);
    return b.start_date === (b.end_date || b.start_date) ? shortDate(a) : MO[a.getMonth()] + ' ' + a.getDate() + ' – ' + MO[z.getMonth()] + ' ' + z.getDate();
  }
  function timeText(b) { return b.all_day ? 'All day' : span(b.start_min, b.end_min); }

  // ---------- asking a parent ----------
  function ask(d, s, e, kind) {
    var o = other(), verb = kind === 'call' ? 'call' : 'hang out with';
    var text = 'Can I ' + verb + ' ' + o.name + ' on ' + longDate(d) + ', ' + span(s, e) + '? We both picked that time.';
    if (navigator.share) {
      navigator.share({ text: text }).catch(function () {});
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied. Paste it in a text to a parent.'); }, function () { showText(text); });
    } else { showText(text); }
  }
  function showText(text) {
    openDlg('Send this to a parent', h('div', { class: 'form' }, h('p', { text: text }), h('button', { class: 'btn wide', type: 'button', onclick: closeDlg, text: 'Done' })));
  }

  // ---------- screens: getting in ----------
  function brand() { var pc = pairColors(); return h('div', { class: 'brand' }, h('span', { class: 'logo' }, venn(pc[0], pc[1]))); }
  function passField(id, label, auto) {
    return h('div', { class: 'field' }, h('label', { for: id, text: label }),
      h('input', { id: id, type: 'password', autocomplete: auto, required: true, maxlength: 200, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }));
  }
  function gate(mode, msg) {
    app.textContent = '';
    var err = h('p', { class: 'err', role: 'alert', text: msg || '' }), form;
    if (mode === 'enter') {
      form = h('form', { class: 'form', onsubmit: function (ev) {
        ev.preventDefault();
        var p = document.getElementById('p1').value;
        err.textContent = '';
        api('mushi_load', { p_pass: p }).then(function (j) {
          if (j && j.error) { err.textContent = j.error === 'locked' ? 'Too many wrong tries. Wait 15 minutes.' : 'That passcode is not right.'; return; }
          S.pass = p; store('pass', p); S.data = j; start();
        }, function () { err.textContent = 'No connection. Try again.'; });
      } }, passField('p1', 'Passcode', 'current-password'), err, h('button', { class: 'btn main wide', type: 'submit', text: 'Open' }));
      app.appendChild(h('div', { class: 'gate' }, brand(), form));
      return;
    }
    if (mode === 'setup') {
      var names = [1, 2].map(function (n) {
        return h('div', { class: 'field' }, h('label', { for: 'n' + n, text: 'Player ' + n + ' code name' }),
          h('input', { id: 'n' + n, type: 'text', maxlength: 20, required: true, autocomplete: 'off', placeholder: n === 1 ? 'Beetle' : 'Moth' }));
      });
      form = h('form', { class: 'form', onsubmit: function (ev) {
        ev.preventDefault();
        var p = document.getElementById('p1').value, p2 = document.getElementById('p2').value;
        if (p.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
        if (p !== p2) { err.textContent = 'The two passcodes do not match.'; return; }
        var m = [1, 2].map(function (n) { return { name: document.getElementById('n' + n).value, emoji: BUGS[n - 1], color: n === 1 ? 'raspberry' : 'grape' }; });
        api('mushi_setup', { p_pass: p, p_members: m }).then(function (j) {
          if (j && j.error) { err.textContent = j.error === 'already_set_up' ? 'Someone already set this up. Reload the page.' : 'That did not work. Check the passcode.'; return; }
          S.pass = p; store('pass', p);
          return api('mushi_load', { p_pass: p }).then(function (d) { S.data = d; start(); });
        }, function () { err.textContent = 'No connection. Try again.'; });
      } },
        h('h1', { text: 'Set up your calendar' }),
        h('p', { class: 'note', text: 'Pick a passcode both families will share, and a code name for each player. Use made-up names, not real ones.' }),
        passField('p1', 'New passcode (8 or more characters)', 'new-password'), passField('p2', 'Type it again', 'new-password'),
        names, err, h('button', { class: 'btn main wide', type: 'submit', text: 'Create calendar' }));
      app.appendChild(h('div', { class: 'gate' }, brand(), form));
      return;
    }
    app.appendChild(h('div', { class: 'gate' }, brand(), h('p', { class: 'err', text: msg || '' }),
      h('button', { class: 'btn wide', type: 'button', onclick: boot, text: 'Try again' })));
  }
  function who() {
    app.textContent = '';
    app.appendChild(h('div', { class: 'gate' }, brand(), h('h1', { text: 'Which one are you?' }),
      h('div', { class: 'who' }, [1, 2].map(function (n) {
        var m = member(n);
        return h('button', { type: 'button', 'data-color': m.color, onclick: function () { S.me = n; store('me', String(n)); S.tab = 'cal'; render(); keepPush(); } }, h('span', { text: m.emoji }), m.name);
      })),
      h('p', { class: 'note', text: 'This phone or tablet will remember your pick.' })));
  }
  function start() {
    var me = parseInt(store('me'), 10);
    S.me = me === 1 || me === 2 ? me : null;
    S.shade = savedShade(); S.shadeAt = 0; loadShade(0);
    S.tab = location.hash === '#tools' ? 'tools' : 'cal'; S.view = store('view') === 'week' ? 'week' : 'month'; S.week = sunday(today()); S.day = ymd(today()); S.month = new Date(today().getFullYear(), today().getMonth(), 1);
    var from = /^#day-(\d{4}-\d\d-\d\d)$/.exec(location.hash);
    if (from) { history.replaceState(null, '', location.pathname); if (S.me) { showDay(parse(from[1])); keepPush(); return; } }
    render(); keepPush();
  }
  function boot() {
    app.textContent = ''; app.appendChild(h('p', { class: 'boot', text: 'Loading…' }));
    if (!CFG.url || !CFG.key) { gate('error', 'This copy of the calendar is missing its settings.'); return; }
    var saved = store('pass');
    if (saved) {
      api('mushi_load', { p_pass: saved }).then(function (j) {
        if (j && j.error === 'not_set_up') { store('pass', null); gate('setup'); return; }
        if (j && j.error) { store('pass', null); gate('enter', j.error === 'locked' ? 'Too many wrong tries. Wait 15 minutes.' : ''); return; }
        S.pass = saved; S.data = j; start();
      }, function (e) { gate('error', e && e.status === 404 ? 'The database is not set up yet.' : 'No connection. Check the internet and try again.'); });
      return;
    }
    api('mushi_status', {}).then(function (j) { gate(j && j.ready ? 'enter' : 'setup'); },
      function (e) { gate('error', e && e.status === 404 ? 'The database is not set up yet.' : 'No connection. Check the internet and try again.'); });
  }

  // ---------- day shading: read from a private source, never edited here ----------
  // The last answer is kept on this device, so the shading stays if the source can't be reached.
  function goodShade(j) { return !!j && /^\d{4}-\d\d-\d\d$/.test(j.from) && /^[AB-]+$/.test(j.nights); }
  function savedShade() {
    try { var j = JSON.parse(store('shade') || 'null'); return goodShade(j) ? j : null; } catch (e) { return null; }
  }
  function loadShade(minAge) {
    var now = Date.now();
    if (!S.pass || now - (S.shadeAt || 0) < minAge) return;
    S.shadeAt = now;
    var pass = S.pass;
    fetch('/api/shade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pass: pass }), cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (S.pass !== pass || !goodShade(j)) return;
        j = { from: j.from, nights: j.nights };
        var next = JSON.stringify(j);
        if (JSON.stringify(S.shade) === next) return;
        S.shade = j; store('shade', next); S.shadeNew = true; showShade();
      }).catch(function () {});
  }
  // Redraw only when nothing is being typed or read in a pop-up.
  function showShade() { if (S.shadeNew && S.data && S.me && S.tab === 'cal' && !dlg.open) { S.shadeNew = false; render(); } }
  dlg.addEventListener('close', function () { setTimeout(showShade, 0); });

  // ---------- requests: suggest, agree, suggest another time ----------
  function reqs() { return S.data.requests || []; }
  function kindWord(r) { return r.kind === 'call' ? 'Call' : 'Meetup'; }
  function reqWhen(r) { return shortDate(parse(r.day)) + ', ' + span(r.start_min, r.end_min); }
  function act(r, action, extra, msg) { return change('mushi_request_act', { p_slot: S.me, p_id: r.id, p_action: action, p_req: extra || null }, msg); }
  function upcoming(r) { var k = ymd(today()); return r.day > k || (r.day === k && r.end_min > nowMin()); }
  function waitingOnMe() { return reqs().filter(function (r) { return r.status === 'pending' && r.proposed_by !== S.me && upcoming(r); }); }
  function badgeCount() { return waitingOnMe().length + reqs().filter(function (r) { return r.notify === S.me; }).length; }
  function insideFree(day, s, e) {
    return freeOn(parse(day)).some(function (f) { return f[0] <= s && f[1] >= e; });
  }
  function requestDlg(d, s, e, r) {
    var o = other(), err = h('p', { class: 'err', role: 'alert' }), warned = false;
    var kind = r ? r.kind : (e - s >= MIN_HANG ? 'meetup' : 'call');
    if (!r) e = Math.min(e, s + (kind === 'call' ? 30 : 180));
    openDlg(r ? 'Suggest another time' : 'Ask ' + o.name, h('form', { class: 'form', onchange: function () { warned = false; err.textContent = ''; }, onsubmit: function (ev) {
      ev.preventDefault();
      var f = ev.target, day = f.elements.day.value, a = mins(f.elements.s.value), b = mins(f.elements.e.value), k = f.elements.kind.value;
      if (!day || day < ymd(today())) { err.textContent = 'Pick today or a later day.'; return; }
      if (a == null || b == null || b <= a) { err.textContent = 'The end time needs to be after the start time.'; return; }
      if (!warned && !insideFree(day, a, b)) { warned = true; err.textContent = 'One of you looks busy then. Tap again to send it anyway.'; return; }
      var body = { kind: k, day: day, start_min: a, end_min: b };
      hideDlg();
      if (r) act(r, 'counter', body, 'Sent to ' + o.name); else change('mushi_request_send', { p_slot: S.me, p_req: body }, 'Sent to ' + o.name);
    } },
      h('div', { class: 'seg', role: 'group', 'aria-label': 'What kind' },
        h('label', {}, h('input', { type: 'radio', name: 'kind', value: 'call', checked: kind === 'call' }), h('span', { text: '📞 Call' })),
        h('label', {}, h('input', { type: 'radio', name: 'kind', value: 'meetup', checked: kind === 'meetup' }), h('span', { text: '⭐ Meetup' }))),
      h('div', { class: 'field' }, h('label', { for: 'rq_d', text: 'Day' }), h('input', { id: 'rq_d', name: 'day', type: 'date', required: true, min: ymd(today()), value: ymd(d) })),
      h('div', { class: 'two' }, timeField('s', 'From', s), timeField('e', 'Until', e)),
      h('p', { class: 'note', text: o.name + ' sees this in the app, and gets a notification if they turned those on. They can agree or suggest another time.' }),
      err,
      h('button', { class: 'btn main wide', type: 'submit', text: r ? 'Send new time' : 'Send to ' + o.name }),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }
  // The buttons that fit a request's state, from this player's side.
  function reqButtons(r) {
    var d = parse(r.day);
    if (r.status === 'pending' && r.proposed_by !== S.me) return [
      h('button', { class: 'btn main', type: 'button', onclick: function () { act(r, 'agree', null, '🎉 It’s a plan!'); }, text: 'Agree' }),
      h('button', { class: 'btn', type: 'button', onclick: function () { requestDlg(d, r.start_min, r.end_min, r); }, text: 'Another time' }),
      h('button', { class: 'btn quiet', type: 'button', onclick: function () { act(r, 'decline', null, 'Answer sent'); }, text: 'Can’t' })];
    if (r.status === 'pending') return [h('button', { class: 'btn quiet', type: 'button', onclick: function () { act(r, 'cancel', null, 'Cancelled'); }, text: 'Cancel request' })];
    if (r.status === 'agreed') return [
      h('button', { class: 'btn', type: 'button', onclick: function () { ask(d, r.start_min, r.end_min, r.kind); }, text: 'Ask a parent' }),
      h('button', { class: 'btn quiet', type: 'button', onclick: function () { act(r, 'cancel', null, 'Called off'); }, text: 'Call it off' })];
    return [];
  }
  function reqStatus(r) {
    var o = other();
    if (r.status === 'agreed') return 'You both agreed';
    if (r.status === 'pending') return r.proposed_by === S.me ? 'Waiting for ' + o.name : o.name + ' is asking';
    return r.status === 'declined' ? 'Not happening' : 'Called off';
  }
  function reqCard(r) {
    return h('li', {}, h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('b', { text: (r.kind === 'call' ? '📞 ' : '⭐ ') + kindWord(r) }), h('small', { class: 'note', text: reqStatus(r) })),
      h('div', { class: 'cardwhen', text: reqWhen(r) }),
      h('div', { class: 'row' }, reqButtons(r))));
  }

  // ---------- screens: main (one page, like a wall calendar; details open in a pop-up) ----------
  function render() {
    if (!S.data) return;
    if (!S.me) { who(); return; }
    var me = member(S.me), y = window.scrollY;
    app.textContent = '';
    add(app, [
      h('header', { class: 'top' }, brand(),
        h('button', { class: 'me', type: 'button', 'data-color': me.color, 'aria-label': 'You are ' + me.name + '. Open settings.', onclick: function () { go(S.tab === 'more' ? 'cal' : 'more'); } },
          h('span', { text: me.emoji }), h('span', { text: 'You: ' + me.name }), h('span', { text: '⚙️', 'aria-hidden': 'true' }))),
      S.tab === 'more' ? viewMore() : S.tab === 'tools' ? viewTools() : viewCal()
    ]);
    window.scrollTo(0, y);
    if (S.stay && S.tab === 'cal') dayDlg();
  }
  function go(tab) { S.tab = tab; S.stay = false; render(); window.scrollTo(0, 0); }
  function showDay(d) {
    S.day = ymd(d); S.week = sunday(d); S.month = new Date(d.getFullYear(), d.getMonth(), 1);
    S.tab = 'cal'; S.stay = true; render();
  }
  function daysAway(d) {
    var n = Math.round((d - today()) / 86400000);
    return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n + ' days';
  }
  function bar(icon, title, sub, right, onclick, tone) {
    var inner = [h('span', { class: 'ic', text: icon, 'aria-hidden': 'true' }), h('span', { class: 'tx' }, h('b', { text: title }), sub ? h('small', { text: sub }) : null)];
    return h('div', { class: 'bar' + (tone ? ' ' + tone : '') }, onclick ? h('button', { class: 'barmain', type: 'button', onclick: onclick }, inner) : h('div', { class: 'barmain' }, inner), right);
  }

  // The strip above the calendar: only what needs attention now, then the next good time.
  function nextStrip() {
    var o = other(), t = today(), tKey = ymd(t), out = [];
    waitingOnMe().forEach(function (r) {
      out.push(h('section', { class: 'next' },
        h('div', { class: 'row between' }, h('h2', { text: o.name + ' is asking for a ' + kindWord(r).toLowerCase() }),
          h('div', { class: 'pair', 'aria-hidden': 'true' }, h('i', { 'data-color': o.color, text: o.emoji }))),
        h('div', { class: 'day', text: longDate(parse(r.day)) }),
        h('div', { class: 'when' }, h('span', { class: 'hl', text: span(r.start_min, r.end_min) })),
        h('div', { class: 'row' }, reqButtons(r))));
    });
    reqs().forEach(function (r) {
      if (r.notify !== S.me) return;
      var word = r.status === 'agreed' ? ' agreed' : r.status === 'declined' ? ' can’t make it' : ' called it off';
      out.push(bar(r.status === 'agreed' ? '🎉' : '💬', o.name + word, kindWord(r) + ', ' + reqWhen(r),
        h('button', { class: 'btn', type: 'button', onclick: function () { act(r, 'seen'); }, text: 'OK' }), null, 'tone-ask'));
    });
    var meet = reqs().filter(function (r) { return r.status === 'agreed' && upcoming(r); })[0];
    if (meet) out.push(bar(meet.kind === 'call' ? '📞' : '⭐', 'Next ' + kindWord(meet).toLowerCase() + ' with ' + o.name, reqWhen(meet),
      h('span', { class: 'big', text: daysAway(parse(meet.day)) }), function () { showDay(parse(meet.day)); }, 'tone-meet'));
    var mineCount = S.data.blocks.filter(function (b) { return b.slot === S.me; }).length, nf = nextFree();
    if (!mineCount) {
      out.push(bar('✏️', 'Start by adding your busy times', 'Classes, practice, trips.',
        h('button', { class: 'btn main', type: 'button', onclick: function () { editBlock(null); }, text: 'Add' }), null, 'tone-free'));
    } else if (nf) {
      var rel = ymd(nf.d) === tKey ? 'Today' : ymd(nf.d) === ymd(addDays(t, 1)) ? 'Tomorrow' : shortDate(nf.d);
      out.push(bar('🟢', 'Next both free', rel + ', ' + span(nf.s, nf.e),
        h('button', { class: 'btn main', type: 'button', onclick: function () { requestDlg(nf.d, nf.s, nf.e); }, text: 'Ask' }), function () { showDay(nf.d); }, 'tone-free'));
    } else {
      out.push(bar('🌙', 'No shared free time in the next 4 weeks', 'Check the free hours in Settings.'));
    }
    return h('div', { class: 'bars' }, out);
  }

  // Shown as a tint only, with no label.
  function shadeOn(d) {
    if (!S.shade) return '';
    var a = parse(S.shade.from), i = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
    var w = i >= 0 ? S.shade.nights.charAt(i) : '';
    return w === 'A' || w === 'B' ? w : '';
  }
  function shadeClass(d) { var w = shadeOn(d); return w ? ' h' + w : ''; }
  function dayMark(key) {
    var r = reqs().filter(function (x) { return x.status === 'agreed' && x.day === key; })[0];
    if (r) return r.kind === 'call' ? '📞' : '⭐';
    var e = (S.data.events || []).filter(function (x) { return x.day === key; })[0];
    return e ? (e.emoji || '⭐') : '';
  }
  function fromNow(key) { return key === ymd(today()) ? Math.ceil(nowMin() / 5) * 5 : 0; }
  function pick(d) { S.day = ymd(d); S.week = sunday(d); S.stay = true; render(); }

  // Month: one square per day. Green = shared free time. Stickers = what you have on.
  // The two small bars at the bottom show who is busy that day.
  function monthGrid() {
    var me = member(S.me), o = other();
    var y = S.month.getFullYear(), m = S.month.getMonth(), first = S.month.getDay(), count = new Date(y, m + 1, 0).getDate();
    var tKey = ymd(today()), cells = [], i;
    WD.forEach(function (w) { cells.push(h('div', { class: 'dow', text: w, 'aria-hidden': 'true' })); });
    for (i = 0; i < first; i++) cells.push(h('div', {}));
    for (i = 1; i <= count; i++) (function (d) {
      var key = ymd(d), past = key < tKey, fr = past ? [] : freeOn(d, fromNow(key)), best = 0;
      var mine = blocksOn(S.me, d), theirs = blocksOn(o.slot, d), mark = dayMark(key);
      fr.forEach(function (f) { best = Math.max(best, f[1] - f[0]); });
      var lvl = best >= MIN_HANG ? ' f2' : best >= MIN_CALL ? ' f1' : '';
      var icons = mark ? mark : mine.slice(0, 2).map(function (x) { return x.b.emoji || '•'; }).join('');
      var label = longDate(d) + '. ' + (past ? 'Past. ' : best >= MIN_HANG ? 'Both free, room for a hangout. ' : best >= MIN_CALL ? 'Both free, time for a call. ' : 'No shared free time. ') +
        (mine.length ? 'You: ' + mine.map(function (x) { return x.b.label || 'busy'; }).join(', ') + '. ' : '') + (theirs.length ? o.name + ' is busy. ' : '');
      cells.push(h('button', { type: 'button', class: 'mcell' + shadeClass(d) + (key === tKey ? ' today' : '') + (past ? ' past' : ''), 'aria-label': label, onclick: function () { pick(d); } },
        h('span', { class: 'n', text: String(i) }),
        h('span', { class: 'ico', text: icons, 'aria-hidden': 'true' }),
        h('span', { class: 'foot' },
          h('i', { class: 'whodot' + (mine.length ? '' : ' none'), 'data-color': me.color }),
          h('i', { class: 'whodot' + (theirs.length ? '' : ' none'), 'data-color': o.color })),
        h('span', { class: 'fbar' + lvl })));
    })(new Date(y, m, i));
    return h('div', { class: 'month' }, cells);
  }

  function weekGrid() {
    var me = member(S.me), o = other(), tKey = ymd(today());
    var s = S.data.settings, g0 = Math.min(s.wk_start, s.we_start), g1 = Math.max(s.wk_end, s.we_end), total = g1 - g0;
    function pct(m) { return (Math.max(0, Math.min(total, m - g0)) / total * 100) + '%'; }
    function box(cls, a, b, color) {
      return h('div', { class: cls, 'data-color': color || null, css: { top: pct(a), height: 'calc(' + pct(b) + ' - ' + pct(a) + ')' } });
    }
    var cols = [], i;
    for (i = 0; i < 7; i++) (function (d) {
      var key = ymd(d), w = windowFor(d), lanes = h('div', { class: 'lanes' }), fr = freeOn(d);
      if (w[0] > g0) lanes.appendChild(box('off', g0, w[0]));
      if (w[1] < g1) lanes.appendChild(box('off', w[1], g1));
      fr.forEach(function (f) { lanes.appendChild(box('band', f[0], f[1])); });
      blocksOn(S.me, d).forEach(function (x) { if (x.e > w[0] && x.s < w[1]) lanes.appendChild(box('busy a', Math.max(x.s, w[0]), Math.min(x.e, w[1]), me.color)); });
      blocksOn(o.slot, d).forEach(function (x) { if (x.e > w[0] && x.s < w[1]) lanes.appendChild(box('busy b', Math.max(x.s, w[0]), Math.min(x.e, w[1]), o.color)); });
      reqs().forEach(function (r) { if (r.status === 'agreed' && r.day === key) lanes.appendChild(box('meet', r.start_min, r.end_min)); });
      var label = longDate(d) + ': ' + (fr.length ? 'both free ' + fr.map(function (f) { return span(f[0], f[1]); }).join(' and ') : 'no shared free time');
      cols.push(h('button', { type: 'button', class: 'col' + (key === tKey ? ' today' : '') + (key < tKey ? ' past' : ''), 'aria-label': label, onclick: function () { pick(d); } },
        h('div', { class: 'hd' + shadeClass(d) }, WD[d.getDay()], h('b', { text: String(d.getDate()) })), lanes));
    })(addDays(S.week, i));
    return h('div', { class: 'week' }, cols);
  }

  // Pop-up for one day. Top: the answer ("are we both free?") and the times to ask for.
  // Below: the day drawn side by side, you on the left, your friend on the right.
  function hourLabel(m) { var hh = Math.floor(m / 60) % 24; return ((hh + 11) % 12 + 1) + (hh < 12 ? ' AM' : ' PM'); }
  function dayTimeline(sel, free, plans) {
    var me = member(S.me), o = other(), w = windowFor(sel), H = 46;
    var t0 = Math.floor(w[0] / 60) * 60, t1 = Math.ceil(w[1] / 60) * 60, m;
    function px(mins) { return Math.round(mins / 60 * H) + 'px'; }
    function top(mm) { return px(Math.max(t0, Math.min(t1, mm)) - t0); }
    function tall(a, b) { return px(Math.min(t1, b) - Math.max(t0, a)); }
    var hours = h('div', { class: 'tl-hours', 'aria-hidden': 'true' }), under = h('div', { class: 'tl-under' });
    for (m = t0; m <= t1; m += 60) {
      hours.appendChild(h('span', { css: { top: top(m) }, text: hourLabel(m) }));
      under.appendChild(h('div', { class: 'tl-line', css: { top: top(m) } }));
    }
    if (w[0] > t0) under.appendChild(h('div', { class: 'tl-off', css: { top: top(t0), height: tall(t0, w[0]) } }));
    if (w[1] < t1) under.appendChild(h('div', { class: 'tl-off', css: { top: top(w[1]), height: tall(w[1], t1) } }));
    free.forEach(function (f) {
      var big = f[1] - f[0] >= 40;
      under.appendChild(h('button', { type: 'button', class: 'tl-free', css: { top: top(f[0]), height: tall(f[0], f[1]) },
        'aria-label': 'Both free ' + span(f[0], f[1]) + '. Ask ' + o.name + '.', onclick: function () { requestDlg(sel, f[0], f[1]); } },
        big ? h('span', { text: '✨ Both free, tap to ask' }) : null));
    });
    plans.forEach(function (r) {
      under.appendChild(h('div', { class: 'tl-plan' + (r.status === 'agreed' ? '' : ' wait'), css: { top: top(r.start_min), height: tall(r.start_min, r.end_min) } },
        h('span', { text: (r.status === 'agreed' ? (r.kind === 'call' ? '📞 ' : '⭐ ') : '⏳ ') + kindWord(r) })));
    });
    if (ymd(sel) === ymd(today()) && nowMin() > t0 && nowMin() < t1) under.appendChild(h('div', { class: 'tl-now', css: { top: top(nowMin()) }, 'aria-hidden': 'true' }));
    function lane(slot) {
      var mm = member(slot), mine = slot === S.me, el = h('div', { class: 'tl-lane' }), placed = [];
      var list = blocksOn(slot, sel, true).filter(function (x) { return x.e > t0 && x.s < t1; });
      list.forEach(function (x) {            // side-by-side columns when two things overlap
        var c = 0;
        while (placed.some(function (p) { return p.c === c && p.s < x.e && x.s < p.e; })) c++;
        x.c = c; placed.push(x);
      });
      var cols = placed.reduce(function (n, p) { return Math.max(n, p.c + 1); }, 1);
      list.forEach(function (x) {
        var roomy = Math.min(t1, x.e) - Math.max(t0, x.s) >= 55;
        var label = (mine ? 'You' : mm.name) + ': ' + (x.b.label || 'busy') + ', ' + timeText(x.b) + (x.skipped ? ', not happening this day' : '');
        el.appendChild(h(mine ? 'button' : 'div', { type: mine ? 'button' : null, class: 'tl-b' + (x.skipped ? ' skipped' : ''), 'data-color': mm.color, 'aria-label': label,
          css: { top: top(x.s), height: tall(x.s, x.e), left: (x.c / cols * 100) + '%', width: 'calc(' + (100 / cols) + '% - 2px)' },
          onclick: mine ? function () { blockMenu(x.b, S.day, x.skipped); } : null },
          h('b', { text: (x.b.emoji ? x.b.emoji + ' ' : '') + (x.b.label || 'Busy') }), roomy ? h('small', { text: timeText(x.b) }) : null));
      });
      return el;
    }
    return h('div', { class: 'tlbox' },
      h('div', { class: 'lanehead' }, h('span', {}),
        h('span', { class: 'lh', 'data-color': me.color, text: me.emoji + ' You' }),
        h('span', { class: 'lh', 'data-color': o.color, text: o.emoji + ' ' + o.name })),
      h('div', { class: 'tl', css: { height: px(t1 - t0) } }, hours, under, lane(S.me), lane(o.slot)));
  }

  function dayDlg() {
    var me = member(S.me), o = other(), tKey = ymd(today()), sel = parse(S.day), past = S.day < tKey, isToday = S.day === tKey;
    var free = past ? [] : freeOn(sel, fromNow(S.day)), best = 0, chips = [], verdict, nf;
    free.forEach(function (f) { best = Math.max(best, f[1] - f[0]); });
    var plans = reqs().filter(function (r) { return r.day === S.day && (r.status === 'pending' || r.status === 'agreed'); });
    function step(n) { var d = addDays(sel, n); S.day = ymd(d); S.week = sunday(d); S.month = new Date(d.getFullYear(), d.getMonth(), 1); S.stay = true; render(); }

    (S.data.events || []).forEach(function (e) { if (e.day === S.day) chips.push(h('span', { class: 'chip' }, (e.emoji || '⭐') + ' ' + e.title)); });

    if (past) verdict = h('div', { class: 'verdict' }, h('span', { class: 'em', text: '🌙' }), h('span', {}, h('b', { text: 'This day is over' })));
    else if (best >= MIN_CALL) verdict = h('div', { class: 'verdict yes' }, h('span', { class: 'em', text: best >= MIN_HANG ? '🎉' : '📞' }),
      h('span', {}, h('b', { text: best >= MIN_HANG ? 'You’re both free!' : 'Time for a quick call' }), h('small', { text: 'Pick a time to ask ' + o.name + '.' })));
    else {
      nf = nextFree();
      verdict = h('div', { class: 'verdict' }, h('span', { class: 'em', text: '😴' }),
        h('span', {}, h('b', { text: 'No time you’re both free' }),
          nf ? h('button', { class: 'link', type: 'button', onclick: function () { S.day = ymd(nf.d); S.week = sunday(nf.d); S.month = new Date(nf.d.getFullYear(), nf.d.getMonth(), 1); render(); }, text: 'Jump to ' + (ymd(nf.d) === tKey ? 'today' : shortDate(nf.d)) }) : null));
    }

    S.stay = true;
    openDlg(h('div', { class: 'dayhead' },
      h('button', { class: 'btn round', type: 'button', 'aria-label': 'Day before', onclick: function () { step(-1); }, text: '‹' }),
      h('h2', { class: 'daytitle' }, h('span', { class: 'dw', text: isToday ? 'Today' : WDL[sel.getDay()] }), h('span', { class: 'dd', text: (isToday ? WD[sel.getDay()] + ', ' : '') + MO[sel.getMonth()] + ' ' + sel.getDate() })),
      h('button', { class: 'btn round', type: 'button', 'aria-label': 'Day after', onclick: function () { step(1); }, text: '›' })),
      h('div', { class: 'panel' },
        verdict,
        chips.length ? h('div', { class: 'chiprow' }, chips) : null,
        plans.length ? h('ul', { class: 'list' }, plans.map(reqCard)) : null,
        free.length ? h('ul', { class: 'list' }, free.map(function (f) {
          return h('li', {}, h('div', { class: 'item free' }, h('span', { class: 'tx' }, h('b', { class: 'ftime', text: span(f[0], f[1]) }), h('small', { text: dur(f[1] - f[0]) + ', ' + sizeWord(f[1] - f[0]) })),
            h('button', { class: 'btn main', type: 'button', onclick: function () { requestDlg(sel, f[0], f[1]); }, text: 'Ask ' + o.name })));
        })) : null,
        h('h3', { text: 'The day, side by side' }),
        dayTimeline(sel, free, plans),
        h('p', { class: 'note center', text: 'Tap one of yours to change it.' }),
        past ? null : h('button', { class: 'btn wide', type: 'button', onclick: function () { editBlock(null, S.day); }, text: 'Add a busy time on this day' }),
        h('button', { class: 'btn main wide', type: 'button', onclick: closeDlg, text: 'Done' })));
  }

  function blockRow(b, m, mine) {
    var inner = [h('span', { class: 'dot', 'data-color': m.color, text: b.emoji || m.emoji }),
      h('span', { class: 'tx' }, h('b', { text: b.label || 'Busy' }), h('small', { text: repeatText(b) + ', ' + timeText(b) })),
      mine ? h('span', { class: 'chev', text: 'Change', 'aria-hidden': 'true' }) : null];
    return h('li', {}, mine ? h('button', { type: 'button', class: 'item', onclick: function () { editBlock(b); } }, inner) : h('div', { class: 'item' }, inner));
  }
  function timesOf(slot) {
    var tKey = ymd(today());
    return S.data.blocks.filter(function (b) { return b.slot === slot && (b.end_date || (b.kind === 'dated' ? b.start_date : '9999')) >= tKey; })
      .sort(function (a, b) {
        if (a.kind !== b.kind) return a.kind === 'weekly' ? -1 : 1;
        return a.kind === 'weekly' ? (a.days[0] - b.days[0]) || (a.start_min - b.start_min) : (a.start_date < b.start_date ? -1 : 1);
      });
  }

  function viewCal() {
    var me = member(S.me), o = other(), t = today(), tKey = ymd(t), month = S.view !== 'week', title, atHome;
    function setView(v) { S.view = v; store('view', v); render(); }
    function shift(n) {
      if (month) {
        S.month = new Date(S.month.getFullYear(), S.month.getMonth() + n, 1);
        var same = t.getFullYear() === S.month.getFullYear() && t.getMonth() === S.month.getMonth();
        S.day = ymd(same ? t : S.month); S.week = sunday(parse(S.day));
      } else {
        S.week = addDays(S.week, n * 7); S.day = ymd(S.week);
        S.month = new Date(S.week.getFullYear(), S.week.getMonth(), 1);
      }
      render();
    }
    function home() { S.day = tKey; S.week = sunday(t); S.month = new Date(t.getFullYear(), t.getMonth(), 1); render(); }
    if (month) {
      title = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][S.month.getMonth()] + ' ' + S.month.getFullYear();
      atHome = t.getFullYear() === S.month.getFullYear() && t.getMonth() === S.month.getMonth();
    } else {
      var a = S.week, z = addDays(S.week, 6);
      title = MO[a.getMonth()] + ' ' + a.getDate() + ' – ' + (a.getMonth() === z.getMonth() ? '' : MO[z.getMonth()] + ' ') + z.getDate();
      atHome = ymd(S.week) === ymd(sunday(t));
    }
    var waiting = reqs().filter(function (r) { return r.status === 'pending' && r.proposed_by === S.me && upcoming(r); });
    var agreed = reqs().filter(function (r) { return r.status === 'agreed' && upcoming(r); });
    var events = (S.data.events || []).filter(function (e) { return e.day >= tKey; });
    var mine = timesOf(S.me), theirs = timesOf(o.slot);
    function ask() { var nf = nextFree(); if (nf) requestDlg(nf.d, nf.s, nf.e); else requestDlg(t, 960, 990); }

    return h('main', { class: 'panel' },
      nextStrip(),
      h('div', { class: 'calhead' },
        h('h2', { text: title }),
        h('div', { class: 'viewpick', role: 'group', 'aria-label': 'Calendar view' },
          h('button', { type: 'button', 'aria-pressed': month ? 'true' : 'false', onclick: function () { setView('month'); }, text: 'Month' }),
          h('button', { type: 'button', 'aria-pressed': month ? 'false' : 'true', onclick: function () { setView('week'); }, text: 'Week' }))),
      h('div', { class: 'calnav' },
        h('button', { class: 'btn', type: 'button', onclick: function () { shift(-1); }, text: '← Earlier' }),
        h('button', { class: 'btn', type: 'button', disabled: atHome, onclick: home, text: month ? 'This month' : 'This week' }),
        h('button', { class: 'btn', type: 'button', onclick: function () { shift(1); }, text: 'Later →' })),
      month ? monthGrid() : weekGrid(),
      h('ul', { class: 'legend' },
        h('li', {}, h('i', { class: month ? 'lb' : 'f' }), month ? 'Both free: hangout' : 'Both free'),
        month ? h('li', {}, h('i', { class: 'lb half' }), 'Both free: call') : null,
        h('li', {}, h('i', { 'data-color': me.color }), 'You’re busy'),
        h('li', {}, h('i', { 'data-color': o.color }), o.name + ' is busy'),
        month ? h('li', {}, h('span', { class: 'lico', text: '⭐📞', 'aria-hidden': 'true' }), 'Planned meetup or call')
              : h('li', {}, h('i', { class: 'lm' }), 'Planned call or meetup')),
      h('p', { class: 'note center', text: 'Tap a day to see times and ask for a call or meetup.' }),
      h('div', { class: 'actions' },
        h('button', { class: 'btn main', type: 'button', onclick: function () { editBlock(null); }, text: 'Add a busy time' }),
        h('button', { class: 'btn main', type: 'button', onclick: ask, text: 'Ask for a meetup' })),

      h('h2', { text: 'Coming up' }),
      waiting.length + agreed.length ? h('ul', { class: 'list' }, agreed.concat(waiting).map(reqCard)) : null,
      events.length ? h('div', { class: 'bars' }, events.slice(0, 6).map(function (e) {
        return bar(e.emoji || '⭐', e.title, shortDate(parse(e.day)), h('span', { class: 'big', text: daysAway(parse(e.day)) }), function () { editEvent(e); });
      })) : null,
      !(waiting.length + agreed.length + events.length) ? h('p', { class: 'empty', text: 'No plans yet. Agreed meetups and countdowns show up here.' }) : null,
      h('button', { class: 'btn quiet wide', type: 'button', onclick: function () { editEvent(null); }, text: 'Add a countdown' }),

      h('h2', { text: 'Your busy times' }),
      mine.length ? h('ul', { class: 'list' }, mine.map(function (b) { return blockRow(b, me, true); })) : h('p', { class: 'empty', text: 'Nothing yet. Add your classes and practices.' }),
      h('h2', { text: o.name + '’s busy times' }),
      theirs.length ? h('ul', { class: 'list' }, theirs.map(function (b) { return blockRow(b, o, false); })) : h('p', { class: 'empty', text: o.name + ' has not added anything yet.' }));
  }

  function viewMore() {
    var me = member(S.me), o = other(), s = S.data.settings, err = h('p', { class: 'err', role: 'alert' });
    var picked = me.color, mixBox = h('div', { class: 'mixcard', 'aria-live': 'polite' });
    function showMix(animate) {
      var pc = pairColors(picked), mixed = mixHex(hexOf(pc[0]), hexOf(pc[1])), big = h('span', { class: 'logo big' + (animate ? ' pop' : '') }, venn(pc[0], pc[1]));
      mixBox.textContent = '';
      add(mixBox, [big, h('span', { class: 'tx' }, h('small', { text: member(1).name + ' + ' + member(2).name + ' make' }),
        h('b', {}, h('i', { class: 'mixdot', css: { background: mixed } }), colorName(mixed)))]);
      paintLogos(picked);
    }
    var custom = h('input', { type: 'color', id: 'cc', 'aria-label': 'Any color', value: hexOf(me.color), oninput: function (ev) {
      picked = ev.target.value.toUpperCase();
      Array.prototype.forEach.call(profile.querySelectorAll('input[name="color"]'), function (c) { c.checked = false; });
      customWrap.classList.add('on'); showMix(false);
    } });
    var customWrap = h('label', { class: 'anycolor' + (isHex(me.color) ? ' on' : '') }, custom, h('span', { text: 'Any color' }));
    var profile = h('form', { class: 'form', onchange: function (ev) {
      if (ev.target.name === 'color') { picked = ev.target.value; customWrap.classList.remove('on'); showMix(true); }
      else if (ev.target.id === 'cc') showMix(true);
    }, onsubmit: function (ev) {
      ev.preventDefault();
      var f = ev.target;
      change('mushi_save_member', { p_slot: S.me, p_name: f.elements.nick.value, p_emoji: f.elements.emoji.value, p_color: picked }, 'Saved');
    } },
      h('div', { class: 'field' }, h('label', { for: 'nm', text: 'Code name' }), h('input', { id: 'nm', name: 'nick', type: 'text', maxlength: 20, required: true, value: me.name, autocomplete: 'off' })),
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Your bug' }), chips('emoji', BUGS, me.emoji, 'emoji')),
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Your color' }), chips('color', COLORS, me.color, 'color'), customWrap),
      mixBox,
      h('button', { class: 'btn main', type: 'submit', text: 'Save changes' }));
    showMix(false);
    var hours = h('form', { class: 'form', onsubmit: function (ev) {
      ev.preventDefault();
      var f = ev.target, v = { wk_start: mins(f.a.value), wk_end: mins(f.b.value), we_start: mins(f.c.value), we_end: mins(f.d.value) };
      if (v.wk_end - v.wk_start < 60 || v.we_end - v.we_start < 60) { err.textContent = 'Each day needs at least one hour.'; return; }
      err.textContent = '';
      change('mushi_save_settings', { p_settings: v }, 'Saved');
    } },
      h('p', { class: 'note', text: 'Shared free time is only looked for inside these hours. This changes it for both of you.' }),
      h('div', { class: 'two' }, timeField('a', 'Weekdays from', s.wk_start), timeField('b', 'until', s.wk_end)),
      h('div', { class: 'two' }, timeField('c', 'Weekends from', s.we_start), timeField('d', 'until', s.we_end)),
      err, h('button', { class: 'btn main', type: 'submit', text: 'Save hours' }));
    return h('main', { class: 'panel' },
      h('button', { class: 'btn wide', type: 'button', onclick: function () { go('cal'); }, text: '← Back to the calendar' }),
      h('h2', { text: 'Settings' }),
      h('div', { class: 'bars' }, bar(me.emoji, 'You are ' + me.name, 'Not you? Switch to ' + o.name + '.',
        h('button', { class: 'btn', type: 'button', onclick: function () { S.me = null; store('me', null); render(); }, text: 'Switch' }))),
      h('h3', { text: 'Your name and look' }), profile,
      h('h3', { text: 'Free hours' }), hours,
      h('h3', { text: 'Notifications' }), pushBox(),
      h('h3', { text: 'This device' }),
      h('button', { class: 'btn wide', type: 'button', onclick: function () { dropPush(); S.pass = null; S.data = null; S.me = null; S.shade = null; store('pass', null); store('shade', null); gate('enter'); }, text: 'Lock this device' }),
      h('button', { class: 'btn wide', type: 'button', onclick: changePass, text: 'Change the passcode' }),
      h('p', { class: 'note', text: 'To put this on your Home Screen: open the browser’s share or menu button and choose Add to Home Screen.' }));
  }

  // Set-up tools for a grown-up. Not linked from anywhere: open the page with #tools on the end.
  function viewTools() {
    function has(slot) { return S.data.blocks.some(function (b) { return b.slot === slot; }) || !!member(slot).home; }
    return h('main', { class: 'panel' },
      h('button', { class: 'btn wide', type: 'button', onclick: function () { go('cal'); }, text: '← Back to the calendar' }),
      h('h2', { text: 'Set-up tools' }),
      h('button', { class: 'btn wide', type: 'button', onclick: importDlg, text: 'Paste a schedule code' }),
      [1, 2].map(function (n) {
        var from = member(n), to = member(3 - n);
        return has(n) ? h('button', { class: 'btn wide', type: 'button', onclick: function () { moveDlg(n); }, text: 'Move ' + from.name + '’s busy times to ' + to.name }) : null;
      }));
  }

  // ---------- moving a schedule that landed on the wrong player ----------
  function moveDlg(fromSlot) {
    var me = member(fromSlot), o = member(3 - fromSlot), err = h('p', { class: 'err', role: 'alert' });
    var list = S.data.blocks.filter(function (b) { return b.slot === fromSlot; });
    var btn = h('button', { class: 'btn main wide', type: 'button', text: 'Move them to ' + o.name, onclick: function () {
      var i = 0;
      function call(fn, args) {
        args.p_pass = S.pass;
        return api(fn, args).then(function (j) { if (!j || j.error) throw new Error(j && j.error); S.data = j; return j; });
      }
      function next() {
        if (i >= list.length) return Promise.resolve();
        var b = list[i++];
        return call('mushi_save_block', { p_block: { id: b.id, slot: o.slot, kind: b.kind, days: b.days, start_date: b.start_date, end_date: b.end_date,
          all_day: b.all_day, start_min: b.start_min, end_min: b.end_min, label: b.label, emoji: b.emoji } }).then(next);
      }
      btn.disabled = true; err.textContent = 'Moving…'; S.busy = true;
      next().then(function () {
        if (!me.home) return null;
        return call('mushi_save_home', { p_slot: o.slot, p_home: me.home }).then(function () { return call('mushi_save_home', { p_slot: fromSlot, p_home: null }); });
      }).then(function () { S.busy = false; closeDlg(); render(); toast('Moved to ' + o.name); },
        function () { S.busy = false; btn.disabled = false; err.textContent = 'It stopped part way. Close this and check, then try again.'; });
    } });
    openDlg('Move busy times', h('div', { class: 'form' },
      h('p', { text: 'This moves ' + list.length + ' busy time' + (list.length === 1 ? '' : 's') + (me.home ? ' and the day shading' : '') + ' from ' + me.name + ' to ' + o.name + '. Use it when a schedule was added to the wrong player.' }),
      me.home && o.home ? h('p', { class: 'note', text: o.name + ' already has day shading. It will be replaced.' }) : null,
      err, btn, h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }

  // ---------- bringing in a schedule ----------
  function importDlg() {
    var err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'btn main wide', type: 'submit', text: 'Add to my times' });
    openDlg('Paste a schedule code', h('form', { class: 'form', onsubmit: function (ev) {
      ev.preventDefault();
      var data;
      try { data = JSON.parse(ev.target.elements.code.value); } catch (e) { data = null; }
      if (!data || data.mushi !== 1 || !Array.isArray(data.blocks)) { err.textContent = 'That is not a schedule code. Copy the whole thing and try again.'; return; }
      btn.disabled = true; err.textContent = 'Adding…';
      runImport(data, +ev.target.elements.whofor.value).then(function (msg) { closeDlg(); render(); toast(msg); },
        function (e) { btn.disabled = false; err.textContent = e && e.status === 404 ? 'The database needs its update first.' : 'It stopped part way. Check My times, then try again.'; });
    } },
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Whose schedule is this?' }),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Whose schedule' }, [1, 2].map(function (n) {
          var m = member(n);
          return h('label', {}, h('input', { type: 'radio', name: 'whofor', value: String(n), checked: n === S.me }), h('span', { text: m.emoji + ' ' + m.name + (n === S.me ? ' (you)' : '') }));
        }))),
      h('div', { class: 'field' }, h('label', { for: 'imp', text: 'Schedule code' }),
        h('textarea', { id: 'imp', name: 'code', rows: 6, required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })),
      err, btn, h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }
  function runImport(data, slot) {
    if (slot !== 1 && slot !== 2) slot = S.me;
    var list = data.blocks.slice(0, 60), added = 0, i = 0;
    function call(fn, args) {
      args.p_pass = S.pass;
      return api(fn, args).then(function (j) { if (!j || j.error) { var e = new Error(j && j.error); throw e; } S.data = j; return j; });
    }
    function same(b, x) {
      return b.slot === slot && b.kind === x.kind && (b.label || '') === (x.label || '') && b.start_min === x.start_min && b.end_min === x.end_min &&
        JSON.stringify(b.days || []) === JSON.stringify(x.days || []) && (b.start_date || null) === (x.start_date || null);
    }
    function next() {
      if (i >= list.length) return Promise.resolve();
      var x = list[i++], all = !!x.all_day, kind = x.kind === 'dated' ? 'dated' : 'weekly';
      var blk = { id: null, slot: slot, kind: kind, days: kind === 'weekly' ? (x.days || []) : [], all_day: all,
        start_min: all ? 0 : mins(x.start), end_min: all ? 1440 : mins(x.end),
        start_date: x.from || null, end_date: x.until || (kind === 'dated' ? x.from : null), label: String(x.label || '').slice(0, 30), emoji: String(x.emoji || '').slice(0, 8) };
      if (S.data.blocks.some(function (b) { return same(b, blk); })) return next();
      var before = {};
      S.data.blocks.forEach(function (b) { before[b.id] = 1; });
      return call('mushi_save_block', { p_block: blk }).then(function (j) {
        added++;
        var nb = j.blocks.filter(function (b) { return !before[b.id]; })[0], days = (x.skip || []).slice(0, 40), k = 0;
        function skip() { return !nb || k >= days.length ? Promise.resolve() : call('mushi_set_skip', { p_block: nb.id, p_day: days[k++], p_on: true }).then(skip); }
        return skip();
      }).then(next);
    }
    S.busy = true;
    return next().then(function () {
      return data.home ? call('mushi_save_home', { p_slot: slot, p_home: data.home }) : null;
    }).then(function () { S.busy = false; return 'Added ' + added + ' busy time' + (added === 1 ? '' : 's') + (data.home ? ' and the day shading' : '') + ' for ' + member(slot).name; },
      function (e) { S.busy = false; throw e; });
  }

  // ---------- form pieces ----------
  function chips(name, values, current, kind, type) {
    return h('div', { class: 'chips ' + (kind || ''), role: 'group' }, values.map(function (v) {
      var val = typeof v === 'object' ? v[0] : v, lab = typeof v === 'object' ? v[1] : v;
      var on = Array.isArray(current) ? current.indexOf(val) >= 0 : current === val;
      return h('label', {}, h('input', { type: type || 'radio', name: name, value: String(val), checked: on, 'aria-label': kind === 'color' ? lab : null }),
        h('span', { 'data-color': kind === 'color' ? val : null, text: kind === 'color' ? '' : lab }));
    }));
  }
  function timeField(name, label, value) {
    return h('div', { class: 'field' }, h('label', { for: 't_' + name, text: label }), h('input', { id: 't_' + name, name: name, type: 'time', step: 300, required: true, value: hhmm(value) }));
  }
  function openDlg(title, body) {
    dlg.textContent = '';
    add(dlg, [typeof title === 'string' ? h('h2', { text: title }) : title, body]);
    if (!dlg.open) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); }
  }
  function hideDlg() { if (dlg.open && dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
  function closeDlg() { S.stay = false; hideDlg(); }
  dlg.addEventListener('cancel', function () { S.stay = false; });
  dlg.addEventListener('click', function (e) {
    if (e.target !== dlg) return;
    var r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDlg();
  });

  function editBlock(b, day) {
    var isNew = !b, err = h('p', { class: 'err', role: 'alert' });
    b = b || { kind: day ? 'dated' : 'weekly', days: [], start_date: day || null, end_date: day || null, all_day: false, start_min: 960, end_min: 1020, label: '', emoji: '' };
    var weekly = h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Which days' }), chips('days', WD.map(function (w, i) { return [i, w]; }), b.days, '', 'checkbox'));
    var dated = h('div', { class: 'two' },
      h('div', { class: 'field' }, h('label', { for: 'sd', text: 'First day' }), h('input', { id: 'sd', name: 'sd', type: 'date', value: b.start_date || ymd(today()) })),
      h('div', { class: 'field' }, h('label', { for: 'ed', text: 'Last day' }), h('input', { id: 'ed', name: 'ed', type: 'date', value: b.end_date || b.start_date || ymd(today()) })));
    var times = h('div', { class: 'two' }, timeField('s', 'Starts', b.start_min), timeField('e', 'Ends', b.end_min));
    function sync(f) {
      var k = f.kind.value;
      weekly.hidden = k !== 'weekly'; dated.hidden = k !== 'dated'; times.hidden = f.all.checked;
    }
    var form = h('form', { class: 'form', onchange: function (ev) {
      var f = ev.currentTarget;
      if (ev.target.name === 'sd' && f.ed.value < f.sd.value) f.ed.value = f.sd.value;
      sync(f);
    }, onsubmit: function (ev) {
      ev.preventDefault();
      var f = ev.target, kind = f.kind.value, all = f.all.checked;
      var days = Array.prototype.filter.call(f.querySelectorAll('input[name="days"]'), function (c) { return c.checked; }).map(function (c) { return +c.value; });
      var s = mins(f.s.value), e = mins(f.e.value);
      if (kind === 'weekly' && !days.length) { err.textContent = 'Pick at least one day.'; return; }
      if (kind === 'dated' && (!f.sd.value || (f.ed.value && f.ed.value < f.sd.value))) { err.textContent = 'The last day comes before the first day.'; return; }
      if (!all && (s == null || e == null || e <= s)) { err.textContent = 'The end time needs to be after the start time.'; return; }
      var em = f.querySelector('input[name="icon"]:checked');
      var out = { id: b.id || null, slot: S.me, kind: kind, days: days, all_day: all, start_min: all ? 0 : s, end_min: all ? 1440 : e,
        start_date: kind === 'dated' ? f.sd.value : (b.kind === 'weekly' ? b.start_date || null : null), end_date: kind === 'dated' ? (f.ed.value || f.sd.value) : (b.kind === 'weekly' ? b.end_date || null : null),
        label: f.elements.label.value, emoji: em ? em.value : '' };
      hideDlg();
      change('mushi_save_block', { p_block: out }, 'Saved');
    } },
      h('div', { class: 'field' }, h('label', { for: 'lb', text: 'What is it? (use a nickname, not a place)' }), h('input', { id: 'lb', name: 'label', type: 'text', maxlength: 30, value: b.label || '', placeholder: 'Dance', autocomplete: 'off' })),
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Sticker' }), chips('icon', ICONS, b.emoji, 'emoji')),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'How often' },
        h('label', {}, h('input', { type: 'radio', name: 'kind', value: 'weekly', checked: b.kind === 'weekly' }), h('span', { text: 'Every week' })),
        h('label', {}, h('input', { type: 'radio', name: 'kind', value: 'dated', checked: b.kind === 'dated' }), h('span', { text: 'One day or a trip' }))),
      weekly, dated,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'all', checked: !!b.all_day }), 'All day'),
      times, err,
      h('button', { class: 'btn main wide', type: 'submit', text: isNew ? 'Add busy time' : 'Save changes' }),
      isNew ? null : h('button', { class: 'btn danger wide', type: 'button', onclick: function () { hideDlg(); change('mushi_delete_block', { p_id: b.id }, 'Deleted'); }, text: 'Delete this' }),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' }));
    openDlg(isNew ? 'Add a busy time' : 'Change busy time', form);
    sync(form);
  }

  function blockMenu(b, day, isSkipped) {
    var d = parse(day);
    openDlg((b.label || 'Busy') + ', ' + shortDate(d), h('div', { class: 'form' },
      b.kind === 'weekly' ? h('button', { class: 'btn wide', type: 'button', onclick: function () {
        hideDlg(); change('mushi_set_skip', { p_block: b.id, p_day: day, p_on: !isSkipped }, isSkipped ? 'Put back' : 'Marked as not happening');
      }, text: isSkipped ? 'It is happening after all' : 'Not happening on ' + shortDate(d) }) : null,
      h('button', { class: 'btn wide', type: 'button', onclick: function () { editBlock(b); }, text: b.kind === 'weekly' ? 'Change it for every week' : 'Change it' }),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }

  function editEvent(e) {
    var isNew = !e, err = h('p', { class: 'err', role: 'alert' });
    e = e || { title: '', emoji: '🎉', day: ymd(addDays(today(), 7)) };
    openDlg(isNew ? 'Add a countdown' : 'Change countdown', h('form', { class: 'form', onsubmit: function (ev) {
      ev.preventDefault();
      var f = ev.target, em = f.querySelector('input[name="icon"]:checked');
      if (!f.elements.ttl.value.trim() || !f.elements.day.value) { err.textContent = 'Give it a name and a date.'; return; }
      hideDlg();
      change('mushi_save_event', { p_event: { id: e.id || null, title: f.elements.ttl.value, emoji: em ? em.value : '', day: f.elements.day.value } }, 'Saved');
    } },
      h('div', { class: 'field' }, h('label', { for: 'et', text: 'What are you counting down to?' }), h('input', { id: 'et', name: 'ttl', type: 'text', maxlength: 40, required: true, value: e.title, placeholder: 'Sleepover', autocomplete: 'off' })),
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Sticker' }), chips('icon', PARTY, e.emoji, 'emoji')),
      h('div', { class: 'field' }, h('label', { for: 'edy', text: 'Date' }), h('input', { id: 'edy', name: 'day', type: 'date', required: true, value: e.day })),
      err,
      h('button', { class: 'btn main wide', type: 'submit', text: isNew ? 'Add countdown' : 'Save changes' }),
      isNew ? null : h('button', { class: 'btn danger wide', type: 'button', onclick: function () { hideDlg(); change('mushi_delete_event', { p_id: e.id }, 'Deleted'); }, text: 'Delete this' }),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }

  function changePass() {
    var err = h('p', { class: 'err', role: 'alert' });
    openDlg('Change the passcode', h('form', { class: 'form', onsubmit: function (ev) {
      ev.preventDefault();
      var a = document.getElementById('np1').value, b = document.getElementById('np2').value;
      if (a.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
      if (a !== b) { err.textContent = 'The two passcodes do not match.'; return; }
      api('mushi_change_pass', { p_pass: S.pass, p_new: a }).then(function (j) {
        if (j && j.error) { err.textContent = 'That did not work.'; return; }
        S.pass = a; store('pass', a); closeDlg(); toast('Passcode changed');
        Promise.resolve(canPush() ? currentSub() : null).catch(function () { return null; }).then(function (sub) { return push({ action: 'only', endpoint: sub ? sub.endpoint : '' }); }).catch(function () {});
      }, function () { err.textContent = 'No connection. Try again.'; });
    } },
      h('p', { class: 'note', text: 'Everyone else will need the new passcode the next time they open the calendar. Their notifications pause until then.' }),
      passField('np1', 'New passcode (8 or more characters)', 'new-password'), passField('np2', 'Type it again', 'new-password'), err,
      h('button', { class: 'btn main wide', type: 'submit', text: 'Change passcode' }),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: closeDlg, text: 'Cancel' })));
  }

  // ---------- keep fresh ----------
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { refresh(true); loadShade(60000); } });
  setInterval(function () { if (!document.hidden) { refresh(true); loadShade(600000); } }, 45000);

  boot();
})();
