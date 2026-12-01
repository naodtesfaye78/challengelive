/* DARE ME overlay: shows the current dare, a countdown and its status.
   Two ways to run:
   1) inside Twitch (video overlay): uses the Twitch login token
   2) in OBS (overlay.html?key=...): uses the secret key in the link
   It only reads. Names are shown as plain text. */
(function () {
  'use strict';

  var root = document.getElementById('overlay');
  if (!root) return;
  var ext = window.Twitch && window.Twitch.ext;
  var API = (window.CL_SETTINGS && window.CL_SETTINGS.apiBase) || '';
  var key = new URLSearchParams(location.search).get('key');
  var auth = null;
  var state = null;
  var skew = 0;
  var failures = 0;
  var timer = null;

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  function secsLeft(end) { return Math.max(0, Math.round((end - (Date.now() + skew)) / 1000)); }
  function clock(s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }

  function load() {
    var req;
    if (key) req = fetch(API + '/api/overlay?key=' + encodeURIComponent(key));
    else if (auth) req = fetch(API + '/api/public', { headers: { authorization: 'Bearer ' + auth.token } });
    else return Promise.resolve();
    return req.then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.message || 'error'); return j; }); })
      .then(function (s) { failures = 0; state = s; skew = (s.serverTime || Date.now()) - Date.now(); draw(); })
      .catch(function () { failures += 1; });
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(function () { load().then(schedule); }, 2000 * Math.min(4, 1 + failures));
  }

  function draw() {
    var c = state && state.current;
    root.className = 'ov' + (c ? ' st-' + c.status : ' idle');
    var box = h('div', 'box');
    var top = h('div', 'ov-top');
    top.appendChild(h('span', 'ov-brand', 'DARE ME'));
    if (c) top.appendChild(h('span', 'ov-status', c.label));
    box.appendChild(top);
    if (c) {
      box.appendChild(h('div', 'ov-title', c.title));
      box.appendChild(h('div', 'ov-from', 'from ' + c.viewerName + (c.bits ? ' · ' + c.bits + ' Bits' : '')));
      if (c.status === 'promised' && c.endsAt) {
        var left = secsLeft(c.endsAt);
        var t = h('div', 'ov-count', left > 0 ? clock(left) : 'TIME');
        t.setAttribute('data-end', String(c.endsAt));
        box.appendChild(t);
        if (c.durationSec) {
          var bar = h('div', 'ov-bar');
          var fill = h('span', '');
          fill.setAttribute('data-end', String(c.endsAt));
          fill.setAttribute('data-total', String(c.durationSec));
          fill.style.width = Math.min(100, Math.round((left / c.durationSec) * 100)) + '%';
          bar.appendChild(fill);
          box.appendChild(bar);
        }
      }
    } else {
      box.appendChild(h('div', 'ov-title', 'Dare the streamer!'));
      box.appendChild(h('div', 'ov-from', 'Open the DARE ME extension and pick a dare.'));
    }
    root.replaceChildren(box);
  }

  setInterval(function () {
    var c = state && state.current;
    if (!c || c.status !== 'promised' || !c.endsAt) return;
    var left = secsLeft(c.endsAt);
    var t = root.querySelector('.ov-count');
    if (t) t.textContent = left > 0 ? clock(left) : 'TIME';
    var f = root.querySelector('.ov-bar span');
    if (f && c.durationSec) f.style.width = Math.min(100, Math.round((left / c.durationSec) * 100)) + '%';
  }, 500);

  if (key) { draw(); load().then(schedule); }
  else if (ext) {
    ext.onAuthorized(function (a) { auth = a; load().then(schedule); });
    ext.onError(function () {});
    draw();
  }
})();
