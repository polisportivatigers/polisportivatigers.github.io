/* QUINTO · postino delle notifiche (Cloudflare Worker, piano gratuito).
   Tiene l'elenco dei telefoni iscritti, consegna le notifiche (Web Push con chiavi VAPID),
   raccoglie risposte alle presenze e voti MVP, e ogni 15 minuti manda i promemoria delle partite.
   Segreti (impostati su Cloudflare, mai nel codice): VAPID_PRIVATE (JWK). Variabili: VAPID_PUBLIC, FB_KEY, FB_PROJECT, STAFF_EMAIL, SITE. */

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; a.forEach((x) => { o.set(x, i); i += x.length; }); return o; };
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s))).slice(0, 32);

/* ---------- Web Push: cifratura aes128gcm (RFC 8291) e firma VAPID (RFC 8292) ---------- */
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function encryptPayload(sub, text) {
  const uaPub = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
const jwtCache = new Map();
async function vapidHeader(env, endpoint) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000);
  const hit = jwtCache.get(aud); if (hit && hit.exp - now > 3600) return hit.h;
  const exp = now + 12 * 3600;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp, sub: env.SITE || 'https://polisportivatigers.github.io' })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  const h = `vapid t=${head}.${body}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
  jwtCache.set(aud, { exp, h }); return h;
}
async function pushOne(env, sub, msg) {
  const body = await encryptPayload(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: { Authorization: await vapidHeader(env, sub.endpoint), TTL: String(msg.ttl || 6 * 3600), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' } });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE id=?').bind(sub.id).run();
  return r.status;
}
/* consegna a un gruppo; "key" evita doppioni (due telefoni dello staff, nuovi tentativi) */
async function deliver(env, msg, to, key) {
  if (key) { const r = await env.DB.prepare('INSERT OR IGNORE INTO sent(key,at) VALUES(?,?)').bind(key, Date.now()).run(); if (!r.meta.changes) return { skipped: true }; }
  let q = 'SELECT * FROM subs', args = [];
  if (to === 'players') q += " WHERE player<>''";
  else if (to && to.bettors) q += ' WHERE id IN (SELECT id FROM wallets)';
  else if (Array.isArray(to)) { if (!to.length) return { sent: 0 }; q += ' WHERE player IN (' + to.map(() => '?').join(',') + ')'; args = to; }
  const { results } = await env.DB.prepare(q).bind(...args).all();
  const out = await Promise.allSettled(results.map((s) => pushOne(env, s, msg)));
  return { sent: out.filter((o) => o.status === 'fulfilled' && o.value < 300).length, total: results.length };
}

/* ---------- staff: si verifica il login Firebase dell'utente MISTER ---------- */
const staffCache = new Map();
async function isStaff(env, req) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer /, ''); if (!t) return false;
  if (env.TEST_TOKEN && t === env.TEST_TOKEN) return true; // solo per le prove in locale, mai impostato su Cloudflare
  const c = staffCache.get(t); if (c && c > Date.now()) return true;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + env.FB_KEY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: t }) });
  if (!r.ok) return false;
  const j = await r.json(); const u = j.users && j.users[0];
  const ok = !!(u && u.email === env.STAFF_EMAIL);
  if (ok) staffCache.set(t, Date.now() + 30 * 60000);
  return ok;
}

/* ---------- promemoria partite: dati pubblici di Firestore ---------- */
const fv = (v) => v == null ? null : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? +v.integerValue : 'doubleValue' in v ? v.doubleValue : 'nullValue' in v ? null : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fv(x)])) : undefined;
async function matches(env) {
  const out = []; let page = '';
  do {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FB_PROJECT}/databases/(default)/documents/matches?pageSize=300&key=${env.FB_KEY}` + (page ? '&pageToken=' + page : ''));
    if (!r.ok) break; const j = await r.json();
    (j.documents || []).forEach((d) => { const f = d.fields || {}; out.push({ id: d.name.split('/').pop(), date: fv(f.date), time: fv(f.time), opponent: fv(f.opponent), venue: fv(f.venue), home: fv(f.home), status: fv(f.status), our: fv(f.ourScore), their: fv(f.theirScore), code: fv(f.sourceCode), round: fv(f.round), phase: fv(f.phase) }); });
    page = j.nextPageToken || '';
  } while (page);
  return out;
}
// ora italiana → istante UTC (gestisce ora legale)
function romeTime(date, time) {
  const guess = new Date(`${date}T${time || '21:00'}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess).map((x) => [x.type, x.value]));
  const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return guess.getTime() - (shown - guess.getTime());
}
const romeHour = (ms) => +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hourCycle: 'h23', hour: '2-digit' }).format(ms);
const GG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
async function reminders(env) {
  const now = Date.now(), H = 3600000;
  const cfg = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FB_PROJECT}/databases/(default)/documents/club/pushcfg?key=${env.FB_KEY}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (cfg && cfg.fields && fv(cfg.fields.reminders) === false) return;
  for (const m of await matches(env)) {
    if (m.status !== 'scheduled' || !m.date) continue;
    const at = romeTime(m.date, m.time); if (at < now || at - now > 36 * H) continue;
    const title = m.home ? `Tigers – ${m.opponent}` : `${m.opponent} – Tigers`;
    const where = m.venue ? ' · ' + m.venue.split(' - ')[0] : '';
    const url = '#partita~' + m.id;
    if (at - now <= 2 * H + 10 * 60000) await deliver(env, { t: 'Tra 2 ore si gioca', b: `${title} · ore ${m.time || ''}${where}`, u: url, tag: 'prom-' + m.id }, 'all', `prom2:${m.id}:${m.date}${m.time}`);
    else if (at - now <= 30 * H && romeHour(now) >= 18) await deliver(env, { t: 'Domani si gioca', b: `${title} · ${GG[new Date(m.date + 'T12:00:00Z').getUTCDay()]} ore ${m.time || ''}${where}`, u: url, tag: 'prom-' + m.id }, 'all', `prom1:${m.id}:${m.date}${m.time}`);
  }
}
/* chiusura votazione MVP: annuncia il vincitore */
async function closePolls(env) {
  const { results } = await env.DB.prepare('SELECT * FROM polls WHERE closes<=? AND announced=0').bind(Date.now()).all();
  for (const p of results) {
    const t = await tally(env, p.match), c = JSON.parse(p.candidates);
    const best = t.sort((a, b) => b.n - a.n)[0];
    const win = best && c.find((x) => x.id === best.player);
    await env.DB.prepare('UPDATE polls SET announced=1, winner=? WHERE match=?').bind(win ? win.id : '', p.match).run();
    if (win) await deliver(env, { t: '🏆 MVP: ' + win.name, b: `Votato dai tifosi come migliore in campo${p.title ? ' · ' + p.title : ''}. Complimenti!`, u: '#mvp' }, 'all', 'mvpwin:' + p.match);
  }
}
async function tally(env, match) { const { results } = await env.DB.prepare('SELECT player, COUNT(*) n FROM votes WHERE match=? GROUP BY player').bind(match).all(); return results; }

/* ---------- minigioco: classifiche ---------- */
const GAME_SH = ['albergo', 'ardito', 'ascia', 'balducci', 'carafa', 'collini', 'coppola', 'danieletti', 'gnarra', 'manitto', 'merlini', 'moroni', 'zacchetti'], GAME_GK = ['adamoli', 'napolitano'];
// inizio della settimana (lunedì 00:00) o dell'anno, in ora italiana
function romeStart(now, kind) {
  const d = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'Europe/Rome', hourCycle: 'h23' }) + ' UTC'), off = Math.round((d.getTime() - now) / 60000) * 60000;
  const st = kind === 'w' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7) : Date.UTC(d.getUTCFullYear(), 0, 1);
  return st - off;
}
async function gameRank(env) {
  const now = Date.now(), out = {};
  for (const [k, from] of [['week', romeStart(now, 'w')], ['year', romeStart(now, 'y')]]) {
    const a = await env.DB.prepare('SELECT shooter id, SUM(goals) g, MAX(goals) best, COUNT(*) n FROM games WHERE at>=? GROUP BY shooter').bind(from).all();
    const b = await env.DB.prepare('SELECT keeper id, SUM(10-goals) p, COUNT(*) n FROM games WHERE at>=? GROUP BY keeper').bind(from).all();
    out[k] = { from, sh: a.results, gk: b.results };
  }
  return out;
}

/* ---------- richieste dall'app ---------- */
/* ---------- QUINTO BET: scommesse per gioco con crediti finti ----------
   Si gioca solo con le notifiche attive: il portafoglio è legato all'iscrizione del telefono (subs.id).
   Quote calcolate dalla classifica CSI (gol fatti e subiti a partita, modello di Poisson), bloccate al momento della giocata.
   Ogni domenica +5 crediti a tutti; le giocate si pagano quando la partita ha il risultato. Niente soldi veri, mai. */
const BET = { start: 5, weekly: 5, maxStake: 50, margin: 1.08 };
const RANK_MS = 60000; let csiCache = null;
async function csiData(env) {
  if (csiCache && csiCache.t > Date.now() - RANK_MS) return csiCache.d;
  const d = await fetch(env.SITE.replace(/\/$/, '') + '/csi.json', { cf: { cacheTtl: 300 } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  csiCache = { t: Date.now(), d }; return d;
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function teamRow(rows, name) { const n = norm(name); return rows.find((r) => norm(r.name) === n) || rows.find((r) => norm(r.name).includes(n) || n.includes(norm(r.name))) || null; }
const pois = (l, k) => { let f = 1; for (let i = 2; i <= k; i++) f *= i; return Math.exp(-l) * Math.pow(l, k) / f; };
const odd = (p, m = BET.margin) => Math.max(1.1, Math.min(25, Math.round((1 / Math.max(p, 0.01) / m) * 20) / 20));
/* m = { homeTeam, awayTeam, tigersHome? }: quote per qualsiasi partita del girone */
function marketsFor(m, rows) {
  const h = teamRow(rows, m.homeTeam), a = teamRow(rows, m.awayTeam);
  const per = (r, k, d) => (r && r.played ? r[k] / r.played : d);
  const avgGf = rows.length ? rows.reduce((s, r) => s + (r.played ? r.gf / r.played : 0), 0) / rows.length : 4;
  let lh = (per(h, 'gf', avgGf) + per(a, 'ga', avgGf)) / 2 * 1.08, la = (per(a, 'gf', avgGf) + per(h, 'ga', avgGf)) / 2;
  lh = Math.max(0.6, Math.min(12, lh)); la = Math.max(0.6, Math.min(12, la));
  let p1 = 0, px = 0, p2 = 0; const grid = [];
  for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) { const p = pois(lh, x) * pois(la, y); if (x > y) p1 += p; else if (x === y) px += p; else p2 += p; grid.push([x, y, p]); }
  const line = Math.max(2.5, Math.round(lh + la) - 0.5); let over = 0; grid.forEach(([x, y, p]) => { if (x + y > line) over += p; });
  const exact = grid.filter(([x, y]) => x <= 9 && y <= 9).sort((u, v) => v[2] - u[2]).slice(0, 9).map(([x, y, p]) => ({ pick: x + '-' + y, label: x + '–' + y, odds: odd(p, 1.25) }));
  const win = (t) => (isUs(t) ? 'Vincono i Tigers' : 'Vince ' + shortName(t));
  return [
    { id: '1x2', title: 'Esito finale', picks: [{ pick: '1', label: win(m.homeTeam), odds: odd(p1) }, { pick: 'X', label: 'Pareggio', odds: odd(px) }, { pick: '2', label: win(m.awayTeam), odds: odd(p2) }] },
    { id: 'ou', title: 'Gol totali', line, picks: [{ pick: 'O', label: 'Più di ' + String(line).replace('.', ','), odds: odd(over) }, { pick: 'U', label: 'Meno di ' + String(line).replace('.', ','), odds: odd(1 - over) }] },
    { id: 'cs', title: 'Risultato esatto', picks: exact },
  ];
}
const isUs = (t) => /tigers/i.test(t || '');
const shortName = (t) => (isUs(t) ? 'Tigers' : String(t || '').replace(/\s+(A\.?S\.?D\.?|S\.?S\.?D\.?)$/i, '').trim());
const giornata = (code) => { const n = +String(code || '').replace(/^\D*\d*[A-Z]/, ''); return n ? Math.ceil(n / 6) : 0; };
/* tutte le partite del girone: calendario CSI (con i nomi delle squadre, se la lettura li ha) + le nostre dall'app (orari aggiornati, partite annullate) */
async function fixtures(env) {
  const csi = await csiData(env), ms = await matches(env), out = {};
  const sc = (csi && csi.scores) || {}, teams = (csi && csi.teams) || {};
  for (const [code, t] of Object.entries(teams)) {
    if (!t || !t[0] || !t[1]) continue; const s = sc[code] || [];
    out['csi-' + code] = { id: 'csi-' + code, code, giornata: giornata(code), date: s[2] || t[2], time: s[3] || t[3], homeTeam: t[0], awayTeam: t[1], score: s[0] != null ? [s[0], s[1]] : null, status: s[0] != null ? 'played' : 'scheduled' };
  }
  for (const m of ms) {
    if (m.phase === 'Amichevole' || !m.date) continue;
    const id = m.code ? 'csi-' + m.code : m.id, prev = out[id] || {};
    const us = 'Tigers', homeTeam = m.home ? us : m.opponent, awayTeam = m.home ? m.opponent : us;
    let score = prev.score || null;
    if (m.status === 'played' && m.our != null && m.their != null) score = m.home ? [m.our, m.their] : [m.their, m.our];
    else if (!score && m.code && sc[m.code] && sc[m.code][0] != null) score = [sc[m.code][0], sc[m.code][1]];
    out[id] = { ...prev, id, ref: m.id, code: m.code, giornata: giornata(m.code) || prev.giornata || 0, date: m.date, time: m.time, homeTeam: prev.homeTeam && isUs(prev.homeTeam) === !!m.home ? prev.homeTeam : homeTeam, awayTeam: prev.awayTeam && isUs(prev.awayTeam) === !m.home ? prev.awayTeam : awayTeam, status: m.status === 'cancelled' ? 'cancelled' : score ? 'played' : m.status, score, tigers: true };
  }
  return Object.values(out).map((f) => ({ ...f, tigers: f.tigers || isUs(f.homeTeam) || isUs(f.awayTeam), at: romeTime(f.date, f.time) }));
}
async function betBoard(env) {
  const csi = await csiData(env), rows = (csi && csi.standings) || [], now = Date.now();
  const list = (await fixtures(env)).filter((f) => f.status === 'scheduled' && f.date && f.at > now).sort((a, b) => a.giornata - b.giornata || a.at - b.at);
  return list.map((f) => ({ id: f.id, date: f.date, time: f.time, giornata: f.giornata, homeTeam: f.homeTeam, awayTeam: f.awayTeam, tigers: !!f.tigers, closes: f.at, markets: marketsFor(f, rows) }));
}
/* risultato in ordine casa–ospiti; le giocate fatte prima del girone completo usavano W/D/L dal punto di vista dei Tigers */
const betWins = (b, f, [x, y]) => {
  if (b.market === '1x2') { if (/^[WDL]$/.test(b.pick)) { const [us, them] = isUs(f.homeTeam) ? [x, y] : [y, x]; return b.pick === (us > them ? 'W' : us === them ? 'D' : 'L'); } return b.pick === (x > y ? '1' : x === y ? 'X' : '2'); }
  if (b.market === 'ou') return b.pick === 'O' ? x + y > b.line : x + y < b.line;
  if (b.market === 'cs') return b.pick === x + '-' + y;
  return false;
};
async function settleBets(env) {
  const { results: open } = await env.DB.prepare("SELECT * FROM bets WHERE status='open'").all(); if (!open.length) return;
  const byId = Object.fromEntries((await fixtures(env)).map((f) => [f.id, f]));
  const paid = {};
  for (const b of open) {
    const f = byId[b.match]; if (!f) continue;
    if (f.status === 'cancelled') { await env.DB.batch([env.DB.prepare("UPDATE bets SET status='void',payout=stake,settled=? WHERE id=?").bind(Date.now(), b.id), env.DB.prepare('UPDATE wallets SET credits=credits+? WHERE id=?').bind(b.stake, b.wallet)]); continue; }
    if (!f.score) continue;
    const win = betWins(b, f, f.score), pay = win ? Math.floor(b.stake * b.odds) : 0;
    await env.DB.batch([env.DB.prepare('UPDATE bets SET status=?,payout=?,settled=?,result=? WHERE id=?').bind(win ? 'won' : 'lost', pay, Date.now(), f.score[0] + '-' + f.score[1], b.id),
      env.DB.prepare('UPDATE wallets SET credits=credits+?,won=won+?,lost=lost+? WHERE id=?').bind(pay, win ? 1 : 0, win ? 0 : 1, b.wallet)]);
    if (win) paid[b.wallet] = (paid[b.wallet] || 0) + pay;
  }
  for (const [w, c] of Object.entries(paid)) { const s = await env.DB.prepare('SELECT * FROM subs WHERE id=?').bind(w).first(); if (s) await pushOne(env, s, { t: 'Giocata vincente!', b: `+${c} crediti su Quinto Bet`, u: '#scommesse', tag: 'bet-' + w }).catch(() => {}); }
}
const romeDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const romeWeekday = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', weekday: 'short' }).format(ms);
async function weeklyBonus(env) {
  const now = Date.now(); if (romeWeekday(now) !== 'Sun') return;
  const day = romeDay(now);
  const r = await env.DB.prepare('UPDATE wallets SET credits=credits+?, bonus_day=? WHERE bonus_day IS NULL OR bonus_day<>?').bind(BET.weekly, day, day).run();
  if (r.meta.changes) await deliver(env, { t: 'Quinto Bet', b: `È domenica: +${BET.weekly} crediti per le tue giocate`, u: '#scommesse', tag: 'bet-bonus' }, { bettors: true }, 'betbonus:' + day).catch(() => {});
}
async function betRank(env) { const { results } = await env.DB.prepare('SELECT name, credits, won, lost FROM wallets ORDER BY credits DESC, won DESC, created ASC LIMIT 30').all(); return results; }

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Max-Age': '86400' };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const str = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : '';

async function handle(req, env) {
  const u = new URL(req.url), p = u.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  /* minigioco "Aiutaci a segnare": una serie da 10 tiri e le classifiche (settimana da lunedì, anno solare, ora italiana) */
  if (p === '/game' && req.method === 'POST') {
    const sh = str(body.sh, 20), gk = str(body.gk, 20), g = body.g, dev = str(body.dev, 40);
    if (!GAME_SH.includes(sh) || !GAME_GK.includes(gk) || !Number.isInteger(g) || g < 0 || g > 10 || dev.length < 10) return J({ error: 'serie non valida' }, 400);
    const last = await env.DB.prepare('SELECT MAX(at) t FROM games WHERE dev=?').bind(dev).first();
    if (last && last.t && Date.now() - last.t < 20000) return J({ error: 'troppo presto' }, 429);
    await env.DB.prepare('INSERT INTO games(shooter,keeper,goals,dev,at) VALUES(?,?,?,?,?)').bind(sh, gk, g, dev, Date.now()).run();
    return J({ ok: true, rank: await gameRank(env) });
  }
  if (p === '/game/rank') return J({ rank: await gameRank(env) });
  /* Quinto Bet */
  if (p === '/bet/board' && req.method === 'GET') return J({ matches: await betBoard(env), rank: await betRank(env), weekly: BET.weekly });
  if (p.startsWith('/bet/') && req.method === 'POST') {
    const id = await sha(str(body.endpoint, 1000));
    const sub = await env.DB.prepare('SELECT * FROM subs WHERE id=?').bind(id).first();
    if (!sub) return J({ error: 'Attiva le notifiche per giocare' }, 403);
    let w = await env.DB.prepare('SELECT * FROM wallets WHERE id=?').bind(id).first();
    if (p === '/bet/join') {
      const name = str(body.name, 24).trim().replace(/\s+/g, ' ');
      if (!w) {
        if (name.length < 2) return J({ error: 'Scegli un nome di almeno 2 lettere' }, 400);
        const dup = await env.DB.prepare('SELECT 1 FROM wallets WHERE lower(name)=lower(?)').bind(name).first();
        if (dup) return J({ error: 'Questo nome è già in uso' }, 409);
        await env.DB.prepare('INSERT INTO wallets(id,name,player,credits,created,bonus_day,won,lost) VALUES(?,?,?,?,?,?,0,0)').bind(id, name, sub.player || '', BET.start, Date.now(), romeWeekday(Date.now()) === 'Sun' ? romeDay(Date.now()) : null).run();
        w = await env.DB.prepare('SELECT * FROM wallets WHERE id=?').bind(id).first();
      }
    }
    if (!w) return J({ wallet: null });
    if (p === '/bet/place') {
      const board = await betBoard(env), m = board.find((x) => x.id === str(body.match, 80));
      if (!m || m.closes <= Date.now()) return J({ error: 'Giocate chiuse per questa partita' }, 400);
      const mk = m.markets.find((x) => x.id === body.market), pk = mk && mk.picks.find((x) => x.pick === body.pick);
      const stake = body.stake;
      if (!pk) return J({ error: 'Scelta non valida' }, 400);
      if (!Number.isInteger(stake) || stake < 1 || stake > BET.maxStake) return J({ error: `Puntata da 1 a ${BET.maxStake} crediti` }, 400);
      const r = await env.DB.prepare('UPDATE wallets SET credits=credits-? WHERE id=? AND credits>=?').bind(stake, id, stake).run();
      if (!r.meta.changes) return J({ error: 'Crediti insufficienti' }, 400);
      const title = shortName(m.homeTeam) + ' – ' + shortName(m.awayTeam);
      await env.DB.prepare('INSERT INTO bets(wallet,match,title,market,pick,label,line,stake,odds,status,payout,at) VALUES(?,?,?,?,?,?,?,?,?,?,0,?)').bind(id, m.id, title, mk.id, pk.pick, mk.title + ': ' + pk.label, mk.line || null, stake, pk.odds, 'open', Date.now()).run();
      w = await env.DB.prepare('SELECT * FROM wallets WHERE id=?').bind(id).first();
    }
    const { results: bets } = await env.DB.prepare('SELECT match,title,label,stake,odds,status,payout,result,at FROM bets WHERE wallet=? ORDER BY at DESC LIMIT 30').bind(id).all();
    return J({ wallet: { name: w.name, credits: w.credits, won: w.won, lost: w.lost }, bets });
  }
  if (p === '/sub' && req.method === 'POST') {
    const s = body.sub || {}, k = s.keys || {};
    if (!(/^https:\/\//.test(s.endpoint || '') || (env.TEST_TOKEN && /^http:\/\/localhost:/.test(s.endpoint || ''))) || !k.p256dh || !k.auth) return J({ error: 'iscrizione non valida' }, 400);
    const id = await sha(s.endpoint);
    await env.DB.prepare('INSERT INTO subs(id,endpoint,p256dh,auth,player,created) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, player=excluded.player')
      .bind(id, s.endpoint, str(k.p256dh), str(k.auth), str(body.player, 60), Date.now()).run();
    return J({ ok: true, id });
  }
  if (p === '/unsub' && req.method === 'POST') { await env.DB.prepare('DELETE FROM subs WHERE id=?').bind(await sha(str(body.endpoint, 1000))).run(); return J({ ok: true }); }
  if (p === '/presence' && req.method === 'POST') {
    const id = await sha(str(body.endpoint, 1000));
    const s = await env.DB.prepare('SELECT player FROM subs WHERE id=?').bind(id).first();
    if (!s || !s.player || !['yes', 'no'].includes(body.answer)) return J({ error: 'giocatore non riconosciuto' }, 400);
    await env.DB.prepare('INSERT INTO presence(match,player,answer,at) VALUES(?,?,?,?) ON CONFLICT(match,player) DO UPDATE SET answer=excluded.answer, at=excluded.at').bind(str(body.match, 80), s.player, body.answer, Date.now()).run();
    return J({ ok: true });
  }
  if (p === '/vote' && req.method === 'POST') {
    const poll = await env.DB.prepare('SELECT * FROM polls WHERE match=?').bind(str(body.match, 80)).first();
    if (!poll || poll.closes < Date.now()) return J({ error: 'votazione chiusa' }, 400);
    if (!JSON.parse(poll.candidates).some((c) => c.id === body.player)) return J({ error: 'giocatore non valido' }, 400);
    const voter = str(body.voter, 80); if (voter.length < 10) return J({ error: 'voto non valido' }, 400);
    await env.DB.prepare('INSERT INTO votes(match,voter,player,at) VALUES(?,?,?,?) ON CONFLICT(match,voter) DO UPDATE SET player=excluded.player, at=excluded.at').bind(poll.match, voter, body.player, Date.now()).run();
    return J({ ok: true, tally: await tally(env, poll.match) });
  }
  if (p === '/poll' && req.method === 'GET') {
    const poll = await env.DB.prepare('SELECT * FROM polls ORDER BY opens DESC LIMIT 1').first();
    if (!poll) return J({ poll: null });
    const voter = str(u.searchParams.get('voter') || '', 80);
    const mine = voter ? await env.DB.prepare('SELECT player FROM votes WHERE match=? AND voter=?').bind(poll.match, voter).first() : null;
    return J({ poll: { match: poll.match, title: poll.title, candidates: JSON.parse(poll.candidates), opens: poll.opens, closes: poll.closes, winner: poll.winner || '', mine: mine ? mine.player : '' }, tally: await tally(env, poll.match), now: Date.now() });
  }

  /* da qui solo staff */
  if (!['/send', '/presence', '/stats', '/poll/open'].includes(p)) return J({ error: 'non trovato' }, 404);
  if (!(await isStaff(env, req))) return J({ error: 'solo staff' }, 401);
  if (p === '/presence') { const { results } = await env.DB.prepare('SELECT player,answer,at FROM presence WHERE match=?').bind(u.searchParams.get('match') || '').all(); return J({ answers: results }); }
  if (p === '/stats') { const r = await env.DB.prepare("SELECT COUNT(*) n, SUM(player<>'') pl FROM subs").first(); const { results } = await env.DB.prepare("SELECT DISTINCT player FROM subs WHERE player<>''").all(); return J({ devices: r.n || 0, players: results.map((x) => x.player) }); }
  if (p === '/poll/open') {
    const c = (Array.isArray(body.candidates) ? body.candidates : []).slice(0, 20).map((x) => ({ id: str(x.id, 60), name: str(x.name, 40), number: x.number == null ? null : +x.number })).filter((x) => x.id);
    if (!c.length) return J({ error: 'nessun candidato' }, 400);
    const old = await env.DB.prepare('SELECT closes FROM polls WHERE match=?').bind(str(body.match, 80)).first();
    if (old && !body.force) return J({ ok: true, existing: true, closes: old.closes });
    const now = Date.now(), closes = now + Math.min(72, Math.max(1, +body.hours || 24)) * 3600000;
    await env.DB.prepare('INSERT INTO polls(match,title,candidates,opens,closes,winner,announced) VALUES(?,?,?,?,?,\'\',0) ON CONFLICT(match) DO UPDATE SET title=excluded.title, candidates=excluded.candidates, opens=excluded.opens, closes=excluded.closes, winner=\'\', announced=0')
      .bind(str(body.match, 80), str(body.title, 80), JSON.stringify(c), now, closes).run();
    const r = await deliver(env, { t: "Vota l'MVP 🏆", b: `${body.title ? str(body.title, 80) + ': chi' : 'Chi'} è stato il migliore in campo? Si vota per ${Math.round((closes - now) / 3600000)} ore.`, u: '#mvp' }, 'all', 'mvp:' + body.match + ':' + now);
    return J({ ok: true, closes, ...r });
  }
  if (p === '/send') {
    const msg = { t: str(body.title, 80), b: str(body.body, 300), u: str(body.url, 200) || '#home', tag: str(body.tag, 60) || undefined, a: Array.isArray(body.actions) ? body.actions.slice(0, 2).map((a) => ({ action: str(a.action, 20), title: str(a.title, 24) })) : undefined, m: str(body.match, 80) || undefined, p: u.origin };
    if (!msg.t) return J({ error: 'titolo mancante' }, 400);
    const to = body.to === 'players' ? 'players' : Array.isArray(body.to) ? body.to.map((x) => str(x, 60)) : 'all';
    return J(await deliver(env, msg, to, body.key ? str(body.key, 120) : null));
  }
}

export default {
  async fetch(req, env) { try { return await handle(req, env); } catch (e) { return J({ error: String(e && e.message || e) }, 500); } },
  async scheduled(ev, env, ctx) { ctx.waitUntil(Promise.allSettled([reminders(env), closePolls(env), settleBets(env), weeklyBonus(env)])); },
};
