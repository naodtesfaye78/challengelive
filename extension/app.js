/* DARE ME screens: the viewer menu (panel / video component / phone) and the streamer controls.
   No inline scripts, no libraries. Names and notes from viewers are always shown as plain text. */
(function () {
  'use strict';

  var view = document.body.getAttribute('data-view');
  var root = document.getElementById('app');
  var ext = window.Twitch && window.Twitch.ext;
  var API = (window.CL_SETTINGS && window.CL_SETTINGS.apiBase) || '';
  if (view === 'config' || !ext || !root) return;

  var auth = null;
  var state = null;
  var lastJson = '';
  var tab = view === 'live' ? 'now' : 'dares';
  var notice = null; // { kind, text }
  var drafts = {};
  var armed = null; // two-step buttons, e.g. "id:cant"
  var overlayLink = null;
  var busy = false;
  var failures = 0;
  var timer = null;
  var bitsEnabled = false;
  var skew = 0; // server time minus our clock

  // ---------- tiny helpers ----------
  function h(tag, props) {
    var el = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i += 1) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }

  function api(method, path, body) {
    if (!auth) return Promise.reject(new Error('Not ready yet.'));
    return fetch(API + path, {
      method: method,
      headers: Object.assign({ authorization: 'Bearer ' + auth.token }, body !== undefined ? { 'content-type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok) {
          var err = new Error(json.message || 'Something went wrong. Please try again.');
          err.code = json.error;
          throw err;
        }
        return json;
      });
    });
  }

  function say(kind, text) { notice = { kind: kind, text: text }; render(true); }

  function act(fn) {
    if (busy) return;
    busy = true;
    notice = null;
    armed = null;
    render(true);
    Promise.resolve().then(fn).then(function (res) {
      if (res && res.message) notice = { kind: 'ok', text: res.message };
    }).catch(function (err) {
      notice = { kind: 'bad', text: err.message };
    }).then(function () {
      busy = false;
      return refresh();
    });
  }

  // ---------- data loading ----------
  function refresh() {
    if (!auth) return Promise.resolve();
    var path = view === 'live' ? '/api/streamer/state' : '/api/state';
    return api('GET', path).then(function (s) {
      failures = 0;
      state = s;
      skew = (s.serverTime || Date.now()) - Date.now();
      render(true);
    }).catch(function (err) {
      failures += 1;
      if (!state) { notice = { kind: 'bad', text: err.message }; render(true); }
    });
  }

  function schedule() {
    clearTimeout(timer);
    var base = view === 'live' ? 3000 : 5000;
    var wait = base * Math.min(4, 1 + failures) + Math.floor(Math.random() * 800);
    timer = setTimeout(function () {
      if (document.hidden) { schedule(); return; }
      refresh().then(schedule);
    }, wait);
  }

  var startView = view;
  function switchTo(next) {
    view = next;
    tab = next === 'live' ? 'now' : 'dares';
    state = null;
    lastJson = '';
    notice = null;
    render(true);
    refresh();
  }

  // ---------- small UI pieces ----------
  function remember(el, key) {
    el.setAttribute('data-key', key);
    el.addEventListener('input', function () { drafts[key] = el.value; });
    return el;
  }
  function secsLeft(end) { return Math.max(0, Math.round((end - (Date.now() + skew)) / 1000)); }
  function clock(s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function countdown(end) {
    var s = secsLeft(end);
    return h('span', { class: 'count', 'data-end': String(end) }, s > 0 ? clock(s) : 'TIME');
  }
  var doneEnds = {};
  function tickCounts() {
    var els = root.querySelectorAll('[data-end]');
    var crossed = false;
    for (var i = 0; i < els.length; i += 1) {
      var end = els[i].getAttribute('data-end');
      var s = secsLeft(Number(end));
      els[i].textContent = s > 0 ? clock(s) : 'TIME';
      if (s <= 0 && !doneEnds[end]) { doneEnds[end] = true; crossed = true; }
    }
    // when a countdown first reaches zero, redraw once so the Report button can appear
    if (crossed && state) render(true);
  }
  setInterval(tickCounts, 1000);

  function statusTag(label, status) {
    var cls = { PROMISED: 'warn', COMPLETED: 'ok', 'NOT COMPLETED': 'bad', DECLINED: 'bad', WAITING: '' }[label] || '';
    return h('span', { class: 'tag ' + cls }, label);
  }
  function noticeBox() {
    return notice ? h('div', { class: 'notice ' + notice.kind, role: 'status' }, notice.text) : null;
  }
  function tabs(list) {
    return h('div', { class: 'tabs', role: 'tablist' }, list.map(function (t) {
      return h('button', { class: 'tab', role: 'tab', 'aria-selected': tab === t.id ? 'true' : 'false', onclick: function () { tab = t.id; notice = null; armed = null; render(true); } }, t.label, t.dot ? h('span', { class: 'dot' }) : null);
    }));
  }
  function header(right) {
    return h('div', { class: 'top' }, h('span', { class: 'brand' }, 'DARE ME'), right);
  }
  function nowBanner() {
    var c = state.current;
    if (!c) return h('div', { class: 'card nowcard' }, h('div', { class: 'muted small' }, 'RIGHT NOW'), h('p', {}, 'No dare on screen. Pick one from the menu!'));
    return h('div', { class: 'card nowcard st-' + c.status },
      h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'RIGHT NOW'), statusTag(c.label)),
      h('h3', {}, c.title),
      h('div', { class: 'who' }, 'from ' + c.viewerName + ' · ' + (c.bits ? c.bits + ' Bits' : 'test dare')),
      c.status === 'promised' && c.endsAt ? h('div', { class: 'bigcount' }, countdown(c.endsAt)) : null);
  }

  // ---------- viewer screens ----------
  function idBlock() {
    if (state.loggedIn) return null;
    return h('div', { class: 'notice' }, 'Log in to Twitch to send dares.');
  }

  function viewerDares() {
    var s = state.settings;
    var out = [nowBanner(), idBlock()];
    out.push(h('h2', {}, 'Dare menu'));
    if (s.freeMenuMode) out.push(h('p', { class: 'muted small' }, 'Test mode is on: dares are free right now and are not counted in the history.'));
    else if (!bitsEnabled) out.push(h('p', { class: 'muted small' }, 'Bits are not available on this channel right now, so the menu is view-only.'));
    else out.push(h('p', { class: 'muted small' }, 'Pick a dare and use Bits. The streamer sees it and decides to accept or decline.'));
    state.menu.forEach(function (d) {
      var action = null;
      if (s.freeMenuMode) action = h('button', { class: 'btn', disabled: busy || !state.loggedIn, onclick: function () { act(function () { return api('POST', '/api/dare/free', { dareId: d.id }); }); } }, 'Send for free (test)');
      else if (bitsEnabled) action = h('button', { class: 'btn', disabled: busy, onclick: function () {
        notice = null;
        try { ext.bits.useBits(d.sku); } catch (e) { say('bad', 'Bits are not available right now.'); }
      } }, 'Use ' + d.bits + ' Bits');
      out.push(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('h3', {}, d.title), h('span', { class: 'tag pick' }, d.bits + ' Bits')),
        h('p', {}, d.objective),
        h('p', { class: 'muted small' }, d.rules.join(' ') + ' Safety: ' + d.safety),
        action ? h('div', { class: 'actions' }, action) : null));
    });
    return out;
  }

  function reportLine(r) {
    if (!r) return null;
    var text = { open: 'Report sent. Waiting for review.', explained: 'Report sent. The streamer explained. Waiting for review.', confirmed: 'Reviewed: marked NOT COMPLETED.', dismissed: 'Reviewed: the dare stays COMPLETED.' }[r.status] || r.status;
    return h('div', { class: 'notice' }, h('div', {}, text), r.explanation ? h('div', { class: 'small muted' }, 'Streamer says: ' + r.explanation) : null);
  }

  function viewerMine() {
    var out = [];
    if (!state.mine.length) out.push(h('p', { class: 'muted pad' }, 'Your dares will show up here.'));
    state.mine.forEach(function (d) {
      var report = null;
      if (d.canReport) {
        if (secsLeft(d.endsAt) > 0) {
          report = h('p', { class: 'small muted' }, 'You can report after the countdown ends (', countdown(d.endsAt), ').');
        } else {
          report = h('div', {},
            h('p', { class: 'small muted' }, 'Time is up. If this was not performed, you can report it: "' + state.reportReason + '"'),
            remember(h('textarea', { maxlength: '200', placeholder: 'Optional note for the review', value: drafts['note_' + d.id] || '' }), 'note_' + d.id),
            h('div', { class: 'actions' }, h('button', { class: 'btn danger', disabled: busy || !state.loggedIn, onclick: function () {
              act(function () { return api('POST', '/api/report', { dareId: d.id, note: drafts['note_' + d.id] || '' }).then(function (r) { delete drafts['note_' + d.id]; return r; }); });
            } }, 'Report: not performed')));
        }
      }
      out.push(h('div', { class: 'card' + (d.status === 'promised' ? ' now' : '') },
        h('div', { class: 'row' }, h('strong', {}, d.title), statusTag(d.label)),
        h('div', { class: 'who' }, (d.bits ? d.bits + ' Bits' : 'test dare') + (d.status === 'promised' && d.endsAt ? ' · time left ' : ''), d.status === 'promised' && d.endsAt ? countdown(d.endsAt) : null),
        reportLine(d.report), report));
    });
    return out;
  }

  function historyList(list, stats) {
    var out = [];
    if (stats) {
      out.push(h('div', { class: 'stats' },
        h('div', {}, h('b', { class: 'ok' }, String(stats.completed)), h('span', {}, 'Completed')),
        h('div', {}, h('b', { class: 'bad' }, String(stats.notCompleted)), h('span', {}, 'Not completed')),
        h('div', {}, h('b', {}, String(stats.declined)), h('span', {}, 'Declined')),
        h('div', {}, h('b', { class: 'warn' }, String(stats.underReview)), h('span', {}, 'Under review'))));
    }
    if (!list.length) out.push(h('p', { class: 'muted pad' }, 'No finished dares yet.'));
    list.forEach(function (d) {
      out.push(h('div', { class: 'card' }, h('div', { class: 'row' }, h('strong', {}, d.title), statusTag(d.label)),
        h('div', { class: 'who' }, 'from ' + d.viewerName + (d.selfReported ? ' · streamer said they could not do it' : ''))));
    });
    return out;
  }

  function renderViewer() {
    var list = [{ id: 'dares', label: 'Dares' }, { id: 'mine', label: 'My dares' }, { id: 'history', label: 'History' }];
    var body = { dares: viewerDares, mine: viewerMine, history: function () { return historyList(state.history, state.stats); } }[tab]();
    return [header(state.role === 'broadcaster' ? h('button', { class: 'btn small ghost', onclick: function () { switchTo('live'); } }, 'Streamer controls') : h('span', { class: 'tag' }, 'Live dares')), tabs(list), h('div', { class: 'panel' }, noticeBox(), body)];
  }

  // ---------- streamer screens ----------
  function twoStep(id, action, label, cls, run) {
    var key = id + ':' + action;
    if (armed === key) return h('button', { class: 'btn small ' + cls, disabled: busy, onclick: run }, 'Yes, ' + label.toLowerCase());
    return h('button', { class: 'btn small ghost', disabled: busy, onclick: function () { armed = key; render(true); } }, label);
  }
  function dareBtn(d, action, label, cls) {
    return h('button', { class: 'btn small ' + (cls || ''), disabled: busy, onclick: function () { act(function () { return api('POST', '/api/streamer/dare/' + d.id + '/' + action, {}); }); } }, label);
  }

  function streamerNow() {
    var out = [];
    out.push(h('h2', {}, 'Promised (' + state.promised.length + ')'));
    if (!state.promised.length) out.push(h('p', { class: 'muted' }, 'Nothing promised right now.'));
    state.promised.forEach(function (d) {
      var over = secsLeft(d.endsAt) <= 0;
      out.push(h('div', { class: 'card now' },
        h('div', { class: 'row' }, h('strong', {}, d.title), h('span', { class: 'tag pick' }, d.bits ? d.bits + ' Bits' : 'Test')),
        h('p', { class: 'muted small' }, d.text),
        h('div', { class: 'who' }, 'from ' + d.viewerName),
        h('div', { class: 'bigcount' }, countdown(d.endsAt)),
        over ? h('p', { class: 'small', style: 'color:#ffc857' }, 'Time is up. Tap DONE only if you really did it.') : null,
        h('div', { class: 'actions' }, dareBtn(d, 'done', 'DONE', 'good'), twoStep(d.id, 'cant', "I couldn't do it", 'danger', function () { act(function () { return api('POST', '/api/streamer/dare/' + d.id + '/cant', {}); }); }))));
    });
    out.push(h('h2', {}, 'Waiting (' + state.waiting.length + ')'));
    if (!state.waiting.length) out.push(h('p', { class: 'muted' }, 'No dares waiting. They show up here when viewers send them.'));
    if (state.promised.length && state.waiting.length) out.push(h('p', { class: 'muted small' }, 'Finish your promised dare before accepting another.'));
    state.waiting.forEach(function (d) {
      out.push(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, d.title), h('span', { class: 'tag pick' }, d.bits ? d.bits + ' Bits' : 'Test')),
        h('p', { class: 'muted small' }, d.text),
        h('div', { class: 'who' }, 'from ' + d.viewerName),
        h('div', { class: 'actions' }, h('button', { class: 'btn small good', disabled: busy || state.promised.length > 0, onclick: function () { act(function () { return api('POST', '/api/streamer/dare/' + d.id + '/accept', {}); }); } }, 'ACCEPT'), dareBtn(d, 'decline', 'DECLINE', 'danger'))));
    });
    return out;
  }

  function streamerReports() {
    var out = [];
    out.push(h('p', { class: 'muted small' }, 'A viewer reports when you accepted their dare but it was not performed. You can explain your side. The DARE ME team reviews it. Nothing happens automatically.'));
    if (!state.reports.length) out.push(h('p', { class: 'muted pad' }, 'No open reports.'));
    state.reports.forEach(function (r) {
      var key = 'exp_' + r.id;
      out.push(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, r.dare ? r.dare.title : 'Dare'), h('span', { class: 'tag warn' }, r.status === 'explained' ? 'Explained' : 'Open')),
        h('div', { class: 'who' }, 'reported by ' + r.viewerName),
        h('p', { class: 'small' }, r.reason),
        r.note ? h('p', { class: 'small muted' }, 'Viewer note: ' + r.note) : null,
        r.explanation ? h('p', { class: 'small' }, 'Your explanation: ' + r.explanation) : null,
        remember(h('textarea', { maxlength: '300', placeholder: r.explanation ? 'Update your explanation' : 'Write your explanation', value: drafts[key] || '' }), key),
        h('div', { class: 'actions' }, h('button', { class: 'btn small', disabled: busy, onclick: function () {
          act(function () { return api('POST', '/api/streamer/report/' + r.id + '/explain', { text: drafts[key] || '' }).then(function (x) { delete drafts[key]; return x; }); });
        } }, 'Send explanation'))));
    });
    return out;
  }

  function streamerMenu() {
    var s = state.settings;
    var out = [h('div', { class: 'card' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s.freeMenuMode, disabled: busy, onchange: function (e) { act(function () { return api('POST', '/api/streamer/settings', { freeMenuMode: e.target.checked }); }); } }), 'Test mode: dares are free (no Bits)'),
      h('p', { class: 'muted small' }, 'Use test mode to try things on a channel that cannot receive Bits yet. Test dares are not counted in the history. Turn it off for real use.'))];
    out.push(h('h2', {}, 'Your dare menu'));
    out.push(h('p', { class: 'muted small' }, 'Untick any dare you do not want to offer.'));
    state.catalog.forEach(function (d) {
      out.push(h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !d.disabled, disabled: busy, onchange: function () { act(function () { return api('POST', '/api/streamer/settings', { toggleDare: d.id }); }); } }), d.title + ' (' + d.bits + ' Bits)'));
    });
    return out;
  }

  function streamerOverlay() {
    var out = [h('div', { class: 'card' },
      h('h3', {}, 'Show the dare on your stream'),
      h('p', { class: 'small muted' }, 'This gives you a link for OBS or Streamlabs. Add it as a Browser Source (size 1280 x 720) and your viewers see the DARE ME box on your broadcast. Keep the link private: anyone with it can see your overlay.'),
      h('div', { class: 'actions' }, h('button', { class: 'btn', disabled: busy, onclick: function () {
        act(function () { return api('POST', '/api/streamer/overlay-key', {}).then(function (r) { overlayLink = r.url; return { message: 'Your overlay link is ready.' }; }); });
      } }, state.hasOverlayKey || overlayLink ? 'Show my overlay link' : 'Create my overlay link')))];
    if (overlayLink) {
      out.push(h('div', { class: 'card' }, h('label', { class: 'small muted' }, 'Copy this link into a Browser Source'), (function () {
        var i = h('input', { type: 'text', readonly: 'readonly', value: overlayLink, 'data-key': 'overlayLink' });
        i.addEventListener('focus', function () { i.select(); });
        return i;
      })(),
        h('div', { class: 'actions' }, h('button', { class: 'btn small danger', disabled: busy, onclick: function () {
          act(function () { return api('POST', '/api/streamer/overlay-key', { rotate: true }).then(function (r) { overlayLink = r.url; return { message: 'New link made. The old link no longer works.' }; }); });
        } }, 'Make a new link'))));
    }
    return out;
  }

  function renderStreamer() {
    if (state.role !== 'broadcaster') return [h('div', { class: 'pad' }, 'Only the channel owner can use the streamer controls.')];
    var list = [
      { id: 'now', label: 'Dares' + (state.waiting.length ? ' (' + state.waiting.length + ')' : ''), dot: state.waiting.length > 0 },
      { id: 'reports', label: 'Reports' + (state.reports.length ? ' (' + state.reports.length + ')' : ''), dot: state.reports.length > 0 },
      { id: 'menu', label: 'Menu' }, { id: 'overlay', label: 'Overlay' }, { id: 'history', label: 'History' }
    ];
    var body = { now: streamerNow, reports: streamerReports, menu: streamerMenu, overlay: streamerOverlay, history: function () { return historyList(state.history, state.stats); } }[tab]();
    return [header(startView !== 'live' ? h('button', { class: 'btn small ghost', onclick: function () { switchTo('viewer'); } }, 'Viewer view') : h('span', { class: 'tag ok' }, 'You decide everything')), tabs(list), h('div', { class: 'panel' }, noticeBox(), body)];
  }

  // ---------- render ----------
  function render(force) {
    if (!state) {
      root.replaceChildren(h('div', { class: 'pad' }, noticeBox() || h('p', { class: 'muted' }, 'Loading DARE ME...')));
      return;
    }
    var snapshot = JSON.stringify([state, tab, notice, busy, bitsEnabled, armed, overlayLink, view]);
    if (!force && snapshot === lastJson) return;
    var active = document.activeElement;
    var key = active && active.getAttribute ? active.getAttribute('data-key') : null;
    var start = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var scroll = window.scrollY;
    lastJson = snapshot;
    var nodes = view === 'live' ? renderStreamer() : renderViewer();
    root.replaceChildren.apply(root, nodes);
    window.scrollTo(0, scroll);
    if (key) {
      var again = root.querySelector('[data-key="' + key + '"]');
      if (again) { again.focus(); if (start !== null) try { again.setSelectionRange(start, start); } catch (e) { /* ignore */ } }
    }
  }

  // ---------- start ----------
  ext.onError(function () { /* Twitch shows its own errors */ });
  ext.features.onChanged(function () { bitsEnabled = !!ext.features.isBitsEnabled; render(true); });

  ext.bits.onTransactionComplete(function (tx) {
    act(function () { return api('POST', '/api/bits/receipt', { receipt: tx.transactionReceipt }); });
  });
  ext.bits.onTransactionCancelled(function () { say('', 'No Bits were used.'); });

  ext.onAuthorized(function (a) {
    auth = a;
    bitsEnabled = !!ext.features.isBitsEnabled;
    refresh().then(schedule);
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
