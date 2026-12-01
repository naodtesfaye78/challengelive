'use strict';

/**
 * app.js - the DARE ME server: login check, dares, Bits receipts, reports, history, overlay data.
 * Who someone is (channel, streamer or viewer) comes ONLY from the verified Twitch token.
 *
 * Dare life cycle:
 *   waiting  --streamer accepts-->  promised (countdown runs)
 *   waiting  --streamer declines--> declined
 *   promised --streamer DONE-->     completed
 *   promised --streamer "couldn't do it"--> not_completed
 *   (report by the paying viewer after the countdown ends; an admin decides: completed | not_completed)
 * Nothing ever becomes "completed" by itself.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ApiError } = require('./errors');
const { CATALOG, findById, findBySku, publicView } = require('./catalog');
const { signHs256 } = require('./jwt');
const { makeZip } = require('./zip');
const { cleanText } = require('./text');

const EXT_DIR = path.join(__dirname, '..', 'extension');
const DEV_DIR = path.join(__dirname, '..', 'dev');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

// Files that go to Twitch (Hosted Test zip) and files only our server shows (OBS overlay, admin page).
const TWITCH_FILES = ['viewer.html', 'component.html', 'mobile.html', 'video_overlay.html', 'live_config.html', 'config.html', 'app.js', 'overlay.js', 'styles.css', 'overlay.css'];
const SERVER_ONLY_FILES = ['overlay.html', 'admin.html', 'admin.js'];
const STATIC_OK = new Set([...TWITCH_FILES, ...SERVER_ONLY_FILES, 'settings.js']);

const RESULT_SHOW_MS = 20000; // how long the overlay keeps showing COMPLETED / NOT COMPLETED
const MAX_WAITING_TEST = 3;
const LABELS = { waiting: 'WAITING', promised: 'PROMISED', completed: 'COMPLETED', not_completed: 'NOT COMPLETED', declined: 'DECLINED' };
const REPORT_REASON = "The streamer accepted my dare but didn't perform it.";

function createApp(deps) {
  const { config, store, twitch } = deps;
  const now = deps.now || (() => Date.now());
  const hits = new Map();
  const id = () => crypto.randomUUID();

  function limit(key, max, windowMs) {
    const t = now();
    const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (arr.length >= max) {
      throw new ApiError(429, 'rate_limited', 'Slow down a little and try again.', { 'retry-after': String(Math.ceil((windowMs - (t - arr[0])) / 1000)) });
    }
    arr.push(t);
    hits.set(key, arr);
    if (hits.size > 20000) hits.delete(hits.keys().next().value);
  }

  const channelOf = (auth) => store.channel(auth.channelId);
  const isStreamer = (auth) => auth.role === 'broadcaster';
  function requireStreamer(auth) {
    if (!isStreamer(auth)) throw new ApiError(403, 'forbidden', 'Only the channel owner can do that.');
  }
  function str(body, key, max) {
    const v = body && body[key];
    if (typeof v !== 'string' || v.length > max) throw new ApiError(400, 'bad_request', 'Invalid ' + key + '.');
    return v;
  }

  // ---------- views (what is sent to screens) ----------
  const isPaid = (d) => d.kind === 'paid';

  function reportOf(ch, d) {
    return d.reportId ? ch.reports.find((r) => r.id === d.reportId) || null : null;
  }

  function reportView(r, forStreamer) {
    if (!r) return null;
    const v = { id: r.id, status: r.status, createdAt: r.createdAt, explanation: r.explanation || '', outcome: r.outcome || null };
    if (forStreamer) {
      v.note = r.note || '';
      v.viewerName = r.viewerName;
      v.reason = REPORT_REASON;
    }
    return v;
  }

  function dareView(ch, d, auth) {
    const mine = !!auth && d.viewerId === auth.opaqueId;
    return {
      id: d.id, kind: d.kind, title: d.title, text: d.text, bits: d.bits, status: d.status, label: LABELS[d.status] || d.status,
      viewerName: d.viewerName, mine, createdAt: d.createdAt, promisedAt: d.promisedAt || null, endsAt: d.endsAt || null,
      durationSec: d.durationSec, finishedAt: d.finishedAt || null, selfReported: !!d.selfReported,
      canReport: mine && isPaid(d) && d.status === 'promised' && !d.reportId,
      report: mine || (auth && isStreamer(auth)) ? reportView(reportOf(ch, d), auth && isStreamer(auth)) : null,
    };
  }

  function publicDare(d) {
    return { id: d.id, title: d.title, text: d.text, bits: d.bits, status: d.status, label: LABELS[d.status], viewerName: d.viewerName, endsAt: d.endsAt || null, durationSec: d.durationSec, promisedAt: d.promisedAt || null };
  }

  function statsOf(ch) {
    const real = ch.dares.filter(isPaid);
    return {
      completed: real.filter((d) => d.status === 'completed').length,
      notCompleted: real.filter((d) => d.status === 'not_completed').length,
      declined: real.filter((d) => d.status === 'declined').length,
      inProgress: real.filter((d) => d.status === 'promised').length,
      underReview: ch.reports.filter((r) => r.status === 'open' || r.status === 'explained').length,
    };
  }

  function recentFinished(ch, n) {
    return ch.dares
      .filter((d) => isPaid(d) && (d.status === 'completed' || d.status === 'not_completed'))
      .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
      .slice(0, n)
      .map((d) => ({ id: d.id, title: d.title, status: d.status, label: LABELS[d.status], viewerName: d.viewerName, finishedAt: d.finishedAt, selfReported: !!d.selfReported }));
  }

  /** The one dare the overlay shows: promised first, then waiting, then a fresh result. */
  function currentOf(ch) {
    const t = now();
    const promised = ch.dares.filter((d) => d.status === 'promised').sort((a, b) => a.promisedAt - b.promisedAt)[0];
    if (promised) return publicDare(promised);
    const waiting = ch.dares.filter((d) => d.status === 'waiting').sort((a, b) => a.createdAt - b.createdAt)[0];
    if (waiting) return publicDare(waiting);
    const done = ch.dares
      .filter((d) => (d.status === 'completed' || d.status === 'not_completed') && t - (d.finishedAt || 0) < RESULT_SHOW_MS)
      .sort((a, b) => b.finishedAt - a.finishedAt)[0];
    return done ? publicDare(done) : null;
  }

  function publicState(ch) {
    return { current: currentOf(ch), stats: statsOf(ch), serverTime: now() };
  }

  // ---------- viewer routes ----------
  async function viewerState(auth) {
    const ch = channelOf(auth);
    const mine = ch.dares.filter((d) => d.viewerId === auth.opaqueId).sort((a, b) => b.createdAt - a.createdAt).slice(0, 15).map((d) => dareView(ch, d, auth));
    return {
      role: auth.role,
      loggedIn: auth.loggedIn,
      settings: { freeMenuMode: ch.settings.freeMenuMode },
      menu: CATALOG.filter((d) => !ch.settings.disabled.includes(d.id)).map(publicView),
      mine,
      history: recentFinished(ch, 20),
      reportReason: REPORT_REASON,
      ...publicState(ch),
    };
  }

  function newDare(cat, kind, viewerId, viewerName) {
    return {
      id: id(), kind, title: cat.title, text: cat.objective, sku: cat.sku, bits: kind === 'paid' ? cat.bits : 0,
      durationSec: Math.max(5, Math.round(cat.durationSec * config.devTimerScale)),
      viewerId, viewerName, status: 'waiting', createdAt: now(), decidedAt: null, promisedAt: null, endsAt: null, finishedAt: null, reportId: null,
    };
  }

  async function receipt(auth, body) {
    limit('receipt:' + auth.channelId + ':' + auth.opaqueId, 20, 10 * 60 * 1000);
    const r = twitch.verifyBitsReceipt(str(body, 'receipt', 4096));
    if (auth.userId && r.userId !== auth.userId) throw new ApiError(400, 'invalid_receipt', 'That Bits receipt belongs to someone else.');
    const txs = store.tx();
    const prev = txs[r.transactionId];
    if (prev) {
      if (prev.channelId !== auth.channelId || prev.userId !== r.userId) throw new ApiError(409, 'receipt_used', 'That receipt was already used.');
      return { alreadyProcessed: true, message: 'Already received.' };
    }
    const cat = findBySku(r.sku);
    if (!cat) throw new ApiError(400, 'unknown_product', 'That product is not part of DARE ME.');
    if (r.bitsAmount !== null && r.bitsAmount !== cat.bits) throw new ApiError(400, 'amount_mismatch', 'The Bits amount did not match.');
    const ch = channelOf(auth);
    const name = await twitch.getDisplayName(r.userId);
    // The Bits are already used when this arrives, so a genuine receipt is never turned away.
    const dare = newDare(cat, 'paid', auth.opaqueId, name);
    ch.dares.push(dare);
    txs[r.transactionId] = { at: now(), channelId: auth.channelId, userId: r.userId, ref: dare.id };
    store.touch();
    return { message: 'Sent! The streamer decides whether to accept it.', dare: dareView(ch, dare, auth) };
  }

  async function sendFree(auth, body) {
    const ch = channelOf(auth);
    if (!ch.settings.freeMenuMode) throw new ApiError(403, 'closed', 'Test mode is off.');
    if (!auth.loggedIn) throw new ApiError(403, 'identity_required', 'Please log in to Twitch to send a dare.');
    limit('free:' + auth.channelId + ':' + auth.opaqueId, 20, 10 * 60 * 1000);
    const cat = findById(str(body, 'dareId', 60));
    if (!cat || ch.settings.disabled.includes(cat.id)) throw new ApiError(404, 'not_found', 'That dare is not on the menu.');
    if (ch.dares.filter((d) => d.viewerId === auth.opaqueId && d.kind === 'test' && d.status === 'waiting').length >= MAX_WAITING_TEST) {
      throw new ApiError(429, 'viewer_limit', 'You already have ' + MAX_WAITING_TEST + ' test dares waiting.');
    }
    const name = await twitch.getDisplayName(auth.userId);
    const dare = newDare(cat, 'test', auth.opaqueId, name);
    ch.dares.push(dare);
    store.touch();
    return { message: 'Sent! (test dare, no Bits used)', dare: dareView(ch, dare, auth) };
  }

  async function report(auth, body) {
    if (!auth.loggedIn) throw new ApiError(403, 'identity_required', 'Please log in to Twitch to report.');
    limit('report:' + auth.channelId + ':' + auth.opaqueId, 5, 10 * 60 * 1000);
    const ch = channelOf(auth);
    const dareId = str(body, 'dareId', 80);
    const d = ch.dares.find((x) => x.id === dareId);
    if (!d || d.viewerId !== auth.opaqueId || !isPaid(d)) throw new ApiError(404, 'not_found', 'Dare not found.');
    if (d.reportId) throw new ApiError(409, 'already_reported', 'You already reported this dare.');
    if (d.status !== 'promised') throw new ApiError(409, 'bad_state', 'Only an accepted dare that has not been finished can be reported.');
    if (now() < d.endsAt) throw new ApiError(409, 'too_early', 'You can report after the countdown ends.');
    const note = body.note === undefined ? '' : cleanText(str(body, 'note', 500), 200);
    const r = { id: id(), dareId: d.id, viewerId: auth.opaqueId, viewerName: d.viewerName, note, status: 'open', explanation: '', outcome: null, adminNote: '', createdAt: now(), explainedAt: null, resolvedAt: null };
    ch.reports.push(r);
    d.reportId = r.id;
    store.touch();
    return { message: 'Report sent. The streamer can explain, and the DARE ME team reviews it. Reports do not automatically return Bits.', dare: dareView(ch, d, auth) };
  }

  // ---------- streamer routes ----------
  async function streamerState(auth) {
    requireStreamer(auth);
    const ch = channelOf(auth);
    const list = (s) => ch.dares.filter((d) => d.status === s).sort((a, b) => a.createdAt - b.createdAt).map((d) => dareView(ch, d, auth));
    const reports = ch.reports
      .filter((r) => r.status === 'open' || r.status === 'explained')
      .map((r) => {
        const d = ch.dares.find((x) => x.id === r.dareId);
        return { ...reportView(r, true), dare: d ? { id: d.id, title: d.title, bits: d.bits, status: d.status } : null };
      });
    return {
      role: auth.role,
      settings: { freeMenuMode: ch.settings.freeMenuMode },
      catalog: CATALOG.map((d) => ({ ...publicView(d), disabled: ch.settings.disabled.includes(d.id) })),
      waiting: list('waiting'),
      promised: list('promised'),
      reports,
      history: recentFinished(ch, 20),
      hasOverlayKey: !!ch.overlayKey,
      ...publicState(ch),
    };
  }

  async function dareAction(auth, dareId, action) {
    requireStreamer(auth);
    limit('streamer:' + auth.channelId, 180, 60 * 1000);
    const ch = channelOf(auth);
    const d = ch.dares.find((x) => x.id === dareId);
    if (!d) throw new ApiError(404, 'not_found', 'Dare not found.');
    const t = now();
    const need = (status) => {
      if (d.status !== status) throw new ApiError(409, 'bad_state', 'That dare is already ' + (LABELS[d.status] || d.status).toLowerCase() + '.');
    };
    if (action === 'accept') {
      need('waiting');
      if (ch.dares.some((x) => x.status === 'promised')) throw new ApiError(409, 'busy', 'Finish your current dare first.');
      d.status = 'promised';
      d.decidedAt = t;
      d.promisedAt = t;
      d.endsAt = t + d.durationSec * 1000;
    } else if (action === 'decline') {
      need('waiting');
      d.status = 'declined';
      d.decidedAt = t;
    } else if (action === 'done') {
      need('promised');
      d.status = 'completed';
      d.finishedAt = t;
    } else if (action === 'cant') {
      need('promised');
      d.status = 'not_completed';
      d.selfReported = true;
      d.finishedAt = t;
    } else {
      throw new ApiError(404, 'not_found', 'Unknown action.');
    }
    store.touch();
    return { dare: dareView(ch, d, auth) };
  }

  async function explain(auth, reportId, body) {
    requireStreamer(auth);
    const ch = channelOf(auth);
    const r = ch.reports.find((x) => x.id === reportId);
    if (!r) throw new ApiError(404, 'not_found', 'Report not found.');
    if (r.status !== 'open' && r.status !== 'explained') throw new ApiError(409, 'bad_state', 'That report is already closed.');
    const text = cleanText(str(body, 'text', 1000), 300);
    if (text.length < 3) throw new ApiError(400, 'bad_request', 'Please write a short explanation.');
    r.explanation = text;
    r.status = 'explained';
    r.explainedAt = now();
    store.touch();
    return { message: 'Explanation saved.' };
  }

  async function updateSettings(auth, body) {
    requireStreamer(auth);
    const ch = channelOf(auth);
    const s = ch.settings;
    if (!body || typeof body !== 'object') throw new ApiError(400, 'bad_request', 'Invalid settings.');
    if (body.freeMenuMode !== undefined) {
      if (typeof body.freeMenuMode !== 'boolean') throw new ApiError(400, 'bad_request', 'Invalid freeMenuMode.');
      s.freeMenuMode = body.freeMenuMode;
    }
    if (body.toggleDare !== undefined) {
      const cat = findById(String(body.toggleDare));
      if (!cat) throw new ApiError(404, 'not_found', 'Unknown dare.');
      s.disabled = s.disabled.includes(cat.id) ? s.disabled.filter((x) => x !== cat.id) : [...s.disabled, cat.id];
    }
    store.touch();
    return { settings: { freeMenuMode: s.freeMenuMode } };
  }

  async function overlayKey(auth, body, req) {
    requireStreamer(auth);
    limit('okey:' + auth.channelId, 20, 60 * 1000);
    const ch = channelOf(auth);
    if (!ch.overlayKey || (body && body.rotate === true)) {
      ch.overlayKey = crypto.randomBytes(24).toString('base64url');
      store.touch();
    }
    return { key: ch.overlayKey, url: apiBase(req) + '/extension/overlay.html?key=' + ch.overlayKey };
  }

  // ---------- routing (login required) ----------
  const routes = [];
  const add = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

  add('GET', '/api/state', (a) => viewerState(a));
  add('GET', '/api/public', (a) => publicState(channelOf(a)));
  add('POST', '/api/bits/receipt', (a, b) => receipt(a, b));
  add('POST', '/api/dare/free', (a, b) => sendFree(a, b));
  add('POST', '/api/report', (a, b) => report(a, b));
  add('GET', '/api/streamer/state', (a) => streamerState(a));
  add('POST', '/api/streamer/dare/:id/:action', (a, b, p) => dareAction(a, p.id, p.action));
  add('POST', '/api/streamer/report/:id/explain', (a, b, p) => explain(a, p.id, b));
  add('POST', '/api/streamer/settings', (a, b) => updateSettings(a, b));
  add('POST', '/api/streamer/overlay-key', (a, b, p, req) => overlayKey(a, b, req));

  // ---------- admin (own key, not Twitch) ----------
  function adminAuth(req) {
    if (!config.adminKey) throw new ApiError(404, 'not_found', 'Not found.');
    limit('adminfail:' + clientIp(req), 10, 60 * 1000);
    const given = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(config.adminKey).digest();
    if (!crypto.timingSafeEqual(a, b)) throw new ApiError(401, 'bad_admin_key', 'Wrong admin key.');
    hits.delete('adminfail:' + clientIp(req));
  }

  function adminReports(status) {
    const out = [];
    for (const [channelId, ch] of Object.entries(store.channels())) {
      for (const r of ch.reports) {
        if (status === 'open' ? !(r.status === 'open' || r.status === 'explained') : r.status === 'open' || r.status === 'explained') continue;
        const d = ch.dares.find((x) => x.id === r.dareId);
        out.push({
          id: r.id, channelId, status: r.status, createdAt: r.createdAt, viewerName: r.viewerName, reason: REPORT_REASON, note: r.note,
          explanation: r.explanation, outcome: r.outcome, adminNote: r.adminNote, resolvedAt: r.resolvedAt,
          dare: d ? { id: d.id, title: d.title, bits: d.bits, status: d.status, promisedAt: d.promisedAt, endsAt: d.endsAt, finishedAt: d.finishedAt } : null,
        });
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  async function adminResolve(reportId, body) {
    for (const ch of Object.values(store.channels())) {
      const r = ch.reports.find((x) => x.id === reportId);
      if (!r) continue;
      if (r.status !== 'open' && r.status !== 'explained') throw new ApiError(409, 'bad_state', 'That report is already closed.');
      const outcome = body && body.outcome;
      if (outcome !== 'not_completed' && outcome !== 'completed') throw new ApiError(400, 'bad_request', 'Outcome must be completed or not_completed.');
      const d = ch.dares.find((x) => x.id === r.dareId);
      if (!d) throw new ApiError(404, 'not_found', 'Dare not found.');
      r.status = outcome === 'not_completed' ? 'confirmed' : 'dismissed';
      r.outcome = outcome;
      r.adminNote = cleanText(body.note === undefined ? '' : str(body, 'note', 1000), 300);
      r.resolvedAt = now();
      if (d.status === 'promised' || d.status === 'completed' || d.status === 'not_completed') {
        d.status = outcome;
        d.finishedAt = d.finishedAt && d.status === outcome ? d.finishedAt : now();
      }
      store.touch();
      return { ok: true, report: { id: r.id, status: r.status, outcome: r.outcome } };
    }
    throw new ApiError(404, 'not_found', 'Report not found.');
  }

  // ---------- http plumbing ----------
  function clientIp(req) {
    const fwd = config.trustProxy && req.headers['x-forwarded-for'];
    return (fwd ? String(fwd).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
  }

  function allowedOrigin(origin) {
    if (!origin) return null;
    if (config.devHarness) return origin;
    if (config.clientId && origin === 'https://' + config.clientId + '.ext-twitch.tv') return origin;
    if (config.allowedOrigins.includes(origin)) return origin;
    return null;
  }

  function send(res, status, obj, extra) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(extra || {}) });
    res.end(JSON.stringify(obj));
  }

  function readJson(req, max) {
    return new Promise((resolve, reject) => {
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return reject(new ApiError(415, 'bad_content_type', 'Send JSON.'));
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) {
          if (size - c.length <= max) reject(new ApiError(413, 'too_large', 'That request is too large.', { connection: 'close' }));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          resolve(v && typeof v === 'object' ? v : {});
        } catch (e) {
          reject(new ApiError(400, 'bad_json', 'That was not valid JSON.'));
        }
      });
      req.on('error', () => reject(new ApiError(400, 'bad_request', 'Request failed.')));
    });
  }

  function serveFile(res, file, transform) {
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, { error: 'not_found', message: 'Not found.' });
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'frame-ancestors https://www.twitch.tv https://dashboard.twitch.tv https://supervisor.ext-twitch.tv https://*.ext-twitch.tv',
      });
      res.end(transform ? transform(data) : data);
    });
  }

  function apiBase(req) {
    if (config.publicUrl) return config.publicUrl;
    const host = req.headers['x-forwarded-host'] || req.headers.host || '';
    const proto = req.headers['x-forwarded-proto'] || (config.devHarness ? 'http' : 'https');
    return proto + '://' + host;
  }

  function zipFiles(base) {
    const files = TWITCH_FILES.map((n) => ({ name: n, data: fs.readFileSync(path.join(EXT_DIR, n)) }));
    files.push({ name: 'settings.js', data: Buffer.from('window.CL_SETTINGS = ' + JSON.stringify({ apiBase: base }) + ';\n') });
    return files;
  }

  function devToken(url) {
    const q = url.searchParams;
    const user = (q.get('user') || '1001').replace(/\D/g, '').slice(0, 12) || '1001';
    const role = ['viewer', 'broadcaster', 'moderator'].includes(q.get('role')) ? q.get('role') : 'viewer';
    const channel = (q.get('channel') || '9999').replace(/\D/g, '').slice(0, 12) || '9999';
    const anon = q.get('anon') === '1';
    const payload = { exp: Math.floor(now() / 1000) + 3600, channel_id: channel, opaque_user_id: (anon ? 'A' : 'U') + user, role };
    if (!anon && q.get('linked') !== '0') payload.user_id = user;
    return signHs256(payload, config.secretKeys[0]);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const allow = allowedOrigin(req.headers.origin);
    const cors = allow ? { 'access-control-allow-origin': allow, vary: 'Origin' } : { vary: 'Origin' };

    try {
      if (req.method === 'OPTIONS') {
        if (!allow) return send(res, 403, { error: 'origin_not_allowed', message: 'Origin not allowed.' });
        res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'authorization,content-type', 'access-control-max-age': '600' });
        return res.end();
      }

      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('DARE ME server is running.\n' + (config.devHarness ? 'Test mode is ON: open /dev/\n' : '') + 'Hosted Test zip: /extension.zip\n');
      }

      if (req.method === 'GET' && url.pathname === '/extension.zip') {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="dareme-hosted-test.zip"', 'cache-control': 'no-store' });
        return res.end(makeZip(zipFiles(apiBase(req))));
      }

      if (req.method === 'GET' && url.pathname.startsWith('/extension/')) {
        const name = path.basename(url.pathname);
        if (!STATIC_OK.has(name)) return send(res, 404, { error: 'not_found', message: 'Not found.' });
        if (name === 'settings.js') {
          res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
          return res.end('window.CL_SETTINGS = ' + JSON.stringify({ apiBase: '' }) + ';\n');
        }
        return serveFile(res, path.join(EXT_DIR, name));
      }

      if (config.devHarness && url.pathname.startsWith('/dev')) {
        if (url.pathname === '/dev/token') return send(res, 200, { token: devToken(url) });
        if (url.pathname === '/dev/receipt') {
          const sku = url.searchParams.get('sku') || '';
          const cat = findBySku(sku);
          const user = (url.searchParams.get('user') || '1001').replace(/\D/g, '');
          const payload = { topic: 'bits_transaction_receipt', exp: Math.floor(now() / 1000) + 3600, data: { transactionId: 'dev-' + crypto.randomUUID(), time: new Date(now()).toISOString(), userId: user, product: { sku, displayName: sku, cost: { amount: cat ? cat.bits : 1, type: 'bits' }, inDevelopment: true } } };
          return send(res, 200, { transactionReceipt: signHs256(payload, config.secretKeys[0]) });
        }
        if (url.pathname === '/dev/twitch-ext.js') return serveFile(res, path.join(DEV_DIR, 'twitch-ext.js'));
        if (url.pathname === '/dev/' || url.pathname === '/dev') return serveFile(res, path.join(DEV_DIR, 'index.html'));
        const m = url.pathname.match(/^\/dev\/(viewer|component|mobile|video_overlay|live_config|config)\.html$/);
        if (m) {
          return serveFile(res, path.join(EXT_DIR, m[1] + '.html'), (data) =>
            Buffer.from(
              String(data)
                .replace(/https:\/\/extension-files\.twitch\.tv\/helper\/v1\/twitch-ext\.min\.js/, '/dev/twitch-ext.js')
                .replace(/(href|src)="(styles\.css|settings\.js|app\.js|overlay\.js|overlay\.css)"/g, '$1="/extension/$2"')
            )
          );
        }
        return send(res, 404, { error: 'not_found', message: 'Not found.' });
      }

      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not_found', message: 'Not found.' }, cors);

      // OBS overlay data: protected by the secret key in the link, read-only and public-safe.
      if (req.method === 'GET' && url.pathname === '/api/overlay') {
        limit('overlay:' + clientIp(req), 120, 60 * 1000);
        const key = url.searchParams.get('key') || '';
        const ch = key.length >= 20 ? Object.values(store.channels()).find((c) => c.overlayKey === key) : null;
        if (!ch) throw new ApiError(404, 'not_found', 'Overlay link not found.');
        return send(res, 200, publicState(ch), { 'access-control-allow-origin': '*' });
      }

      if (url.pathname.startsWith('/api/admin/')) {
        adminAuth(req);
        if (req.method === 'GET' && url.pathname === '/api/admin/reports') return send(res, 200, { reports: adminReports(url.searchParams.get('status') === 'closed' ? 'closed' : 'open') });
        const m = url.pathname.match(/^\/api\/admin\/report\/([^/]+)\/resolve$/);
        if (req.method === 'POST' && m) return send(res, 200, await adminResolve(m[1], await readJson(req, 4096)));
        throw new ApiError(404, 'not_found', 'Not found.');
      }

      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) return send(res, 404, { error: 'not_found', message: 'Not found.' }, cors);

      limit('ip:' + clientIp(req), 300, 60 * 1000);
      const header = String(req.headers.authorization || '');
      if (!header.startsWith('Bearer ')) throw new ApiError(401, 'missing_token', 'Please open DARE ME from Twitch.');
      let auth;
      try {
        auth = twitch.verifyClientToken(header.slice(7).trim());
      } catch (err) {
        limit('badtoken:' + clientIp(req), 30, 60 * 1000);
        throw err;
      }
      if (route.method === 'GET') limit('read:' + auth.channelId + ':' + auth.opaqueId, 120, 60 * 1000);

      const params = url.pathname.match(route.re).groups || {};
      const body = req.method === 'POST' ? await readJson(req, 4096) : {};
      return send(res, 200, await route.handler(auth, body, params, req), cors);
    } catch (err) {
      if (err instanceof ApiError) return send(res, err.status, { error: err.code, message: err.message }, { ...cors, ...err.headers });
      // eslint-disable-next-line no-console
      console.error('[server] unexpected error:', err && err.stack ? err.stack : err);
      return send(res, 500, { error: 'server_error', message: 'Something went wrong on our side.' }, cors);
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res);
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  return { server, handle, close: () => {} };
}

module.exports = { createApp, TWITCH_FILES };
