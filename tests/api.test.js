'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start } = require('./helpers');
const { signHs256 } = require('../backend/jwt');
const { CATALOG, validateCatalog } = require('../backend/catalog');

const BANNED = /\b(cheer\w*|donat\w*|support\w*|purchas\w*|spend\w*|spent|buy\w*|insert\w*|cost\w*|sell\w*|price\w*|bet|bets|betting|wager\w*|gambl\w*)\b/i;
const ADMIN = { authorization: 'Bearer test-admin-key-123456' };

async function adminCall(s, method, p, body, key) {
  const res = await fetch(s.base + p, { method, headers: { authorization: 'Bearer ' + (key || 'test-admin-key-123456'), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** A viewer pays for a dare; returns the dare. */
async function pay(s, user, sku, bits, channel) {
  const tok = s.token('viewer', user, channel);
  const r = await s.call('POST', '/api/bits/receipt', tok, { receipt: s.receipt(sku, user, bits) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.dare;
}
/** A paid dare that the streamer accepted. */
async function promised(s, user) {
  const d = await pay(s, user, 'dm_pushups_10', 50);
  const r = await s.call('POST', '/api/streamer/dare/' + d.id + '/accept', s.token('broadcaster', 7), {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.dare;
}

// ---------- login ----------
test('login: missing, garbage, wrong-secret, expired, alg:none and external tokens are refused', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('GET', '/api/state')).status, 401);
    assert.equal((await s.call('GET', '/api/state', 'garbage')).status, 401);
    const wrong = signHs256({ exp: Math.floor(Date.now() / 1000) + 99, channel_id: '5', opaque_user_id: 'U1', role: 'viewer' }, Buffer.from('another-secret'));
    assert.equal((await s.call('GET', '/api/state', wrong)).status, 401);
    const expired = signHs256({ exp: Math.floor(Date.now() / 1000) - 600, channel_id: '5', opaque_user_id: 'U1', role: 'viewer' }, s.SECRET);
    assert.equal((await s.call('GET', '/api/state', expired)).json.error, 'token_expired');
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = b({ alg: 'none', typ: 'JWT' }) + '.' + b({ exp: Math.floor(Date.now() / 1000) + 99, channel_id: '5', opaque_user_id: 'U1', role: 'viewer' }) + '.';
    assert.equal((await s.call('GET', '/api/state', none)).status, 401);
    const external = signHs256({ exp: Math.floor(Date.now() / 1000) + 99, channel_id: '5', opaque_user_id: 'U1', role: 'external' }, s.SECRET);
    assert.equal((await s.call('GET', '/api/state', external)).status, 401);
    assert.equal((await s.call('GET', '/api/state', s.token('viewer', 1001))).status, 200);
  } finally { await s.stop(); }
});

test('login: tokens signed with HS512 are refused', async () => {
  const s = await start();
  try {
    const crypto = require('crypto');
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b({ alg: 'HS512', typ: 'JWT' });
    const body = b({ exp: Math.floor(Date.now() / 1000) + 99, channel_id: '5', opaque_user_id: 'U1', role: 'viewer' });
    const sig = crypto.createHmac('sha512', s.SECRET).update(head + '.' + body).digest('base64url');
    assert.equal((await s.call('GET', '/api/state', head + '.' + body + '.' + sig)).status, 401);
  } finally { await s.stop(); }
});

// ---------- menu ----------
test('menu: the six starter dares exist, SKUs are valid, and wording follows Twitch rules', async () => {
  assert.deepEqual(validateCatalog(), []);
  assert.equal(CATALOG.length, 6);
  assert.ok(CATALOG.every((d) => d.sku.startsWith('dm_')));
  for (const d of CATALOG) {
    const text = [d.title, d.objective, d.safety, ...d.rules].join(' ');
    assert.ok(!BANNED.test(text), 'banned word in ' + d.id + ': ' + text.match(BANNED));
  }
  const s = await start();
  try {
    const r = await s.call('GET', '/api/state', s.token('viewer', 1001));
    assert.equal(r.json.menu.length, 6);
    assert.equal(r.json.settings.freeMenuMode, false);
    assert.equal(r.json.current, null);
  } finally { await s.stop(); }
});

test('menu: streamer can hide a dare from the menu; viewers cannot change settings', async () => {
  const s = await start();
  try {
    const st = s.token('broadcaster', 7);
    assert.equal((await s.call('POST', '/api/streamer/settings', s.token('viewer', 1001), { toggleDare: 'dance-30' })).status, 403);
    assert.equal((await s.call('POST', '/api/streamer/settings', st, { toggleDare: 'dance-30' })).status, 200);
    assert.equal((await s.call('GET', '/api/state', s.token('viewer', 1001))).json.menu.length, 5);
    assert.equal((await s.call('GET', '/api/streamer/state', st)).json.catalog.find((d) => d.id === 'dance-30').disabled, true);
    await s.call('POST', '/api/streamer/settings', st, { toggleDare: 'dance-30' });
    assert.equal((await s.call('GET', '/api/state', s.token('viewer', 1001))).json.menu.length, 6);
  } finally { await s.stop(); }
});

// ---------- Bits ----------
test('Bits: a valid receipt creates a WAITING paid dare; the same receipt is never counted twice', async () => {
  const s = await start();
  try {
    const v = s.token('viewer', 1001);
    const rec = s.receipt('dm_dance_30', 1001, 100, 'tx-1');
    const a = await s.call('POST', '/api/bits/receipt', v, { receipt: rec });
    assert.equal(a.status, 200);
    assert.equal(a.json.dare.status, 'waiting');
    assert.equal(a.json.dare.bits, 100);
    assert.equal(a.json.dare.kind, 'paid');
    const b = await s.call('POST', '/api/bits/receipt', v, { receipt: rec });
    assert.equal(b.status, 200);
    assert.equal(b.json.alreadyProcessed, true);
    const st = await s.call('GET', '/api/streamer/state', s.token('broadcaster', 7));
    assert.equal(st.json.waiting.length, 1);
  } finally { await s.stop(); }
});

test('Bits: forged, wrong-product, wrong-amount, other-user and cross-channel receipts are refused', async () => {
  const s = await start();
  try {
    const v = s.token('viewer', 1001);
    const forged = signHs256({ topic: 'bits_transaction_receipt', exp: Math.floor(Date.now() / 1000) + 99, data: { transactionId: 'x', userId: '1001', product: { sku: 'dm_dance_30', cost: { amount: 100 } } } }, Buffer.from('not-the-secret'));
    assert.equal((await s.call('POST', '/api/bits/receipt', v, { receipt: forged })).status, 400);
    assert.equal((await s.call('POST', '/api/bits/receipt', v, { receipt: s.receipt('dm_unknown', 1001, 100) })).json.error, 'unknown_product');
    assert.equal((await s.call('POST', '/api/bits/receipt', v, { receipt: s.receipt('dm_dance_30', 1001, 1) })).json.error, 'amount_mismatch');
    assert.equal((await s.call('POST', '/api/bits/receipt', v, { receipt: s.receipt('dm_dance_30', 2002, 100) })).json.error, 'invalid_receipt');
    assert.equal((await s.call('POST', '/api/bits/receipt', v, {})).status, 400);
    const rec = s.receipt('dm_dance_30', 1001, 100, 'tx-shared');
    assert.equal((await s.call('POST', '/api/bits/receipt', v, { receipt: rec })).status, 200);
    const other = await s.call('POST', '/api/bits/receipt', s.token('viewer', 1001, '999'), { receipt: rec });
    assert.equal(other.status, 409);
    assert.equal((await s.call('GET', '/api/streamer/state', s.token('broadcaster', 7, '999'))).json.waiting.length, 0);
  } finally { await s.stop(); }
});

test('Bits: a viewer who has not shared their identity can still pay', async () => {
  const s = await start();
  try {
    const anonToken = s.token('viewer', 1001, '555', { user_id: null });
    const r = await s.call('POST', '/api/bits/receipt', anonToken, { receipt: s.receipt('dm_story', 1001, 150) });
    assert.equal(r.status, 200);
    assert.equal(r.json.dare.title.length > 0, true);
  } finally { await s.stop(); }
});

// ---------- test mode ----------
test('test mode: off by default, free dares only when the streamer turns it on, never counted in the record', async () => {
  const s = await start();
  try {
    const v = s.token('viewer', 1001);
    assert.equal((await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' })).status, 403);
    const st = s.token('broadcaster', 7);
    await s.call('POST', '/api/streamer/settings', st, { freeMenuMode: true });
    const r = await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' });
    assert.equal(r.status, 200);
    assert.equal(r.json.dare.kind, 'test');
    assert.equal(r.json.dare.bits, 0);
    assert.equal((await s.call('POST', '/api/dare/free', v, { dareId: 'nope' })).status, 404);
    await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' });
    await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' });
    assert.equal((await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' })).status, 429);
    const acc = await s.call('POST', '/api/streamer/dare/' + r.json.dare.id + '/accept', st, {});
    await s.call('POST', '/api/streamer/dare/' + acc.json.dare.id + '/done', st, {});
    const pub = (await s.call('GET', '/api/state', v)).json;
    assert.equal(pub.stats.completed, 0);
    assert.equal(pub.history.length, 0);
  } finally { await s.stop(); }
});

// ---------- streamer decisions ----------
test('streamer: only the channel owner decides, and only in their own channel', async () => {
  const s = await start();
  try {
    const d = await pay(s, 1001, 'dm_dance_30', 100);
    for (const tok of [s.token('viewer', 1002), s.token('moderator', 8), s.token('broadcaster', 7, '999')]) {
      const r = await s.call('POST', '/api/streamer/dare/' + d.id + '/accept', tok, {});
      assert.ok(r.status === 403 || r.status === 404, 'status ' + r.status);
    }
    assert.equal((await s.call('GET', '/api/streamer/state', s.token('viewer', 1002))).status, 403);
    assert.equal((await s.call('POST', '/api/streamer/dare/' + d.id + '/accept', s.token('broadcaster', 7), {})).status, 200);
  } finally { await s.stop(); }
});

test('streamer: accept starts the countdown (PROMISED); decline ends it; done completes; one at a time', async () => {
  const s = await start();
  try {
    const st = s.token('broadcaster', 7);
    const a = await pay(s, 1001, 'dm_dance_30', 100);
    const b = await pay(s, 1002, 'dm_pushups_10', 50);
    const acc = await s.call('POST', '/api/streamer/dare/' + a.id + '/accept', st, {});
    assert.equal(acc.json.dare.status, 'promised');
    assert.equal(acc.json.dare.label, 'PROMISED');
    assert.equal(acc.json.dare.endsAt - acc.json.dare.promisedAt, 60000);
    assert.equal((await s.call('POST', '/api/streamer/dare/' + b.id + '/accept', st, {})).json.error, 'busy');
    assert.equal((await s.call('POST', '/api/streamer/dare/' + a.id + '/accept', st, {})).status, 409);
    const dec = await s.call('POST', '/api/streamer/dare/' + b.id + '/decline', st, {});
    assert.equal(dec.json.dare.status, 'declined');
    const done = await s.call('POST', '/api/streamer/dare/' + a.id + '/done', st, {});
    assert.equal(done.json.dare.status, 'completed');
    assert.equal((await s.call('POST', '/api/streamer/dare/' + a.id + '/done', st, {})).status, 409);
    assert.equal((await s.call('POST', '/api/streamer/dare/' + a.id + '/explode', st, {})).status, 404);
    const stats = (await s.call('GET', '/api/state', s.token('viewer', 1001))).json.stats;
    assert.deepEqual([stats.completed, stats.declined, stats.notCompleted], [1, 1, 0]);
  } finally { await s.stop(); }
});

test('streamer: "I could not do it" marks NOT COMPLETED right away', async () => {
  const s = await start();
  try {
    const d = await promised(s, 1001);
    const r = await s.call('POST', '/api/streamer/dare/' + d.id + '/cant', s.token('broadcaster', 7), {});
    assert.equal(r.json.dare.status, 'not_completed');
    assert.equal(r.json.dare.selfReported, true);
  } finally { await s.stop(); }
});

test('never automatic: time running out does NOT complete a promised dare', async () => {
  const s = await start();
  try {
    const d = await promised(s, 1001);
    s.clock.t += 10 * 60 * 1000;
    const st = (await s.call('GET', '/api/streamer/state', s.token('broadcaster', 7))).json;
    assert.equal(st.promised.length, 1);
    assert.equal(st.promised[0].status, 'promised');
    assert.equal(st.stats.completed, 0);
    assert.equal(st.current.status, 'promised');
    assert.equal(d.status, 'promised');
  } finally { await s.stop(); }
});

// ---------- reports ----------
test('report: allowed only for the paying viewer, only after the countdown, only once', async () => {
  const s = await start();
  try {
    const d = await promised(s, 1001);
    const mine = s.token('viewer', 1001);
    assert.equal((await s.call('POST', '/api/report', mine, { dareId: d.id })).json.error, 'too_early');
    s.clock.t += 121 * 1000;
    assert.equal((await s.call('POST', '/api/report', s.token('viewer', 1002), { dareId: d.id })).status, 404);
    assert.equal((await s.call('POST', '/api/report', s.token('viewer', 1001, '999'), { dareId: d.id })).status, 404);
    assert.equal((await s.call('POST', '/api/report', s.token('viewer', 1001, '555', { opaque_user_id: 'A1001', user_id: null }), { dareId: d.id })).status, 403);
    const view = (await s.call('GET', '/api/state', mine)).json;
    assert.equal(view.mine[0].canReport, true);
    const r = await s.call('POST', '/api/report', mine, { dareId: d.id, note: 'Nothing happened' });
    assert.equal(r.status, 200);
    assert.match(r.json.message, /do not automatically return Bits/);
    assert.equal(r.json.dare.report.status, 'open');
    assert.equal((await s.call('POST', '/api/report', mine, { dareId: d.id })).json.error, 'already_reported');
    // the dare is still PROMISED: reporting does not change it
    assert.equal(r.json.dare.status, 'promised');
  } finally { await s.stop(); }
});

test('report: not possible for completed, declined, waiting or test dares', async () => {
  const s = await start();
  try {
    const st = s.token('broadcaster', 7);
    const v = s.token('viewer', 1001);
    const waiting = await pay(s, 1001, 'dm_dance_30', 100);
    s.clock.t += 120000;
    assert.equal((await s.call('POST', '/api/report', v, { dareId: waiting.id })).json.error, 'bad_state');
    await s.call('POST', '/api/streamer/dare/' + waiting.id + '/decline', st, {});
    assert.equal((await s.call('POST', '/api/report', v, { dareId: waiting.id })).json.error, 'bad_state');
    const d = await promised(s, 1001);
    await s.call('POST', '/api/streamer/dare/' + d.id + '/done', st, {});
    s.clock.t += 120000;
    assert.equal((await s.call('POST', '/api/report', v, { dareId: d.id })).json.error, 'bad_state');
    await s.call('POST', '/api/streamer/settings', st, { freeMenuMode: true });
    const t = (await s.call('POST', '/api/dare/free', v, { dareId: 'dance-30' })).json.dare;
    await s.call('POST', '/api/streamer/dare/' + t.id + '/accept', st, {});
    s.clock.t += 120000;
    assert.equal((await s.call('POST', '/api/report', v, { dareId: t.id })).status, 404);
  } finally { await s.stop(); }
});

test('report: streamer can explain; other viewers cannot see reports; the text is cleaned', async () => {
  const s = await start();
  try {
    const d = await promised(s, 1001);
    s.clock.t += 121000;
    const rep = (await s.call('POST', '/api/report', s.token('viewer', 1001), { dareId: d.id, note: '  hello‮   world  ' })).json.dare.report;
    const st = s.token('broadcaster', 7);
    let state = (await s.call('GET', '/api/streamer/state', st)).json;
    assert.equal(state.reports.length, 1);
    assert.equal(state.reports[0].note, 'hello world');
    assert.equal(state.reports[0].reason, "The streamer accepted my dare but didn't perform it.");
    assert.equal((await s.call('POST', '/api/streamer/report/' + rep.id + '/explain', s.token('viewer', 1001), { text: 'x y z' })).status, 403);
    assert.equal((await s.call('POST', '/api/streamer/report/' + rep.id + '/explain', st, { text: 'x' })).status, 400);
    assert.equal((await s.call('POST', '/api/streamer/report/' + rep.id + '/explain', st, { text: 'My game crashed, sorry.' })).status, 200);
    state = (await s.call('GET', '/api/streamer/state', st)).json;
    assert.equal(state.reports[0].status, 'explained');
    const viewer = (await s.call('GET', '/api/state', s.token('viewer', 1001))).json;
    assert.equal(viewer.mine[0].report.explanation, 'My game crashed, sorry.');
    const other = (await s.call('GET', '/api/state', s.token('viewer', 1002))).json;
    assert.equal(other.mine.length, 0);
    assert.equal(JSON.stringify(other).includes('Nothing'), false);
  } finally { await s.stop(); }
});

// ---------- admin ----------
test('admin: needs the key; confirm marks NOT COMPLETED; dismiss keeps it COMPLETED; records kept', async () => {
  const s = await start();
  try {
    const st = s.token('broadcaster', 7);
    const v = s.token('viewer', 1001);
    const a = await promised(s, 1001);
    s.clock.t += 121000;
    const ra = (await s.call('POST', '/api/report', v, { dareId: a.id })).json.dare.report;

    assert.equal((await adminCall(s, 'GET', '/api/admin/reports', null, 'wrong')).status, 401);
    assert.equal((await s.call('GET', '/api/admin/reports', s.token('broadcaster', 7))).status, 401);
    const list = await adminCall(s, 'GET', '/api/admin/reports');
    assert.equal(list.json.reports.length, 1);
    assert.equal(list.json.reports[0].dare.title, '10 Push-ups');

    assert.equal((await adminCall(s, 'POST', '/api/admin/report/' + ra.id + '/resolve', { outcome: 'bogus' })).status, 400);
    const ok = await adminCall(s, 'POST', '/api/admin/report/' + ra.id + '/resolve', { outcome: 'not_completed', note: 'No video proof' });
    assert.equal(ok.status, 200);
    assert.equal((await adminCall(s, 'POST', '/api/admin/report/' + ra.id + '/resolve', { outcome: 'completed' })).status, 409);
    let stats = (await s.call('GET', '/api/state', v)).json;
    assert.equal(stats.stats.notCompleted, 1);
    assert.equal(stats.stats.completed, 0);
    assert.equal(stats.history[0].status, 'not_completed');
    assert.equal(stats.mine[0].report.status, 'confirmed');

    // second dare: streamer pressed DONE, viewer disputes? (report only works while promised) -> dismiss path via a promised one
    const b = await pay(s, 1002, 'dm_story', 150);
    await s.call('POST', '/api/streamer/dare/' + b.id + '/accept', st, {});
    s.clock.t += 400000;
    const rb = (await s.call('POST', '/api/report', s.token('viewer', 1002), { dareId: b.id })).json.dare.report;
    await adminCall(s, 'POST', '/api/admin/report/' + rb.id + '/resolve', { outcome: 'completed' });
    stats = (await s.call('GET', '/api/state', v)).json;
    assert.equal(stats.stats.completed, 1);
    assert.equal(stats.stats.notCompleted, 1);
    assert.equal(stats.stats.underReview, 0);
    const closed = await adminCall(s, 'GET', '/api/admin/reports?status=closed');
    assert.equal(closed.json.reports.length, 2);
    assert.equal((await adminCall(s, 'GET', '/api/admin/reports')).json.reports.length, 0);
  } finally { await s.stop(); }
});

test('admin: turned off completely when no ADMIN_KEY is set', async () => {
  const s = await start({ admin: false });
  try {
    assert.equal((await adminCall(s, 'GET', '/api/admin/reports')).status, 404);
  } finally { await s.stop(); }
});

test('no refund promises anywhere in the app text', () => {
  for (const f of ['extension/app.js', 'extension/overlay.js', 'backend/app.js', 'extension/admin.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const hits = text.match(/refund\w*/gi) || [];
    for (const h of hits) assert.ok(/not automatically|do not/i.test(text), f + ' mentions ' + h);
  }
});

// ---------- overlay ----------
test('overlay: streamer gets a private link; it shows the current dare and status; bad keys fail', async () => {
  const s = await start();
  try {
    const st = s.token('broadcaster', 7);
    assert.equal((await s.call('POST', '/api/streamer/overlay-key', s.token('viewer', 1001), {})).status, 403);
    const k = (await s.call('POST', '/api/streamer/overlay-key', st, {})).json;
    assert.ok(k.key.length >= 20);
    assert.match(k.url, /\/extension\/overlay\.html\?key=/);
    assert.equal((await s.call('POST', '/api/streamer/overlay-key', st, {})).json.key, k.key);
    const get = async (key) => (await fetch(s.base + '/api/overlay?key=' + key)).json().then(async (j, ) => j);
    assert.equal((await fetch(s.base + '/api/overlay?key=nope')).status, 404);
    assert.equal((await fetch(s.base + '/api/overlay')).status, 404);
    assert.equal((await get(k.key)).current, null);
    const d = await pay(s, 1001, 'dm_dance_30', 100);
    assert.equal((await get(k.key)).current.label, 'WAITING');
    await s.call('POST', '/api/streamer/dare/' + d.id + '/accept', st, {});
    const cur = (await get(k.key)).current;
    assert.equal(cur.label, 'PROMISED');
    assert.ok(cur.endsAt > Date.now() - 1000);
    assert.equal(cur.title, 'Dance Break');
    await s.call('POST', '/api/streamer/dare/' + d.id + '/done', st, {});
    assert.equal((await get(k.key)).current.label, 'COMPLETED');
    s.clock.t += 25000;
    assert.equal((await get(k.key)).current, null);
    // another channel cannot see this one; new link kills the old one
    const k2 = (await s.call('POST', '/api/streamer/overlay-key', st, { rotate: true })).json;
    assert.notEqual(k2.key, k.key);
    assert.equal((await fetch(s.base + '/api/overlay?key=' + k.key)).status, 404);
    // overlay data holds no private fields
    const raw = JSON.stringify(await get(k2.key));
    assert.equal(/viewerId|opaque|report|explanation/i.test(raw), false);
  } finally { await s.stop(); }
});

test('overlay: Twitch video overlay endpoint works with a login token', async () => {
  const s = await start();
  try {
    await pay(s, 1001, 'dm_dance_30', 100);
    const r = await s.call('GET', '/api/public', s.token('viewer', 1002));
    assert.equal(r.json.current.label, 'WAITING');
    assert.equal((await s.call('GET', '/api/public')).status, 401);
  } finally { await s.stop(); }
});

// ---------- files, safety, storage ----------
test('files: pages are served with the Twitch frame rule; only known files; no path tricks', async () => {
  const s = await start();
  try {
    const r = await fetch(s.base + '/extension/viewer.html');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors .*twitch\.tv/);
    for (const f of ['overlay.html', 'video_overlay.html', 'admin.html', 'overlay.js', 'admin.js', 'app.js', 'styles.css', 'overlay.css', 'component.html', 'mobile.html', 'config.html', 'live_config.html']) {
      assert.equal((await fetch(s.base + '/extension/' + f)).status, 200, f);
    }
    assert.equal((await fetch(s.base + '/extension/..%2Fserver.js')).status, 404);
    assert.equal((await fetch(s.base + '/extension/secret.txt')).status, 404);
    assert.equal((await fetch(s.base + '/health')).status, 200);
    assert.deepEqual(await (await fetch(s.base + '/health')).json(), { ok: true });
  } finally { await s.stop(); }
});

test('files: the Twitch zip holds the Twitch pages but not the OBS overlay or admin page', async () => {
  const s = await start();
  try {
    const r = await fetch(s.base + '/extension.zip');
    assert.equal(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString('latin1');
    for (const f of ['viewer.html', 'component.html', 'mobile.html', 'video_overlay.html', 'live_config.html', 'config.html', 'settings.js']) assert.ok(text.includes(f), f);
    assert.equal(text.includes('admin.html'), false);
    assert.equal(/(?<![_a-z])overlay\.html/.test(text), false);
  } finally { await s.stop(); }
});

test('safety: test-login routes disappear when the test harness is off; oversized bodies are refused', async () => {
  const s = await start({ dev: false });
  try {
    assert.equal((await fetch(s.base + '/dev/token')).status, 404);
    assert.equal((await fetch(s.base + '/dev/receipt?sku=dm_dance_30')).status, 404);
  } finally { await s.stop(); }
  const t = await start();
  try {
    const res = await fetch(t.base + '/api/report', { method: 'POST', headers: { authorization: 'Bearer ' + t.token('viewer', 1), 'content-type': 'application/json' }, body: JSON.stringify({ note: 'x'.repeat(10000) }) });
    assert.equal(res.status, 413);
    const bad = await t.call('POST', '/api/report', t.token('viewer', 1), { dareId: 5 });
    assert.equal(bad.status, 400);
  } finally { await t.stop(); }
});

test('storage: dares and reports survive a restart and old records are kept', async () => {
  const { createStore } = require('../backend/store');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-')), 'd.json');
  const a = createStore({ file });
  const ch = a.channel('1');
  ch.dares.push({ id: 'd1', kind: 'paid', status: 'completed', finishedAt: Date.now() - 100 * 86400000, reportId: null });
  ch.reports.push({ id: 'r1', dareId: 'd1', status: 'open' });
  a.touch();
  a.close();
  const b = createStore({ file });
  assert.equal(b.channel('1').dares.length, 1);
  assert.equal(b.channel('1').reports[0].id, 'r1');
  b.prune();
  assert.equal(b.channel('1').dares.length, 1);
  b.close();
});
