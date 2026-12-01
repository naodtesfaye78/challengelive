/* DARE ME admin page: list reports and decide. Uses the admin key typed in; it is kept only in memory. */
(function () {
  'use strict';
  var keyInput = document.getElementById('key');
  var list = document.getElementById('list');
  var msg = document.getElementById('msg');
  var mode = 'open';

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function call(method, path, body) {
    return fetch(path, {
      method: method,
      headers: Object.assign({ authorization: 'Bearer ' + keyInput.value }, body ? { 'content-type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.message || 'Error'); return j; }); });
  }
  function ago(ms) { return new Date(ms).toLocaleString(); }

  function load() {
    msg.textContent = '';
    msg.className = '';
    call('GET', '/api/admin/reports?status=' + mode).then(function (r) {
      list.replaceChildren();
      if (!r.reports.length) list.appendChild(h('p', 'muted', mode === 'open' ? 'No open reports.' : 'No closed reports.'));
      r.reports.forEach(function (rep) {
        var card = h('div', 'card');
        var row = h('div', 'row');
        row.appendChild(h('strong', '', rep.dare ? rep.dare.title : 'Dare'));
        row.appendChild(h('span', 'tag', rep.status));
        card.appendChild(row);
        card.appendChild(h('div', 'who', 'channel ' + rep.channelId + ' · viewer ' + rep.viewerName + ' · reported ' + ago(rep.createdAt)));
        if (rep.dare) card.appendChild(h('p', 'small', (rep.dare.bits || 0) + ' Bits · accepted ' + (rep.dare.promisedAt ? ago(rep.dare.promisedAt) : '?') + ' · countdown ended ' + (rep.dare.endsAt ? ago(rep.dare.endsAt) : '?')));
        card.appendChild(h('p', 'small', 'Report: ' + rep.reason));
        if (rep.note) card.appendChild(h('p', 'small muted', 'Viewer note: ' + rep.note));
        card.appendChild(h('p', 'small', rep.explanation ? 'Streamer explanation: ' + rep.explanation : 'Streamer has not explained yet.'));
        if (rep.status === 'open' || rep.status === 'explained') {
          var note = h('textarea');
          note.placeholder = 'Admin note (optional)';
          note.maxLength = 300;
          card.appendChild(note);
          var actions = h('div', 'actions');
          [['not_completed', 'Confirm: NOT COMPLETED', 'btn danger'], ['completed', 'Dismiss: keep COMPLETED', 'btn good']].forEach(function (o) {
            var b = h('button', o[2], o[1]);
            b.addEventListener('click', function () {
              call('POST', '/api/admin/report/' + rep.id + '/resolve', { outcome: o[0], note: note.value }).then(function () { load(); }).catch(function (e) { msg.textContent = e.message; msg.className = 'notice bad'; });
            });
            actions.appendChild(b);
          });
          card.appendChild(actions);
        } else {
          card.appendChild(h('p', 'small muted', 'Decision: ' + (rep.outcome || '-') + (rep.adminNote ? ' · ' + rep.adminNote : '')));
        }
        list.appendChild(card);
      });
    }).catch(function (e) { list.replaceChildren(); msg.textContent = e.message; msg.className = 'notice bad'; });
  }
  document.getElementById('go').addEventListener('click', function () { mode = 'open'; load(); });
  document.getElementById('closed').addEventListener('click', function () { mode = 'closed'; load(); });
})();
