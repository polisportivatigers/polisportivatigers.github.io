/* FORMA · app personale per allenamento, dieta, spesa e progressi.
   Tutti i dati restano su questo dispositivo: localStorage per i dati, IndexedDB per le foto. */
(() => {
'use strict';

/* ---------- utilità ---------- */
const EX = Object.fromEntries(F_EX.map((e) => [e.id, e]));
const BASE_FOOD = Object.fromEntries(F_FOODS.map((f) => [f.id, f]));
const MEAL = Object.fromEntries(F_MEALS.map((m) => [m.id, m]));
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const r1 = (n) => Math.round(n * 10) / 10;
const f1 = (n) => r1(n).toLocaleString('it-IT', { maximumFractionDigits: 1 });
const f0 = (n) => Math.round(n).toLocaleString('it-IT');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const pad = (n) => String(n).padStart(2, '0');
const ds = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ds(new Date());
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ds(d); };
const dow = (s) => (parse(s).getDay() + 6) % 7; // 0 = lunedì
const monday = (s) => addDays(s, -dow(s));
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const GIORNI = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
const GG = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const fmtD = (s) => { const d = parse(s); return `${GG[dow(s)]} ${d.getDate()} ${MESI[d.getMonth()]}`; };
const fmtShort = (s) => { const d = parse(s); return `${d.getDate()} ${MESI[d.getMonth()]}`; };

/* ---------- stato ---------- */
const KEY = 'forma.v1';
const fresh = () => ({
  v: 1, profile: null, week: F_WEEKS.mix4.d.slice(), weekPreset: 'mix4', templates: {}, sessions: [], weights: [], measures: [],
  food: {}, customFoods: [], plan: null, shop: { checked: {}, extra: [] }, water: {},
  settings: { sound: true, voice: true, vibra: true, theme: 'auto' }, active: null,
});
function migrate(s) { const f = fresh(); for (const k in f) if (s[k] === undefined) s[k] = f[k]; s.settings = { ...f.settings, ...s.settings }; return s; }
function load() { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return migrate(s); } catch (e) { /* dati illeggibili: si riparte */ } return fresh(); }
let S = load();
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Memoria piena: esporta un backup dal Profilo'); } }

const food = (id) => BASE_FOOD[id] || S.customFoods.find((f) => f.id === id) || { id, n: 'Alimento rimosso', r: 4, k: 0, p: 0, c: 0, f: 0, t: [] };
const allFoods = () => [...F_FOODS, ...S.customFoods];
const getTpl = (id) => S.templates[id] || F_TPL.find((t) => t.id === id);
const allTpls = () => { const ids = F_TPL.map((t) => t.id); return [...F_TPL.map((t) => S.templates[t.id] || t), ...Object.values(S.templates).filter((t) => !ids.includes(t.id))]; };
const lastWeight = () => S.weights[S.weights.length - 1];
const curKg = () => (lastWeight() ? lastWeight().kg : S.profile.peso);

/* ---------- obiettivi nutrizionali ---------- */
const GOALS = {
  def: ['Dimagrire tenendo i muscoli', 0.8, 'Deficit del 20%: si scende di circa 0,5-1% del peso a settimana.'],
  ric: ['Ricomposizione', 0.9, 'Deficit leggero: perdi grasso e costruisci muscolo, più lentamente.'],
  man: ['Mantenimento', 1, 'Calorie di mantenimento.'],
  mas: ['Massa pulita', 1.08, 'Leggero surplus per crescere senza accumulare troppo grasso.'],
};
const ATT = [[1.2, 'Sedentario (lavoro seduto, pochi passi)'], [1.375, 'Leggero (in piedi o 6-8.000 passi)'], [1.55, 'Moderato (lavoro attivo o 10.000 passi)'], [1.725, 'Molto attivo (lavoro fisico)']];
function targets() {
  const p = S.profile, kg = curKg(), h = p.altezza / 100;
  const bmr = 10 * kg + 6.25 * p.altezza - 5 * p.eta + (p.sesso === 'M' ? 5 : -161);
  const tdee = bmr * p.attivita;
  const floor = Math.max(Math.round(bmr), p.sesso === 'M' ? 1500 : 1200);
  let kcal = p.kcalMan ? p.kcalMan : Math.max(tdee * (GOALS[p.goal] || GOALS.def)[1] + (p.adj || 0), floor);
  kcal = Math.round(kcal / 10) * 10;
  const bmi = kg / (h * h), ref = bmi > 27 ? 25 * h * h : kg;
  const P = Math.round(ref * (p.goal === 'mas' ? 1.8 : 2.0));
  const F = Math.round(Math.max(ref * 0.8, (kcal * 0.25) / 9));
  const C = Math.max(50, Math.round((kcal - P * 4 - F * 9) / 4));
  return { kcal, p: P, c: C, f: F, bmr: Math.round(bmr), tdee: Math.round(tdee), bmi, floor };
}
const waterTarget = () => Math.round((curKg() * 35) / 250);
const mac = (id, g) => { const f = food(id), x = (g || 0) / 100; return { k: f.k * x, p: f.p * x, c: f.c * x, f: f.f * x }; };
const sum = (list) => list.reduce((a, b) => ({ k: a.k + b.k, p: a.p + b.p, c: a.c + b.c, f: a.f + b.f }), { k: 0, p: 0, c: 0, f: 0 });
const dayTotals = (d) => sum((S.food[d] || []).map((e) => mac(e.f, e.g)));

/* ---------- allenamento: storico e progressione ---------- */
const e1rm = (s) => (s.kg > 0 ? s.kg * (1 + s.reps / 30) : 0);
function lastPerf(exId, before) {
  for (let i = S.sessions.length - 1; i >= 0; i--) {
    const s = S.sessions[i]; if (before && s.start >= before) continue;
    const x = s.ex && s.ex.find((y) => y.ex === exId);
    if (x && x.sets.length && s.mode === 'sets') return { date: s.date, sets: x.sets };
  }
  return null;
}
function bestOf(exId, sets) {
  const e = EX[exId];
  if (e && e.t === 'time') return Math.max(0, ...sets.map((s) => s.secs || 0));
  const w = Math.max(0, ...sets.map(e1rm));
  return w > 0 ? w : Math.max(0, ...sets.map((s) => s.reps || 0));
}
const bestUnit = (exId, sets) => (EX[exId].t === 'time' ? 's' : Math.max(0, ...sets.map((s) => s.kg || 0)) > 0 ? 'kg' : 'rip.');
function suggest(it, last) {
  const e = EX[it.ex];
  if (!last || e.t === 'time') return null;
  const [lo, hi] = String(it.reps || '10').split('-').map(Number), top = hi || lo;
  const allTop = last.sets.length >= it.sets && last.sets.every((s) => s.reps >= top);
  if (e.e === 'corpo') return { kg: 0, txt: allTop ? `Hai chiuso tutte le serie a ${top}: scendi più lento (3 secondi) o passa a una variante più dura.` : 'Obiettivo: una ripetizione in più rispetto all\'ultima volta.' };
  const kg = Math.max(...last.sets.map((s) => s.kg || 0));
  if (!kg) return null;
  const inc = e.e === 'manubri' ? 2 : 2.5;
  return allTop ? { kg: kg + inc, txt: `Ultima volta ${top} ripetizioni in tutte le serie: sali a ${f1(kg + inc)} kg.` } : { kg, txt: `Tieni ${f1(kg)} kg e cerca una ripetizione in più. Quando arrivi a ${top} in tutte le serie, aumenta.` };
}
function tplMinutes(t) {
  if (t.mode === 'circuit') return Math.round((buildPhases(t).reduce((a, p) => a + p.d, 0)) / 60);
  if (t.mode === 'log') return 40;
  return Math.round(t.items.reduce((a, it) => a + it.sets * ((it.secs || 40) + it.rest), 0) / 60);
}
function tplSummary(t) {
  if (t.mode === 'circuit') return `${t.items.length} esercizi · ${t.rounds} giri · ${t.work}s lavoro / ${t.restEx}s pausa`;
  if (t.mode === 'log') return t.target || 'Attività libera';
  return `${t.items.length} esercizi · ${t.items.reduce((a, i) => a + i.sets, 0)} serie`;
}

/* ---------- piano alimentare ---------- */
const slotsFor = (n) => (n === 3 ? [['col', 0.25], ['pra', 0.4], ['cen', 0.35]] : n === 5 ? [['col', 0.22], ['spu1', 0.1], ['pra', 0.3], ['spu2', 0.1], ['cen', 0.28]] : [['col', 0.25], ['pra', 0.35], ['spu', 0.1], ['cen', 0.3]]);
const slotType = (s) => (s.startsWith('spu') ? 'spu' : s);
const slotName = (s) => (s === 'spu1' ? 'Spuntino mattina' : s === 'spu2' ? 'Spuntino pomeriggio' : F_SLOTS[slotType(s)]);
function excluded() { const p = S.profile; return [...(p.excl || []), ...(p.dieta === 'veg' ? ['carne', 'pesce'] : [])]; }
const mealOk = (m) => { const ex = excluded(); return m.i.every(([f]) => !food(f).t.some((t) => ex.includes(t))); };
const mealsFor = (type) => F_MEALS.filter((m) => m.s === type && !m.libero && mealOk(m));
function scaleMeal(meal, share) {
  if (meal.libero) return meal.i.map(([f, g]) => [f, g]);
  const T = targets(), tg = { p: T.p * share, c: T.c * share, f: T.f * share };
  const items = meal.i.map(([f, g, r]) => ({ f, g, r })), k = { p: 1, c: 1, f: 1, v: 1 };
  for (let it = 0; it < 8; it++) {
    for (const r of ['p', 'c', 'f']) {
      const base = items.filter((x) => x.r === r).reduce((a, x) => a + mac(x.f, x.g)[r], 0);
      if (!base) continue;
      const other = items.filter((x) => x.r !== r).reduce((a, x) => a + mac(x.f, x.g * k[x.r])[r], 0);
      k[r] = clamp((tg[r] - other) / base, 0.4, 3);
    }
  }
  // le calorie del pasto comandano: se sfora, si riducono prima carboidrati e grassi, poi tutto il resto
  const kc = (roles) => items.filter((x) => roles.includes(x.r)).reduce((a, x) => a + mac(x.f, x.g * k[x.r]).k, 0);
  const target = T.kcal * share, cf = kc(['c', 'f']);
  if (cf > 0) { const m = clamp((target - kc(['p', 'v'])) / cf, 0.3, 1.6); k.c *= m; k.f *= m; }
  const tot = kc(['p', 'c', 'f', 'v']);
  if (tot > target * 1.06) { const m = (target - kc(['v'])) / (tot - kc(['v'])); if (m > 0) { k.p *= m; k.c *= m; k.f *= m; } }
  return items.map((x) => {
    let g = x.g * k[x.r];
    const u = food(x.f).u;
    if (x.f === 'uova') g = Math.max(1, Math.round(g / u[1])) * u[1];
    else g = Math.max(5, Math.round(g / 5) * 5);
    return [x.f, g];
  });
}
function genPlan(start) {
  const n = S.profile.pasti || 4, used = {}, days = [], T = targets();
  for (let d = 0; d < 7; d++) {
    const day = [], free = S.profile.libero && d === 5;
    let slots = slotsFor(n);
    if (free) {
      // giorno del pasto libero: gli altri pasti si alleggeriscono (con 200 kcal di margine)
      const lib = sum(MEAL.cen_libero.i.map(([f, g]) => mac(f, g))).k, cen = slots.find((x) => x[0] === 'cen')[1];
      const m = clamp((T.kcal + 200 - lib) / T.kcal / (1 - cen), 0.6, 1);
      slots = slots.map(([sl, sh]) => [sl, sl === 'cen' ? sh : r1(sh * m * 100) / 100]);
    }
    for (const [slot, share] of slots) {
      let meal;
      if (free && slot === 'cen') meal = MEAL.cen_libero;
      else {
        const cand = mealsFor(slotType(slot));
        const prev = days[d - 1] && days[d - 1].find((m) => m.slot === slot);
        const fresh = cand.filter((m) => (used[m.id] || 0) < 2 && (!prev || prev.meal !== m.id) && !day.some((x) => x.meal === m.id));
        meal = pick(fresh.length ? fresh : cand.length ? cand : F_MEALS.filter((m) => m.s === slotType(slot) && !m.libero));
      }
      used[meal.id] = (used[meal.id] || 0) + 1;
      day.push({ slot, share, meal: meal.id, items: scaleMeal(meal, share) });
    }
    days.push(day);
  }
  return { start, days };
}
function ensurePlan() { const m = monday(today()); if (!S.plan || S.plan.start !== m) { S.plan = genPlan(m); save(); } }

/* ---------- foto (IndexedDB) ---------- */
const DB = {
  p: null,
  open() { return this.p || (this.p = new Promise((res, rej) => { const r = indexedDB.open('forma', 1); r.onupgradeneeded = () => r.result.createObjectStore('foto', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); },
  async tx(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('foto', mode), q = fn(t.objectStore('foto')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); },
  all() { return this.tx('readonly', (s) => s.getAll()); },
  put(o) { return this.tx('readwrite', (s) => s.put(o)); },
  del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
};
async function compress(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { bmp = await createImageBitmap(file); }
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
}

/* ---------- suoni, voce, vibrazione, schermo acceso ---------- */
let AC;
function audio() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { AC = null; } return AC; }
function beep(fq = 880, d = 0.15, v = 0.25) {
  if (!S.settings.sound) return; const ac = audio(); if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = fq;
  g.gain.setValueAtTime(v, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + d);
  o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + d);
}
const buzz = (p) => { if (S.settings.vibra && navigator.vibrate) navigator.vibrate(p); };
function say(t) { if (!S.settings.voice || !window.speechSynthesis) return; const u = new SpeechSynthesisUtterance(t); u.lang = 'it-IT'; u.rate = 1.05; speechSynthesis.cancel(); speechSynthesis.speak(u); }

/* ---------- interfaccia di base ---------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 2600); }
function openSheet(title, html, mount) {
  const s = $('#sheet');
  s.innerHTML = `<div class="sh-bg" data-act="closeSheet"></div><div class="sh" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sh-h"><h3>${esc(title)}</h3><button class="x" data-act="closeSheet" aria-label="Chiudi">×</button></div><div class="sh-b">${html}</div></div>`;
  s.hidden = false; document.body.classList.add('noscroll'); if (mount) mount();
}
const setSheet = (html) => { const b = $('#sheet .sh-b'); if (b) b.innerHTML = html; };
function closeSheet() { const s = $('#sheet'); s.hidden = true; s.innerHTML = ''; FP = null; if (!P.open) document.body.classList.remove('noscroll'); }
const subnav = (base, items, cur) => `<nav class="seg">${items.map(([k, l]) => `<a href="#${base}/${k}" class="${k === cur ? 'on' : ''}">${l}</a>`).join('')}</nav>`;
function meter(lbl, v, t, u = 'g', minOk = false) {
  const pct = t ? clamp((v / t) * 100, 0, 100) : 0, over = !minOk && v > t * 1.08;
  return `<div class="meter ${over ? 'over' : ''}"><div class="mrow"><span>${lbl}</span><span><b>${f0(v)}</b> / ${f0(t)} ${u}${over ? ' · oltre' : ''}</span></div><div class="mtrack"><i style="width:${pct}%"></i></div></div>`;
}
const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`;
const ICON = {
  oggi: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  allena: '<path d="M3 10v4M21 10v4M6 7v10M18 7v10M6 12h12"/>',
  dieta: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M16 3c-2 0-3 3-3 6s1 4 3 4v8"/>',
  progressi: '<path d="M4 19V5M4 19h16M7 15l4-4 3 3 5-6"/>',
  profilo: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
};

/* ---------- grafici (linea singola, con mirino e tabella) ---------- */
let CHARTS = {};
function niceTicks(min, max, n = 4) {
  if (min === max) { min -= 1; max += 1; }
  const s0 = (max - min) / n, mag = 10 ** Math.floor(Math.log10(s0)), e = s0 / mag;
  const st = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * mag, out = [];
  for (let v = Math.floor(min / st) * st; v <= Math.ceil(max / st) * st + st / 2; v += st) out.push(+v.toFixed(6));
  return out;
}
function chartBox(key, cfg) {
  CHARTS[key] = cfg;
  const rows = cfg.points.slice().reverse().map((p) => `<tr><td>${fmtD(p.x)}</td><td>${f1(p.y)} ${esc(cfg.unit)}</td></tr>`).join('');
  return `<div class="chart" data-chart="${key}" tabindex="0" role="img" aria-label="${esc(cfg.label)}"></div>${cfg.points.length ? `<details class="tbl"><summary>Vedi i dati</summary><table><tbody>${rows}</tbody></table></details>` : ''}`;
}
function drawCharts() { $$('[data-chart]').forEach((el) => drawChart(el, CHARTS[el.dataset.chart])); }
function drawChart(el, cfg) {
  if (!cfg) return;
  const pts = cfg.points;
  if (!pts.length) { el.innerHTML = `<p class="empty">${esc(cfg.empty || 'Ancora nessun dato.')}</p>`; return; }
  const W = el.clientWidth || 320, H = 200, L = 40, R = 52, T = 14, B = 26;
  const xs = pts.map((p) => parse(p.x).getTime());
  let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x1 === x0) { x0 -= 3 * 864e5; x1 += 3 * 864e5; }
  const tk = niceTicks(Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y)), 4), y0 = tk[0], y1 = tk[tk.length - 1];
  const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const area = `${line}L${X(xs[xs.length - 1]).toFixed(1)},${Y(y0)}L${X(xs[0]).toFixed(1)},${Y(y0)}Z`;
  const grid = tk.map((v) => `<line x1="${L}" x2="${W - R + 8}" y1="${Y(v)}" y2="${Y(v)}" class="g"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="ax">${f1(v)}</text>`).join('');
  const last = pts[pts.length - 1];
  const dots = pts.length <= 12 ? pts.map((p, i) => `<circle cx="${X(xs[i])}" cy="${Y(p.y)}" r="4" class="dot"/>`).join('') : '';
  const xl = [[xs[0], pts[0].x, 'start'], ...(pts.length > 2 ? [[xs[xs.length - 1], last.x, 'end']] : pts.length === 2 ? [[xs[1], pts[1].x, 'end']] : [])];
  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${grid}
    <path d="${area}" class="area"/><path d="${line}" class="ln"/>${dots}
    <circle cx="${X(xs[xs.length - 1])}" cy="${Y(last.y)}" r="5" class="dot end"/>
    <text x="${X(xs[xs.length - 1]) + 9}" y="${Y(last.y) + 4}" class="endl">${f1(last.y)}</text>
    ${xl.map(([t, s, a]) => `<text x="${X(t)}" y="${H - 6}" text-anchor="${a}" class="ax">${fmtShort(s)}</text>`).join('')}
    <line class="cross" y1="${T}" y2="${H - B}" x1="0" x2="0" visibility="hidden"/><circle class="hov" r="6" visibility="hidden"/>
    <rect x="${L}" y="0" width="${W - L - R + 8}" height="${H}" fill="transparent" class="hit"/></svg><div class="tip" hidden><b></b><span></span></div>`;
  const svg = el.querySelector('svg'), cross = svg.querySelector('.cross'), hov = svg.querySelector('.hov'), tip = el.querySelector('.tip');
  let sel = -1;
  const show = (i) => {
    sel = i; const p = pts[i], x = X(xs[i]), y = Y(p.y);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    hov.setAttribute('cx', x); hov.setAttribute('cy', y); hov.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.querySelector('b').textContent = `${f1(p.y)} ${cfg.unit}`; tip.querySelector('span').textContent = fmtD(p.x);
    tip.style.left = `${clamp(x - tip.offsetWidth / 2, 0, W - tip.offsetWidth)}px`; tip.style.top = `${Math.max(0, y - 52)}px`;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); hov.setAttribute('visibility', 'hidden'); tip.hidden = true; sel = -1; };
  const near = (px) => { let bi = 0, bd = Infinity; xs.forEach((t, i) => { const d = Math.abs(X(t) - px); if (d < bd) { bd = d; bi = i; } }); return bi; };
  svg.addEventListener('pointermove', (e) => { const r = svg.getBoundingClientRect(); show(near(e.clientX - r.left)); });
  svg.addEventListener('pointerleave', hide);
  el.onkeydown = (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show(clamp((sel < 0 ? pts.length - 1 : sel) + (e.key === 'ArrowRight' ? 1 : -1), 0, pts.length - 1)); } };
  el.onblur = hide;
}
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(drawCharts, 150); });

/* ---------- router ---------- */
let lastRoute = '';
function applyTheme() { const t = S.settings.theme; if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; }
function render() {
  applyTheme();
  const app = $('#app');
  if (!S.profile) { $('#tabs').hidden = true; app.innerHTML = viewOnboarding(); return; }
  $('#tabs').hidden = false;
  const [r0, sub, arg] = location.hash.slice(1).split('/');
  const V = { oggi: viewOggi, allena: viewAllena, dieta: viewDieta, progressi: viewProgressi, profilo: viewProfilo };
  const r = V[r0] ? r0 : 'oggi';
  CHARTS = {};
  const banner = S.active && !P.open ? `<button class="resume" data-act="resume"><span>Allenamento in corso</span><b>${esc(S.active.name)} · Riprendi ›</b></button>` : '';
  app.innerHTML = banner + V[r](sub, arg);
  $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.r === r));
  const route = `${r}/${sub || ''}`;
  if (route !== lastRoute) { window.scrollTo(0, 0); lastRoute = route; }
  drawCharts();
  if (r === 'progressi' && sub === 'foto') fillPhotos();
}
window.addEventListener('hashchange', render);

/* ---------- vista: primo avvio ---------- */
function profileFields(p, isNew) {
  const ex = p.excl || [];
  return `
  <label>Nome <input name="nome" value="${esc(p.nome || '')}" autocomplete="given-name" placeholder="Come ti chiami?"></label>
  <div class="grid2">
    <label>Sesso <select name="sesso">${opt('M', 'Uomo', p.sesso)}${opt('F', 'Donna', p.sesso)}</select></label>
    <label>Età <input name="eta" inputmode="numeric" value="${esc(p.eta || '')}" required></label>
    <label>Altezza (cm) <input name="altezza" inputmode="numeric" value="${esc(p.altezza || '')}" required></label>
    ${isNew ? `<label>Peso attuale (kg) <input name="peso" inputmode="decimal" value="${esc(p.peso || '')}" required></label>` : ''}
    <label>Peso obiettivo (kg) <input name="target" inputmode="decimal" value="${esc(p.target || '')}"></label>
    <label>Pasti al giorno <select name="pasti">${opt(3, '3 pasti', p.pasti)}${opt(4, '4 (con spuntino)', p.pasti || 4)}${opt(5, '5 (due spuntini)', p.pasti)}</select></label>
  </div>
  <label>Attività fuori dall'allenamento <select name="attivita">${ATT.map(([v, l]) => opt(v, l, p.attivita || 1.375)).join('')}</select></label>
  <label>Obiettivo <select name="goal">${Object.entries(GOALS).map(([k, g]) => opt(k, g[0], p.goal || 'def')).join('')}</select></label>
  <p class="hint">${Object.values(GOALS).map((g) => `<b>${g[0]}</b>: ${g[2]}`).join('<br>')}</p>
  <label>Alimentazione <select name="dieta">${opt('onn', 'Mangio di tutto', p.dieta)}${opt('veg', 'Vegetariana (niente carne e pesce)', p.dieta)}</select></label>
  <fieldset><legend>Escludi dal piano</legend>
    <label class="ck"><input type="checkbox" name="excl" value="latt" ${ex.includes('latt') ? 'checked' : ''}> Latticini</label>
    <label class="ck"><input type="checkbox" name="excl" value="glut" ${ex.includes('glut') ? 'checked' : ''}> Glutine</label>
    <label class="ck"><input type="checkbox" name="excl" value="pesce" ${ex.includes('pesce') ? 'checked' : ''}> Pesce</label>
    <label class="ck"><input type="checkbox" name="excl" value="uova" ${ex.includes('uova') ? 'checked' : ''}> Uova</label>
  </fieldset>
  <label class="ck"><input type="checkbox" name="libero" ${p.libero !== false ? 'checked' : ''}> Pasto libero il sabato sera (es. pizza)</label>`;
}
function readProfile(form, old = {}) {
  const fd = new FormData(form), g = (k) => fd.get(k);
  const p = { ...old, nome: (g('nome') || '').trim().slice(0, 40), sesso: g('sesso'), eta: num(g('eta')), altezza: num(g('altezza')), target: num(g('target')), pasti: num(g('pasti')), attivita: num(g('attivita')), goal: g('goal'), dieta: g('dieta'), excl: fd.getAll('excl'), libero: fd.get('libero') === 'on' };
  if (fd.has('peso')) p.peso = num(g('peso'));
  return p;
}
function viewOnboarding() {
  return `<div class="wrap onb"><div class="brand"><span class="logo">F</span><div><h1>FORMA</h1><p>Il tuo allenatore e nutrizionista tascabile.</p></div></div>
  <div class="card"><p>Rispondi a poche domande: l'app calcola calorie e macro, prepara la settimana di allenamento (casa con manubri + FitActive), il menu e la lista della spesa.</p>
  <p class="hint">I dati restano solo su questo telefono. Nessun account.</p></div>
  <form id="pf" class="card form" onsubmit="return false">${profileFields({ libero: true }, true)}
  <label>Settimana di allenamento <select name="preset">${Object.entries(F_WEEKS).map(([k, w]) => opt(k, w.n, 'mix4')).join('')}</select></label>
  <button class="btn big" data-act="onbSave" type="button">Crea il mio piano</button></form></div>`;
}

/* ---------- vista: oggi ---------- */
function insight() {
  const w = S.weights.filter((x) => x.d >= addDays(today(), -28));
  const p = S.profile;
  if (w.length < 4 || daysBetween(w[0].d, w[w.length - 1].d) < 10) return { txt: 'Pesati ogni mattina, appena sveglio e dopo il bagno. Con due settimane di dati ti dico se il ritmo è giusto e correggo le calorie.' };
  const xs = w.map((x) => daysBetween(w[0].d, x.d)), ys = w.map((x) => x.kg), n = xs.length;
  const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const wk = slope * 7, pct = (wk / my) * 100, span = daysBetween(w[0].d, w[w.length - 1].d);
  const rate = `${wk > 0 ? '+' : ''}${f1(wk)} kg a settimana`;
  if (p.goal === 'def' || p.goal === 'ric') {
    if (pct < -1.1) return { txt: `Ritmo: ${rate}. Stai scendendo troppo in fretta e rischi di perdere muscolo. Ti consiglio +150 kcal al giorno.`, adj: 150 };
    if (wk > -0.1 && span >= 14) return { txt: `Ritmo: ${rate}. Il peso è fermo da due settimane. Togli 150 kcal al giorno oppure aggiungi 2.000 passi.`, adj: -150 };
    return { txt: `Ritmo: ${rate}. Sei nella zona giusta: continua così.`, ok: true };
  }
  if (p.goal === 'mas') {
    if (pct > 0.5) return { txt: `Ritmo: ${rate}. Stai salendo troppo in fretta: togli 150 kcal.`, adj: -150 };
    if (wk <= 0 && span >= 14) return { txt: `Ritmo: ${rate}. Non stai crescendo: aggiungi 150 kcal.`, adj: 150 };
  }
  return { txt: `Ritmo: ${rate}.`, ok: true };
}
function weekStrip(start) {
  return `<div class="week">${[0, 1, 2, 3, 4, 5, 6].map((i) => {
    const d = addDays(start, i), plan = S.week[i], done = S.sessions.some((s) => s.date === d), t = d === today();
    return `<div class="wd ${t ? 'today' : ''} ${done ? 'done' : ''} ${plan ? '' : 'off'}"><span>${GG[i]}</span><i>${done ? '✓' : plan ? '' : '–'}</i></div>`;
  }).join('')}</div>`;
}
function viewOggi() {
  const t = today(), p = S.profile, T = targets(), tplId = S.week[dow(t)], tpl = tplId && getTpl(tplId);
  const done = S.sessions.filter((s) => s.date === t), lw = lastWeight(), eat = dayTotals(t), water = S.water[t] || 0, wT = waterTarget();
  const ins = insight(), weekDone = S.sessions.filter((s) => s.date >= monday(t)).length, weekPlan = S.week.filter(Boolean).length;
  const needMeasure = !S.measures.length || daysBetween(S.measures[S.measures.length - 1].d, t) >= 7;
  return `<div class="wrap">
  <header class="top"><div><p class="over">${GIORNI[dow(t)]} ${fmtShort(t)}</p><h1>${p.nome ? `Ciao ${esc(p.nome)}` : 'Oggi'}</h1></div><span class="logo sm">F</span></header>

  <section class="card hero">
    <p class="over">Allenamento di oggi</p>
    ${done.length ? done.map((s) => `<h2>✓ ${esc(s.n)}</h2><p class="muted">Fatto · ${s.dur} min${s.vol ? ` · ${f0(s.vol)} kg sollevati` : ''}</p>`).join('') : tpl ? `<h2>${esc(tpl.n)}</h2><p class="muted">${esc(tplSummary(tpl))} · circa ${tplMinutes(tpl)} min</p>` : '<h2>Riposo</h2><p class="muted">Recupera: cammina, punta a 8.000 passi e dormi bene.</p>'}
    <div class="row">${!done.length && tpl ? `<button class="btn" data-act="start" data-id="${tpl.id}">Inizia</button>` : ''}<button class="btn ghost" data-act="pickWorkout">${done.length || !tpl ? 'Allenati' : 'Altro allenamento'}</button></div>
    ${weekStrip(monday(t))}
    <p class="muted small">${weekDone} di ${weekPlan} allenamenti questa settimana</p>
  </section>

  <section class="card">
    <div class="ch"><h3>Peso</h3>${lw ? `<span class="muted">${fmtShort(lw.d)}: <b>${f1(lw.kg)} kg</b></span>` : ''}</div>
    <div class="row inl"><input id="qw" inputmode="decimal" placeholder="${lw ? f1(lw.kg) : 'kg'}" aria-label="Peso di oggi in kg"><button class="btn" data-act="quickWeight">Salva</button></div>
    ${p.target && lw ? `<p class="muted small">Mancano ${f1(Math.abs(lw.kg - p.target))} kg all'obiettivo di ${f1(p.target)} kg.</p>` : ''}
  </section>

  <section class="card">
    <div class="ch"><h3>Alimentazione</h3><a href="#dieta/oggi" class="lnk">Diario ›</a></div>
    <p class="big-num">${f0(eat.k)} <small>/ ${f0(T.kcal)} kcal</small></p>
    ${meter('Proteine', eat.p, T.p, 'g', true)}${meter('Carboidrati', eat.c, T.c)}${meter('Grassi', eat.f, T.f)}
    <div class="row"><a class="btn ghost sm" href="#dieta/piano">Menu di oggi</a><a class="btn ghost sm" href="#dieta/spesa">Lista della spesa</a></div>
  </section>

  <section class="card">
    <div class="ch"><h3>Acqua</h3><span class="muted"><b>${water}</b> / ${wT} bicchieri</span></div>
    <div class="glasses">${Array.from({ length: Math.max(wT, water) }, (_, i) => `<i class="${i < water ? 'on' : ''}"></i>`).join('')}</div>
    <div class="row"><button class="btn ghost sm" data-act="water" data-d="-1" aria-label="Togli un bicchiere">−</button><button class="btn sm" data-act="water" data-d="1">+ 1 bicchiere</button></div>
  </section>

  <section class="card coach ${ins.ok ? 'ok' : ''}">
    <h3>Il coach</h3><p>${esc(ins.txt)}</p>
    ${ins.adj ? `<button class="btn sm" data-act="applyAdj" data-v="${ins.adj}">Applica ${ins.adj > 0 ? '+' : ''}${ins.adj} kcal</button>` : ''}
    ${needMeasure ? '<p class="small"><a href="#progressi/misure" class="lnk">È ora di prendere le misure (vita, fianchi, braccio…) ›</a></p>' : ''}
  </section>
  </div>`;
}

/* ---------- vista: allenamento ---------- */
let exFilter = 'tutti', EDIT = null;
function viewAllena(sub = 'settimana', arg) {
  const nav = subnav('allena', [['settimana', 'Settimana'], ['schede', 'Schede'], ['diario', 'Diario'], ['esercizi', 'Esercizi']], sub === 'edit' ? 'schede' : sub);
  let body = '';
  if (sub === 'settimana' || !sub) body = allenaSettimana();
  else if (sub === 'schede') body = allenaSchede();
  else if (sub === 'edit') body = allenaEdit(arg);
  else if (sub === 'diario') body = allenaDiario();
  else if (sub === 'esercizi') body = allenaEsercizi();
  return `<div class="wrap"><h1>Allenamento</h1>${nav}${body}</div>`;
}
function allenaSettimana() {
  const m = monday(today()), tpls = allTpls();
  return `<div class="card"><label>Modello <select data-ch="weekPreset">${Object.entries(F_WEEKS).map(([k, w]) => opt(k, w.n, S.weekPreset)).join('')}${opt('custom', 'Personalizzata', S.weekPreset)}</select></label>
  <p class="hint">Cambia la scheda di ogni giorno qui sotto. Le giornate di calcetto della squadra puoi segnarle come «Calcetto / partita».</p></div>
  <div class="card list">${GIORNI.map((g, i) => {
    const d = addDays(m, i), done = S.sessions.filter((s) => s.date === d), isT = d === today();
    return `<div class="dayrow ${isT ? 'today' : ''}"><div class="dl"><b>${g}</b><span class="muted small">${fmtShort(d)}${done.length ? ` · ✓ ${esc(done.map((s) => s.n).join(', '))}` : ''}</span></div>
    <select data-ch="weekDay" data-i="${i}" aria-label="Scheda di ${g}">${opt('', 'Riposo', S.week[i] || '')}${tpls.map((t) => opt(t.id, t.n, S.week[i] || '')).join('')}</select></div>`;
  }).join('')}</div>
  <p class="hint">Regola d'oro: almeno un giorno di riposo vero e mai due allenamenti pesanti per le gambe in giorni consecutivi.</p>`;
}
function allenaSchede() {
  return `${allTpls().map((t) => `<div class="card tpl"><div class="ch"><div><span class="badge">${esc(t.luogo || 'Mio')}</span><h3>${esc(t.n)}</h3></div><span class="muted small">~${tplMinutes(t)} min</span></div>
    <p class="muted small">${esc(tplSummary(t))}</p>
    ${t.items ? `<p class="small exl">${t.items.map((i) => esc(EX[i.ex] ? EX[i.ex].n : i.ex)).join(' · ')}</p>` : ''}
    <div class="row"><button class="btn sm" data-act="start" data-id="${t.id}">Inizia</button>${t.mode !== 'log' ? `<a class="btn ghost sm" href="#allena/edit/${t.id}">Modifica</a>` : ''}</div></div>`).join('')}
  <button class="btn ghost wide" data-act="newTpl">+ Nuova scheda</button>`;
}
function allenaEdit(id) {
  if (!EDIT || EDIT.id !== id) { const t = getTpl(id); if (!t) return '<p>Scheda non trovata.</p>'; EDIT = JSON.parse(JSON.stringify(t)); }
  const t = EDIT, isBase = F_TPL.some((x) => x.id === t.id);
  return `<div class="card form"><label>Nome <input data-in="edName" value="${esc(t.n)}"></label>
    <div class="grid2"><label>Luogo <select data-ch="edLuogo">${['Casa', 'Palestra', 'Fuori'].map((l) => opt(l, l, t.luogo)).join('')}</select></label>
    <label>Tipo <select data-ch="edMode">${opt('sets', 'Serie e recuperi', t.mode)}${opt('circuit', 'Circuito a tempo', t.mode)}</select></label></div>
    ${t.mode === 'circuit' ? `<div class="grid2"><label>Lavoro (s) <input inputmode="numeric" data-in="edNum" data-k="work" value="${t.work || 40}"></label><label>Pausa (s) <input inputmode="numeric" data-in="edNum" data-k="restEx" value="${t.restEx ?? 20}"></label><label>Giri <input inputmode="numeric" data-in="edNum" data-k="rounds" value="${t.rounds || 3}"></label><label>Pausa tra i giri (s) <input inputmode="numeric" data-in="edNum" data-k="restRound" value="${t.restRound ?? 60}"></label></div>` : ''}
  </div>
  <div class="card list">${t.items.map((it, i) => { const e = EX[it.ex] || { n: it.ex, t: 'reps' }; return `<div class="edrow"><div class="ch"><b>${i + 1}. ${esc(e.n)}</b><span class="row tight"><button class="ic" data-act="edMove" data-i="${i}" data-d="-1" aria-label="Sposta su">↑</button><button class="ic" data-act="edMove" data-i="${i}" data-d="1" aria-label="Sposta giù">↓</button><button class="ic" data-act="edDel" data-i="${i}" aria-label="Rimuovi">×</button></span></div>
    ${t.mode === 'sets' ? `<div class="grid3"><label>Serie <input inputmode="numeric" data-in="edIt" data-i="${i}" data-k="sets" value="${it.sets || 3}"></label>${e.t === 'time' ? `<label>Secondi <input inputmode="numeric" data-in="edIt" data-i="${i}" data-k="secs" value="${it.secs || 30}"></label>` : `<label>Ripetizioni <input data-in="edIt" data-i="${i}" data-k="reps" value="${esc(it.reps || '8-12')}"></label>`}<label>Recupero (s) <input inputmode="numeric" data-in="edIt" data-i="${i}" data-k="rest" value="${it.rest || 60}"></label></div>` : ''}</div>`; }).join('') || '<p class="muted">Nessun esercizio.</p>'}
  <button class="btn ghost wide" data-act="edAdd">+ Aggiungi esercizio</button></div>
  <div class="row"><button class="btn" data-act="edSave">Salva scheda</button><a class="btn ghost" href="#allena/schede" data-act="edCancel">Annulla</a></div>
  ${S.templates[t.id] ? `<button class="btn link danger" data-act="edReset">${isBase ? 'Ripristina la scheda originale' : 'Elimina scheda'}</button>` : ''}`;
}
function allenaDiario() {
  const list = S.sessions.slice().reverse();
  if (!list.length) return '<div class="card"><p class="muted">Qui trovi ogni allenamento completato. Inizia il primo dalla scheda di oggi.</p></div>';
  return `<div class="card list">${list.map((s) => `<button class="lrow" data-act="sessInfo" data-id="${s.id}"><div><b>${esc(s.n)}</b><span class="muted small">${fmtD(s.date)} · ${s.dur} min${s.vol ? ` · ${f0(s.vol)} kg` : ''}${s.km ? ` · ${f1(s.km)} km` : ''}</span></div><span>›</span></button>`).join('')}</div>`;
}
function allenaEsercizi() {
  const groups = {};
  F_EX.filter((e) => exFilter === 'tutti' || e.e === exFilter).forEach((e) => { (groups[e.m] = groups[e.m] || []).push(e); });
  return `<div class="chips">${[['tutti', 'Tutti'], ['corpo', 'Corpo libero'], ['manubri', 'Manubri'], ['palestra', 'Palestra']].map(([k, l]) => `<button class="chip ${exFilter === k ? 'on' : ''}" data-act="exFilter" data-k="${k}">${l}</button>`).join('')}</div>
  ${Object.entries(groups).map(([m, list]) => `<h3 class="gh">${m}</h3><div class="card list">${list.map((e) => `<button class="lrow" data-act="exInfo" data-id="${e.id}"><div><b>${esc(e.n)}</b><span class="muted small">${{ corpo: 'Corpo libero', manubri: 'Manubri', palestra: 'Palestra' }[e.e]}${e.lato ? ' · per lato' : ''}</span></div><span>›</span></button>`).join('')}</div>`).join('')}`;
}
function exHistory(exId) {
  return S.sessions.filter((s) => s.mode === 'sets' && s.ex && s.ex.some((x) => x.ex === exId)).map((s) => { const x = s.ex.find((y) => y.ex === exId); return { x: s.date, y: r1(bestOf(exId, x.sets)), sets: x.sets }; });
}
const setsTxt = (sets) => sets.map((s) => (s.secs ? `${s.secs}s` : s.kg ? `${f1(s.kg)}×${s.reps}` : `${s.reps}`)).join(' · ');

/* ---------- vista: dieta ---------- */
let foodQ = '';
function viewDieta(sub = 'oggi', arg) {
  ensurePlan();
  const nav = subnav('dieta', [['oggi', 'Diario'], ['piano', 'Menu'], ['spesa', 'Spesa'], ['alimenti', 'Alimenti']], sub || 'oggi');
  let body = '';
  if (!sub || sub === 'oggi') body = dietaDiario(arg || today());
  else if (sub === 'piano') body = dietaPiano();
  else if (sub === 'spesa') body = dietaSpesa();
  else if (sub === 'alimenti') body = dietaAlimenti();
  return `<div class="wrap"><h1>Alimentazione</h1>${nav}${body}</div>`;
}
function dietaDiario(d) {
  const T = targets(), tot = dayTotals(d), list = S.food[d] || [], pi = S.plan.start === monday(d) ? dow(d) : -1;
  return `<div class="datenav"><a href="#dieta/oggi/${addDays(d, -1)}" class="ic" aria-label="Giorno precedente">‹</a><b>${d === today() ? 'Oggi' : fmtD(d)}</b><a href="#dieta/oggi/${addDays(d, 1)}" class="ic" aria-label="Giorno successivo">›</a></div>
  <div class="card"><p class="big-num">${f0(tot.k)} <small>/ ${f0(T.kcal)} kcal · ne restano ${f0(Math.max(0, T.kcal - tot.k))}</small></p>
  ${meter('Proteine', tot.p, T.p, 'g', true)}${meter('Carboidrati', tot.c, T.c)}${meter('Grassi', tot.f, T.f)}</div>
  ${['col', 'pra', 'spu', 'cen'].map((s) => {
    const rows = list.filter((e) => e.s === s), st = sum(rows.map((e) => mac(e.f, e.g)));
    const planned = pi >= 0 ? S.plan.days[pi].filter((m) => slotType(m.slot) === s) : [];
    return `<section class="card"><div class="ch"><h3>${s === 'spu' ? 'Spuntini' : F_SLOTS[s]}</h3><span class="muted small">${f0(st.k)} kcal · ${f0(st.p)} g prot.</span></div>
    ${rows.map((e) => { const m = mac(e.f, e.g); return `<div class="frow"><div><b>${esc(food(e.f).n)}</b><span class="muted small">${f0(e.g)} g · ${f0(m.k)} kcal · P ${f0(m.p)} · C ${f0(m.c)} · G ${f0(m.f)}</span></div><button class="ic" data-act="delFood" data-d="${d}" data-id="${e.id}" aria-label="Rimuovi">×</button></div>`; }).join('')}
    <div class="row">${planned.map((m) => { const k = `${S.plan.start}:${pi}:${m.slot}`, on = list.some((e) => e.ref === k); return on ? '' : `<button class="btn sm ghost" data-act="eatPlan" data-day="${pi}" data-slot="${m.slot}" data-d="${d}">+ Dal menu: ${esc(MEAL[m.meal].n)}</button>`; }).join('')}
    <button class="btn sm" data-act="addFood" data-d="${d}" data-s="${s}">+ Alimento</button></div></section>`;
  }).join('')}`;
}
function dietaPiano() {
  const T = targets(), t = today(), ti = S.plan.start === monday(t) ? dow(t) : -1;
  return `<div class="card"><p>Menu della settimana calcolato sui tuoi obiettivi: <b>${f0(T.kcal)} kcal</b> · P ${T.p} g · C ${T.c} g · G ${T.f} g. Le grammature sono a crudo.</p>
  <div class="row"><button class="btn sm ghost" data-act="regenPlan">Rigenera la settimana</button><a class="btn sm" href="#dieta/spesa">Lista della spesa ›</a></div></div>
  ${S.plan.days.map((day, i) => {
    const d = addDays(S.plan.start, i), tot = sum(day.flatMap((m) => m.items.map(([f, g]) => mac(f, g)))), log = S.food[d] || [];
    return `<details class="card day" ${i === ti ? 'open' : ''}><summary><b>${GIORNI[i]} ${fmtShort(d)}</b><span class="muted small">${f0(tot.k)} kcal · ${f0(tot.p)} g prot.</span></summary>
    ${day.map((m) => { const mm = MEAL[m.meal], mt = sum(m.items.map(([f, g]) => mac(f, g))), on = log.some((e) => e.ref === `${S.plan.start}:${i}:${m.slot}`);
      return `<div class="meal"><p class="over">${slotName(m.slot)} · ${f0(mt.k)} kcal · P ${f0(mt.p)} g</p><b>${esc(mm.n)}</b>
      <ul>${m.items.map(([f, g]) => { const fd = food(f); return `<li>${esc(fd.n)} <span>${fd.u && f === 'uova' ? `${Math.round(g / fd.u[1])} ${Math.round(g / fd.u[1]) === 1 ? 'uovo' : 'uova'}` : `${f0(g)} g`}</span></li>`; }).join('')}</ul>
      <div class="row">${mm.libero ? '' : `<button class="btn sm ghost" data-act="swapMeal" data-day="${i}" data-slot="${m.slot}">Cambia</button>`}<button class="btn sm ${on ? 'ghost' : ''}" data-act="eatPlan" data-day="${i}" data-slot="${m.slot}" data-d="${d}">${on ? '✓ Nel diario' : 'Mangiato'}</button></div></div>`; }).join('')}
    </details>`;
  }).join('')}`;
}
function shopList() {
  const t = today(), from = S.plan.start === monday(t) && S.shopFrom !== 'all' ? dow(t) : 0, tot = {};
  S.plan.days.slice(from).forEach((day) => day.forEach((m) => m.items.forEach(([f, g]) => { tot[f] = (tot[f] || 0) + g; })));
  return { from, tot };
}
const PLUR = { uovo: 'uova', vasetto: 'vasetti', mozzarella: 'mozzarelle', piadina: 'piadine', galletta: 'gallette', banana: 'banane', mela: 'mele', arancia: 'arance', kiwi: 'kiwi', pizza: 'pizze' };
const unit = (fd, n) => (n === 1 ? fd.u[0] : PLUR[fd.u[0]] || fd.u[0]);
const qtyTxt = (f, g) => {
  const fd = food(f), liq = f === 'latte' || f === 'soia_drink', u = liq ? 'ml' : 'g';
  let s = g >= 1000 ? `${f1(g / 1000)} ${liq ? 'l' : 'kg'}` : `${f0(g)} ${u}`;
  if (fd.u) { const n = Math.ceil(g / fd.u[1]); s = f === 'uova' ? `${n} uova` : `${s} · circa ${n} ${unit(fd, n)}`; }
  return s;
};
function dietaSpesa() {
  const { from, tot } = shopList(), ck = S.shop.checked, pre = S.plan.start;
  const byR = {};
  Object.entries(tot).forEach(([f, g]) => { const r = food(f).r; (byR[r] = byR[r] || []).push([f, g]); });
  return `<div class="card"><p>Tutto quello che serve per il menu ${from ? `da <b>${GIORNI[from].toLowerCase()}</b> a domenica` : 'di <b>tutta la settimana</b>'}.</p>
  <div class="row"><button class="btn sm ghost" data-act="shopFrom">${from ? 'Tutta la settimana' : 'Solo da oggi'}</button><button class="btn sm ghost" data-act="shopReset">Togli le spunte</button><button class="btn sm" data-act="shopShare">Condividi</button></div></div>
  ${F_REPARTI.map((rn, ri) => byR[ri] ? `<h3 class="gh">${rn}</h3><div class="card list">${byR[ri].sort((a, b) => food(a[0]).n.localeCompare(food(b[0]).n)).map(([f, g]) => { const on = ck[`${pre}:${f}`]; return `<label class="shop ${on ? 'on' : ''}"><input type="checkbox" data-ch="shopTog" data-k="${pre}:${f}" ${on ? 'checked' : ''}><span>${esc(food(f).n)}</span><small>${qtyTxt(f, g)}</small></label>`; }).join('')}</div>` : '').join('')}
  <h3 class="gh">Altro da comprare</h3><div class="card list">
  ${S.shop.extra.map((x) => `<div class="shop ${x.ok ? 'on' : ''}"><input type="checkbox" data-ch="extraTog" data-id="${x.id}" ${x.ok ? 'checked' : ''} aria-label="Preso"><span>${esc(x.n)}</span><button class="ic" data-act="extraDel" data-id="${x.id}" aria-label="Rimuovi">×</button></div>`).join('')}
  <div class="row inl"><input id="extraN" placeholder="es. detersivo, caffè…" aria-label="Nuovo articolo"><button class="btn" data-act="extraAdd">Aggiungi</button></div></div>`;
}
function dietaAlimenti() {
  return `<div class="card"><input data-in="foodQ" value="${esc(foodQ)}" placeholder="Cerca un alimento" aria-label="Cerca alimento"></div>
  <div class="card list" id="foodList">${foodRows()}</div>
  <details class="card"><summary><b>+ Aggiungi un alimento tuo</b></summary><form id="cf" class="form" onsubmit="return false">
  <label>Nome <input name="n" required placeholder="es. Barretta proteica"></label>
  <p class="hint">Valori per 100 g (li trovi sull'etichetta).</p>
  <div class="grid2"><label>Calorie <input name="k" inputmode="decimal"></label><label>Proteine (g) <input name="p" inputmode="decimal"></label><label>Carboidrati (g) <input name="c" inputmode="decimal"></label><label>Grassi (g) <input name="f" inputmode="decimal"></label></div>
  <button class="btn" data-act="addCustomFood" type="button">Salva alimento</button></form></details>`;
}
function foodRows() {
  const q = norm(foodQ.trim());
  return allFoods().filter((f) => !q || norm(f.n).includes(q)).map((f) => `<div class="frow"><div><b>${esc(f.n)}</b><span class="muted small">100 g · ${f0(f.k)} kcal · P ${f1(f.p)} · C ${f1(f.c)} · G ${f1(f.f)}</span></div>${f.id.startsWith('c_') ? `<button class="ic" data-act="delCustomFood" data-id="${f.id}" aria-label="Elimina">×</button>` : ''}</div>`).join('') || '<p class="muted">Nessun risultato.</p>';
}

/* scelta alimento (foglio) */
let FP = null;
function foodPicker() {
  if (!FP.f) {
    const q = norm(FP.q.trim()), res = allFoods().filter((f) => !q || norm(f.n).includes(q)).slice(0, 60);
    return `<input id="fpq" data-in="fpq" value="${esc(FP.q)}" placeholder="Cerca: pollo, yogurt, pasta…" aria-label="Cerca alimento" autocomplete="off"><div class="list" id="fpres">${res.map((f) => `<button class="lrow" data-act="fpPick" data-id="${f.id}"><div><b>${esc(f.n)}</b><span class="muted small">${f0(f.k)} kcal · P ${f1(f.p)} g per 100 g</span></div><span>+</span></button>`).join('')}</div>`;
  }
  const f = food(FP.f), quick = f.u ? [1, 2, 3].map((n) => [n * f.u[1], `${n} ${unit(f, n)}`]) : [[50, '50 g'], [100, '100 g'], [150, '150 g'], [200, '200 g']];
  return `<p><b>${esc(f.n)}</b></p><div class="chips">${quick.map(([g, l]) => `<button class="chip" data-act="fpQ" data-g="${g}">${esc(l)}</button>`).join('')}</div>
  <div class="grid2"><label>Grammi <input id="fpg" data-in="fpg" inputmode="decimal" value="${FP.g || ''}"></label>
  <label>Pasto <select id="fps">${['col', 'pra', 'spu', 'cen'].map((s) => opt(s, s === 'spu' ? 'Spuntino' : F_SLOTS[s], FP.s)).join('')}</select></label></div>
  <p class="muted" id="fpPrev">${fpPrev()}</p><div class="row"><button class="btn ghost" data-act="fpBack">Indietro</button><button class="btn" data-act="fpAdd">Aggiungi</button></div>`;
}
const fpPrev = () => { const m = mac(FP.f, FP.g || 0); return `${f0(m.k)} kcal · P ${f0(m.p)} g · C ${f0(m.c)} g · G ${f0(m.f)} g`; };

/* ---------- vista: progressi ---------- */
let wRange = 90, mKey = 'vita', fEx = null;
const MIS = [['vita', 'Vita (all\'ombelico)'], ['fianchi', 'Fianchi'], ['petto', 'Petto'], ['braccio', 'Braccio (contratto)'], ['coscia', 'Coscia'], ['collo', 'Collo']];
function bodyFat(m) {
  const p = S.profile; if (!m || !m.vita || !m.collo) return null;
  if (p.sesso === 'M') return m.vita > m.collo ? 495 / (1.0324 - 0.19077 * Math.log10(m.vita - m.collo) + 0.15456 * Math.log10(p.altezza)) - 450 : null;
  return m.fianchi ? 495 / (1.29579 - 0.35004 * Math.log10(m.vita + m.fianchi - m.collo) + 0.221 * Math.log10(p.altezza)) - 450 : null;
}
function viewProgressi(sub = 'peso') {
  const nav = subnav('progressi', [['peso', 'Peso'], ['misure', 'Misure'], ['forza', 'Forza'], ['foto', 'Foto']], sub || 'peso');
  const body = { peso: progPeso, misure: progMisure, forza: progForza, foto: progFoto }[sub || 'peso'] || progPeso;
  return `<div class="wrap"><h1>Progressi</h1>${nav}${body()}</div>`;
}
function progPeso() {
  const from = wRange ? addDays(today(), -wRange) : '0000', pts = S.weights.filter((w) => w.d >= from).map((w) => ({ x: w.d, y: w.kg }));
  const lw = lastWeight(), first = S.weights[0], m30 = S.weights.find((w) => w.d >= addDays(today(), -30)), T = targets();
  const tile = (l, v, s = '') => `<div class="tile"><span>${l}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`;
  const dlt = (a, b) => (a && b ? `${a.kg - b.kg > 0 ? '+' : ''}${f1(a.kg - b.kg)} kg` : '—');
  return `<div class="chips">${[[30, '30 giorni'], [90, '90 giorni'], [0, 'Tutto']].map(([k, l]) => `<button class="chip ${wRange === k ? 'on' : ''}" data-act="wRange" data-k="${k}">${l}</button>`).join('')}</div>
  <div class="tiles">${tile('Peso attuale', lw ? `${f1(lw.kg)} kg` : '—')}${tile('Ultimi 30 giorni', dlt(lw, m30))}${tile('Dall\'inizio', dlt(lw, first), first ? `dal ${fmtShort(first.d)}` : '')}${tile('IMC', f1(T.bmi), T.bmi < 18.5 ? 'sottopeso' : T.bmi < 25 ? 'normopeso' : T.bmi < 30 ? 'sovrappeso' : 'obesità')}</div>
  <div class="card"><h3>Andamento del peso</h3>${chartBox('peso', { points: pts, unit: 'kg', label: 'Grafico del peso', empty: 'Registra il peso per vedere il grafico.' })}</div>
  <div class="card form"><h3>Aggiungi una pesata</h3><div class="grid2"><label>Data <input type="date" id="wd" value="${today()}" max="${today()}"></label><label>Peso (kg) <input id="wk" inputmode="decimal"></label></div><button class="btn" data-act="addWeight">Salva</button></div>
  ${S.weights.length ? `<details class="card"><summary><b>Tutte le pesate</b></summary><div class="list">${S.weights.slice().reverse().map((w) => `<div class="frow"><div><b>${f1(w.kg)} kg</b><span class="muted small">${fmtD(w.d)}</span></div><button class="ic" data-act="delWeight" data-d="${w.d}" aria-label="Elimina">×</button></div>`).join('')}</div></details>` : ''}`;
}
function progMisure() {
  const lm = S.measures[S.measures.length - 1], fm = S.measures[0], bf = bodyFat(lm), lbl = Object.fromEntries(MIS);
  const pts = S.measures.filter((m) => m[mKey]).map((m) => ({ x: m.d, y: m[mKey] }));
  return `<div class="tiles">${MIS.slice(0, 4).map(([k, l]) => `<div class="tile"><span>${l.split(' ')[0]}</span><b>${lm && lm[k] ? `${f1(lm[k])} cm` : '—'}</b>${lm && fm && lm[k] && fm[k] && lm !== fm ? `<small>${lm[k] - fm[k] > 0 ? '+' : ''}${f1(lm[k] - fm[k])} cm dall'inizio</small>` : ''}</div>`).join('')}
  <div class="tile"><span>Massa grassa stimata</span><b>${bf ? `${f1(bf)} %` : '—'}</b><small>${bf ? 'metodo US Navy' : 'servono vita e collo' + (S.profile.sesso === 'F' ? ' e fianchi' : '')}</small></div></div>
  <div class="card"><div class="ch"><h3>Andamento</h3><select data-ch="mKey" aria-label="Misura">${MIS.map(([k, l]) => opt(k, l, mKey)).join('')}</select></div>${chartBox('mis', { points: pts, unit: 'cm', label: `Grafico ${lbl[mKey]}`, empty: 'Aggiungi le misure per vedere il grafico.' })}</div>
  <div class="card form"><h3>Nuove misure</h3><p class="hint">Una volta a settimana, al mattino, con un metro da sarta. Lascia vuoto quello che non misuri.</p>
  <label>Data <input type="date" id="md" value="${today()}" max="${today()}"></label>
  <div class="grid2">${MIS.map(([k, l]) => `<label>${l} <input id="m_${k}" inputmode="decimal" placeholder="${lm && lm[k] ? f1(lm[k]) : 'cm'}"></label>`).join('')}</div>
  <button class="btn" data-act="addMeasure">Salva misure</button></div>
  ${S.measures.length ? `<details class="card"><summary><b>Storico misure</b></summary><div class="list">${S.measures.slice().reverse().map((m) => `<div class="frow"><div><b>${fmtD(m.d)}</b><span class="muted small">${MIS.filter(([k]) => m[k]).map(([k, l]) => `${l.split(' ')[0]} ${f1(m[k])}`).join(' · ')}</span></div><button class="ic" data-act="delMeasure" data-d="${m.d}" aria-label="Elimina">×</button></div>`).join('')}</div></details>` : ''}`;
}
function progForza() {
  const ids = [...new Set(S.sessions.filter((s) => s.mode === 'sets').flatMap((s) => s.ex.map((x) => x.ex)))].filter((id) => EX[id]);
  if (!ids.length) return '<div class="card"><p class="muted">Completa qualche allenamento con le serie: qui vedrai come crescono i tuoi carichi esercizio per esercizio.</p></div>';
  if (!fEx || !ids.includes(fEx)) fEx = ids[0];
  const h = exHistory(fEx), u = bestUnit(fEx, h.flatMap((x) => x.sets)), best = h.reduce((a, b) => (b.y > (a ? a.y : -1) ? b : a), null);
  const what = u === 'kg' ? 'Massimale stimato (1 ripetizione)' : u === 's' ? 'Tenuta migliore' : 'Ripetizioni migliori';
  return `<div class="card"><label>Esercizio <select data-ch="fEx">${ids.map((id) => opt(id, EX[id].n, fEx)).join('')}</select></label></div>
  <div class="tiles"><div class="tile"><span>Record</span><b>${best ? `${f1(best.y)} ${u}` : '—'}</b><small>${best ? fmtShort(best.x) : ''}</small></div><div class="tile"><span>Sessioni</span><b>${h.length}</b></div></div>
  <div class="card"><h3>${what}</h3>${chartBox('forza', { points: h.map(({ x, y }) => ({ x, y })), unit: u, label: `${what}: ${EX[fEx].n}` })}
  <p class="hint">${u === 'kg' ? 'Calcolato dalla serie migliore di ogni allenamento (formula di Epley): sale se aumenti carico o ripetizioni.' : ''}</p></div>
  <div class="card list">${h.slice().reverse().map((x) => `<div class="frow"><div><b>${fmtD(x.x)}</b><span class="muted small">${setsTxt(x.sets)}</span></div></div>`).join('')}</div>`;
}
let fotoView = 'Fronte';
function progFoto() {
  return `<div class="card"><p>Le foto mostrano i cambiamenti che la bilancia non vede. Stessa luce, stessa posizione, ogni 2-4 settimane.</p>
  <div class="row"><select id="fv" aria-label="Inquadratura">${['Fronte', 'Lato', 'Retro'].map((v) => opt(v, v, fotoView)).join('')}</select>
  <label class="btn">Scatta o scegli foto<input type="file" accept="image/*" data-ch="addPhoto" hidden></label></div>
  <p class="hint">Le foto restano solo su questo telefono e non entrano nel backup.</p></div>
  <div id="fotoBox"><p class="muted">Caricamento…</p></div>`;
}
const URLS = [];
async function fillPhotos() {
  const box = $('#fotoBox'); if (!box) return;
  let all = [];
  try { all = await DB.all(); } catch (e) { box.innerHTML = '<p class="muted">Le foto non sono disponibili in questo browser.</p>'; return; }
  URLS.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const u = (b) => { const x = URL.createObjectURL(b); URLS.push(x); return x; };
  all.sort((a, b) => (a.d < b.d ? 1 : -1));
  if (!all.length) { box.innerHTML = '<div class="card"><p class="muted">Ancora nessuna foto.</p></div>'; return; }
  const cmp = ['Fronte', 'Lato', 'Retro'].map((v) => { const l = all.filter((x) => x.view === v); return l.length > 1 ? [l[l.length - 1], l[0]] : null; }).filter(Boolean);
  box.innerHTML = `${cmp.map(([a, b]) => `<div class="card"><h3>${a.view}: prima e adesso</h3><div class="cmp"><figure><img src="${u(a.blob)}" alt="${a.view} ${fmtShort(a.d)}"><figcaption>${fmtD(a.d)}</figcaption></figure><figure><img src="${u(b.blob)}" alt="${b.view} ${fmtShort(b.d)}"><figcaption>${fmtD(b.d)}</figcaption></figure></div></div>`).join('')}
  <div class="pgrid">${all.map((x) => `<figure><img src="${u(x.blob)}" alt="${x.view} ${fmtShort(x.d)}" loading="lazy"><figcaption>${x.view} · ${fmtShort(x.d)} <button class="ic" data-act="delPhoto" data-id="${x.id}" aria-label="Elimina foto">×</button></figcaption></figure>`).join('')}</div>`;
}

/* ---------- vista: profilo ---------- */
function viewProfilo() {
  const p = S.profile, T = targets(), st = S.settings;
  return `<div class="wrap"><h1>Profilo</h1>
  <div class="card"><h3>I tuoi numeri</h3><div class="tiles in">
    <div class="tile"><span>Calorie</span><b>${f0(T.kcal)}</b><small>kcal al giorno</small></div><div class="tile"><span>Proteine</span><b>${T.p} g</b></div><div class="tile"><span>Carboidrati</span><b>${T.c} g</b></div><div class="tile"><span>Grassi</span><b>${T.f} g</b></div></div>
    <p class="hint">Metabolismo basale ${f0(T.bmr)} kcal · consumo giornaliero stimato ${f0(T.tdee)} kcal${p.adj ? ` · correzione del coach ${p.adj > 0 ? '+' : ''}${p.adj} kcal` : ''}. Non scendiamo mai sotto ${f0(T.floor)} kcal.</p>
    <div class="grid2"><label>Calorie fisse (facoltativo) <input id="kman" inputmode="numeric" value="${p.kcalMan || ''}" placeholder="automatico"></label><div class="row end"><button class="btn sm ghost" data-act="saveKman">Applica</button>${p.adj ? '<button class="btn sm ghost" data-act="resetAdj">Azzera correzione</button>' : ''}</div></div>
  </div>
  <form id="pf" class="card form" onsubmit="return false"><h3>Dati e preferenze</h3>${profileFields(p, false)}<button class="btn" data-act="profSave" type="button">Salva e aggiorna il menu</button></form>
  <div class="card form"><h3>Impostazioni</h3>
    <label class="ck"><input type="checkbox" data-ch="set" data-k="sound" ${st.sound ? 'checked' : ''}> Suoni del timer</label>
    <label class="ck"><input type="checkbox" data-ch="set" data-k="voice" ${st.voice ? 'checked' : ''}> Voce guida (annuncia gli esercizi)</label>
    <label class="ck"><input type="checkbox" data-ch="set" data-k="vibra" ${st.vibra ? 'checked' : ''}> Vibrazione</label>
    <label>Tema <select data-ch="theme">${opt('auto', 'Come il telefono', st.theme)}${opt('light', 'Chiaro', st.theme)}${opt('dark', 'Scuro', st.theme)}</select></label></div>
  <div class="card"><h3>Backup</h3><p class="muted small">I dati sono solo su questo telefono: salva un backup ogni tanto (per esempio su Google Drive) o prima di cambiare telefono.</p>
    <div class="row"><button class="btn sm" data-act="exportData">Scarica backup</button><label class="btn sm ghost">Ripristina backup<input type="file" accept="application/json,.json" data-ch="importData" hidden></label></div></div>
  <div class="card"><p class="hint">Le indicazioni dell'app sono generali e non sostituiscono il parere di un medico o di un nutrizionista: se hai patologie, dolori o prendi farmaci, chiedi prima a loro.</p>
  <button class="btn link danger" data-act="resetAll">Cancella tutti i dati</button></div></div>`;
}

/* ---------- player dell'allenamento ---------- */
const P = { open: false, iv: null, summary: null, lock: null, beepAt: -1 };
async function wake() { try { if (navigator.wakeLock && !P.lock) { P.lock = await navigator.wakeLock.request('screen'); P.lock.addEventListener('release', () => { P.lock = null; }); } } catch (e) { P.lock = null; } }
function unwake() { try { if (P.lock) P.lock.release(); } catch (e) { /* già rilasciato */ } P.lock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && P.open) { wake(); tick(); } });

function buildPhases(t) {
  const ph = [{ k: 'prep', d: 10, ex: t.items[0].ex }];
  for (let r = 1; r <= t.rounds; r++) {
    t.items.forEach((it, i) => {
      ph.push({ k: 'work', d: t.work, ex: it.ex, r, i });
      const last = i === t.items.length - 1;
      if (!last && t.restEx) ph.push({ k: 'rest', d: t.restEx, ex: t.items[i + 1].ex, r, i });
      else if (last && r < t.rounds && t.restRound) ph.push({ k: 'rest', d: t.restRound, ex: t.items[0].ex, r, i, round: true });
    });
  }
  return ph;
}
function startSession(id) {
  const t = getTpl(id); if (!t) return;
  audio();
  if (S.active) { if (S.active.tplId === id || !confirm(`C'è già un allenamento in corso (${S.active.name}). Vuoi abbandonarlo e iniziare questo?`)) { openPlayer(); return; } }
  if (t.mode === 'log') { logSheet(t); return; }
  if (!t.items || !t.items.length) { toast('La scheda è vuota: aggiungi qualche esercizio.'); return; }
  const a = { tplId: t.id, name: t.n, mode: t.mode, date: today(), start: Date.now(), idx: 0, rest: null, work: null };
  if (t.mode === 'circuit') {
    a.c = { phases: buildPhases(t), pi: 0, endAt: Date.now() + 10000, paused: false, left: 0 };
    say(`Si parte. Primo esercizio: ${EX[t.items[0].ex].n}`);
  } else {
    a.ex = t.items.filter((it) => EX[it.ex]).map((it) => {
      const last = lastPerf(it.ex), sug = suggest(it, last), e = EX[it.ex], lo = parseInt(it.reps, 10) || 10;
      return { ex: it.ex, t: { sets: it.sets, reps: it.reps, secs: it.secs, rest: it.rest }, last, sug, sets: Array.from({ length: it.sets }, (_, j) => ({ kg: e.e === 'corpo' ? '' : sug && sug.kg ? sug.kg : last && last.sets[j] ? last.sets[j].kg || '' : '', reps: last && last.sets[j] && !(sug && sug.kg > (last.sets[j].kg || 0)) ? last.sets[j].reps : lo, secs: it.secs || (last && last.sets[j] && last.sets[j].secs) || 30, done: false })) };
    });
  }
  S.active = a; save(); closeSheet(); openPlayer();
}
function openPlayer() { if (!S.active && !P.summary) return; P.open = true; $('#player').hidden = false; document.body.classList.add('noscroll'); wake(); if (!P.iv) P.iv = setInterval(tick, 250); renderPlayer(); }
function closePlayer() { P.open = false; P.summary = null; $('#player').hidden = true; document.body.classList.remove('noscroll'); clearInterval(P.iv); P.iv = null; unwake(); render(); }
const ring = (rem, tot, lbl) => { const C = 2 * Math.PI * 88, off = C * (1 - clamp(tot ? rem / tot : 0, 0, 1)); return `<div class="ring"><svg viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="88" class="rt"/><circle cx="100" cy="100" r="88" class="rf" id="ringC" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 100 100)"/></svg><div class="rv"><b id="ringT">${clock(rem)}</b>${lbl ? `<span>${lbl}</span>` : ''}</div></div>`; };
const clock = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : String(s));
const elapsed = () => { const s = Math.floor((Date.now() - S.active.start) / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };

function renderPlayer() {
  const el = $('#player');
  if (P.summary) { el.innerHTML = summaryView(P.summary); return; }
  const a = S.active; if (!a) { closePlayer(); return; }
  el.innerHTML = `<div class="ph"><button class="ic" data-act="pClose" aria-label="Riduci">⌄</button><div><b>${esc(a.name)}</b><span id="pEl">${elapsed()}</span></div><button class="btn sm" data-act="pFinish">Termina</button></div>${a.mode === 'circuit' ? circuitView(a) : setsView(a)}`;
}
function setsView(a) {
  const cur = a.ex[a.idx], e = EX[cur.ex], next = cur.sets.findIndex((s) => !s.done);
  const tgt = e.t === 'time' ? `${cur.t.sets} × ${cur.t.secs}s` : `${cur.t.sets} × ${cur.t.reps}${e.lato ? ' per lato' : ''}`;
  const overlay = a.work ? `<div class="rest work"><p class="over">${esc(e.n)} · serie ${a.work.j + 1}</p>${ring(Math.max(0, Math.ceil((a.work.endAt - Date.now()) / 1000)), a.work.total, 'tieni duro')}<div class="row"><button class="btn ghost" data-act="pWorkStop">Ho finito</button></div></div>`
    : a.rest ? `<div class="rest"><p class="over">Recupero</p>${ring(Math.max(0, Math.ceil((a.rest.endAt - Date.now()) / 1000)), a.rest.total)}<p class="nxt">Poi: <b>${esc(a.rest.next)}</b></p><div class="row"><button class="btn ghost" data-act="pRestAdd">+15 s</button><button class="btn" data-act="pRestSkip">Salta</button></div></div>` : '';
  return `<div class="pb">
  <div class="exchips">${a.ex.map((x, i) => `<button class="exchip ${i === a.idx ? 'on' : ''} ${x.sets.every((s) => s.done) ? 'ok' : ''}" data-act="pGo" data-i="${i}" aria-label="Esercizio ${i + 1}: ${esc(EX[x.ex].n)}">${x.sets.every((s) => s.done) ? '✓' : i + 1}</button>`).join('')}</div>
  <p class="over">${esc(e.m)} · esercizio ${a.idx + 1} di ${a.ex.length}</p><h2 class="exn">${esc(e.n)}</h2>
  <p class="tgt">${tgt} · recupero ${cur.t.rest}s</p>
  <details class="cues"><summary>Come si fa</summary><ol>${e.c.map((c) => `<li>${esc(c)}</li>`).join('')}</ol></details>
  <p class="muted small">${cur.last ? `Ultima volta (${fmtShort(cur.last.date)}): ${setsTxt(cur.last.sets)}` : 'Prima volta: scegli un carico che ti lasci 1-2 ripetizioni di margine a fine serie.'}</p>
  ${cur.sug ? `<p class="sug">${esc(cur.sug.txt)}</p>` : ''}
  <div class="sets"><div class="sethead"><span>#</span>${e.t === 'time' ? '<span>secondi</span><span></span>' : `<span>${e.e === 'corpo' ? '' : 'kg'}</span><span>ripetizioni</span>`}<span></span></div>
  ${cur.sets.map((s, j) => `<div class="setrow ${s.done ? 'done' : ''} ${j === next ? 'next' : ''}"><span class="sn">${j + 1}</span>
    ${e.t === 'time' ? `<input inputmode="numeric" value="${esc(s.secs)}" data-in="pSet" data-j="${j}" data-k="secs" aria-label="Secondi serie ${j + 1}"><button class="btn sm ghost" data-act="pWork" data-j="${j}">▶ Via</button>`
    : `${e.e === 'corpo' ? '<span class="muted small">corpo</span>' : `<input inputmode="decimal" value="${esc(s.kg)}" placeholder="kg" data-in="pSet" data-j="${j}" data-k="kg" aria-label="Chili serie ${j + 1}">`}<input inputmode="numeric" value="${esc(s.reps)}" data-in="pSet" data-j="${j}" data-k="reps" aria-label="Ripetizioni serie ${j + 1}">`}
    <button class="chk" data-act="pDone" data-j="${j}" aria-pressed="${s.done}" aria-label="Serie ${j + 1} fatta">✓</button></div>`).join('')}</div>
  <div class="row spread"><button class="btn ghost" data-act="pGo" data-i="${a.idx - 1}" ${a.idx ? '' : 'disabled'}>‹ Precedente</button><button class="btn ghost" data-act="pGo" data-i="${a.idx + 1}" ${a.idx < a.ex.length - 1 ? '' : 'disabled'}>Successivo ›</button></div>
  </div>${overlay}`;
}
function circuitView(a) {
  const c = a.c, ph = c.phases[c.pi], e = EX[ph.ex], nWork = c.phases.filter((p) => p.k === 'work').length;
  const rem = Math.max(0, Math.ceil(((c.paused ? c.left : c.endAt - Date.now())) / 1000));
  const nxt = c.phases.slice(c.pi + 1).find((p) => p.k === 'work'), t = getTpl(a.tplId) || { rounds: 1, items: [] };
  const lbl = { prep: 'Preparati', work: 'Vai!', rest: ph.round ? 'Pausa tra i giri' : 'Recupero' }[ph.k];
  return `<div class="pb circ ${ph.k}"><p class="over">${ph.r ? `Giro ${ph.round ? ph.r + 1 : ph.r} di ${t.rounds} · esercizio ${ph.k === 'rest' ? ((ph.i + 1) % t.items.length) + 1 : ph.i + 1} di ${t.items.length}` : 'Si parte tra poco'}</p>
  <p class="phase">${lbl}</p>${ring(rem, ph.d)}
  <h2 class="exn">${ph.k === 'work' ? esc(e.n) : `Prossimo: ${esc(e.n)}`}</h2>
  ${ph.k === 'work' && nxt ? `<p class="muted">Poi: ${esc(EX[nxt.ex].n)}</p>` : ''}
  <details class="cues"><summary>Come si fa</summary><ol>${e.c.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></details>
  <div class="ctl"><button class="ic big" data-act="cPrev" aria-label="Fase precedente">⏮</button><button class="ic big main" data-act="cPause" aria-label="${c.paused ? 'Riprendi' : 'Pausa'}">${c.paused ? '▶' : '❚❚'}</button><button class="ic big" data-act="cNext" aria-label="Salta">⏭</button></div>
  <div class="cprog"><i style="width:${(c.phases.slice(0, c.pi).filter((p) => p.k === 'work').length / nWork) * 100}%"></i></div></div>`;
}
function updRing(rem, tot) { const t = $('#ringT'), c = $('#ringC'); if (t) t.textContent = clock(rem); if (c) { const C = 2 * Math.PI * 88; c.setAttribute('stroke-dashoffset', (C * (1 - clamp(tot ? rem / tot : 0, 0, 1))).toFixed(1)); } }
function countdown(rem) { if (rem <= 3 && rem > 0 && P.beepAt !== rem) { P.beepAt = rem; beep(660, 0.1, 0.2); } }
function tick() {
  const a = S.active; if (!P.open || !a || P.summary) return;
  const pe = $('#pEl'); if (pe) pe.textContent = elapsed();
  const now = Date.now();
  if (a.mode === 'circuit') {
    const c = a.c; if (c.paused) return;
    let changed = false;
    while (now >= c.endAt) { c.pi++; changed = true; if (c.pi >= c.phases.length) { beep(990, 0.5); buzz([200, 100, 200]); say('Finito! Ottimo lavoro.'); finishSession(true); return; } c.endAt += c.phases[c.pi].d * 1000; }
    if (changed) { cue(c.phases[c.pi]); save(); renderPlayer(); return; }
    const rem = Math.ceil((c.endAt - now) / 1000); updRing(rem, c.phases[c.pi].d); countdown(rem);
    return;
  }
  const tm = a.work || a.rest; if (!tm) return;
  const rem = Math.ceil((tm.endAt - now) / 1000);
  if (rem <= 0) { if (a.work) workDone(); else { a.rest = null; beep(990, 0.35); buzz([150, 80, 150]); if (S.settings.voice) say('Via, nuova serie'); save(); renderPlayer(); } return; }
  updRing(rem, tm.total); countdown(rem);
}
function cue(ph) {
  beep(ph.k === 'work' ? 990 : 520, 0.3); buzz(ph.k === 'work' ? [120, 60, 120] : 200);
  if (ph.k === 'work') say(EX[ph.ex].n); else if (ph.k === 'rest') say(`Recupero. Poi, ${EX[ph.ex].n}`);
}
function startRest(secs, next) { const a = S.active; if (!secs) return; a.rest = { endAt: Date.now() + secs * 1000, total: secs, next }; P.beepAt = -1; }
function markDone(j) {
  const a = S.active, cur = a.ex[a.idx], s = cur.sets[j];
  s.done = !s.done;
  if (!s.done) { save(); renderPlayer(); return; }
  if (s.reps === '' || s.reps == null) s.reps = parseInt(cur.t.reps, 10) || 10;
  if (j + 1 < cur.sets.length && !cur.sets[j + 1].done) {
    const n = cur.sets[j + 1]; if (n.kg === '' && s.kg !== '') n.kg = s.kg;
    startRest(cur.t.rest, `serie ${j + 2} di ${cur.sets.length}`);
  } else if (cur.sets.every((x) => x.done)) {
    const ni = a.ex.findIndex((x, i) => i > a.idx && x.sets.some((y) => !y.done));
    const nj = ni < 0 ? a.ex.findIndex((x) => x.sets.some((y) => !y.done)) : ni;
    if (nj >= 0) { startRest(cur.t.rest, EX[a.ex[nj].ex].n); a.idx = nj; if (S.settings.voice) setTimeout(() => say(`Recupero. Poi, ${EX[a.ex[nj].ex].n}`), 50); }
    else { beep(990, 0.4); buzz([200, 100, 200]); toast('Ultima serie fatta! Premi Termina per salvare.'); }
  }
  save(); renderPlayer();
}
function workDone() {
  const a = S.active, j = a.work.j, cur = a.ex[a.idx];
  cur.sets[j].secs = Math.max(1, Math.round((Math.min(Date.now(), a.work.endAt) - (a.work.endAt - a.work.total * 1000)) / 1000));
  a.work = null; beep(990, 0.3); buzz(200); cur.sets[j].done = false; markDone(j);
}
function finishSession(auto) {
  const a = S.active, end = Date.now();
  let ex;
  if (a.mode === 'circuit') {
    const done = a.c.phases.slice(0, a.c.pi).filter((p) => p.k === 'work'), by = {};
    done.forEach((p) => { (by[p.ex] = by[p.ex] || []).push({ kg: 0, reps: 0, secs: p.d }); });
    ex = Object.entries(by).map(([id, sets]) => ({ ex: id, sets }));
  } else {
    ex = a.ex.map((x) => ({ ex: x.ex, sets: x.sets.filter((s) => s.done).map((s) => ({ kg: num(s.kg) || 0, reps: num(s.reps) || 0, secs: EX[x.ex].t === 'time' ? num(s.secs) || 0 : 0 })) })).filter((x) => x.sets.length);
  }
  if (!ex.length) {
    if (!auto && !confirm('Non hai completato nessuna serie. Esci senza salvare?')) return;
    S.active = null; save(); closePlayer(); return;
  }
  if (!auto && a.mode === 'sets' && a.ex.some((x) => x.sets.some((s) => !s.done)) && !confirm('Alcune serie non sono segnate come fatte. Salvo solo quelle completate?')) return;
  const prs = a.mode === 'sets' ? ex.map((x) => { const prev = S.sessions.filter((s) => s.mode === 'sets').flatMap((s) => (s.ex.find((y) => y.ex === x.ex) || { sets: [] }).sets); const b = bestOf(x.ex, x.sets); return prev.length && b > bestOf(x.ex, prev) ? { ex: x.ex, v: b, u: bestUnit(x.ex, x.sets) } : null; }).filter(Boolean) : [];
  const vol = ex.reduce((t, x) => t + x.sets.reduce((u, s) => u + s.kg * s.reps, 0), 0);
  const sess = { id: uid(), date: a.date, tpl: a.tplId, n: a.name, mode: a.mode, start: a.start, dur: Math.max(1, Math.round((end - a.start) / 60000)), ex, vol: Math.round(vol) };
  S.sessions.push(sess); S.active = null; save();
  P.summary = { sess, prs }; renderPlayer();
}
function summaryView({ sess, prs }) {
  const nSets = sess.ex.reduce((a, x) => a + x.sets.length, 0);
  return `<div class="pb sum"><p class="over">Allenamento completato</p><h2 class="exn">${esc(sess.n)}</h2>
  <div class="tiles"><div class="tile"><span>Durata</span><b>${sess.dur} min</b></div><div class="tile"><span>${sess.mode === 'circuit' ? 'Intervalli' : 'Serie'}</span><b>${nSets}</b></div>${sess.vol ? `<div class="tile"><span>Volume</span><b>${f0(sess.vol)} kg</b></div>` : ''}</div>
  ${prs.length ? `<div class="card pr"><h3>Nuovi record</h3>${prs.map((p) => `<p>${esc(EX[p.ex].n)}: <b>${f1(p.v)} ${p.u}</b></p>`).join('')}</div>` : ''}
  <p class="muted">Adesso: un pasto con 30-40 g di proteine entro un paio d'ore e un bel bicchiere d'acqua.</p>
  <button class="btn big" data-act="pDoneClose">Chiudi</button></div>`;
}
function logSheet(t) {
  openSheet(t.n, `<form id="lf" class="form" onsubmit="return false"><p class="muted">${esc(t.target || '')}</p>
  <div class="grid2"><label>Data <input type="date" name="d" value="${today()}" max="${today()}"></label><label>Minuti <input name="min" inputmode="numeric" value="${t.id === 'calcetto' ? 60 : 40}"></label>
  ${t.id === 'camminata' ? '<label>Km (facoltativo) <input name="km" inputmode="decimal"></label><label>Passi (facoltativo) <input name="passi" inputmode="numeric"></label>' : ''}</div>
  <label>Note <input name="note" placeholder="Com'è andata?"></label>
  <button class="btn" data-act="logSave" data-id="${t.id}" type="button">Salva</button></form>`);
}

/* ---------- azioni (click) ---------- */
const A = {
  closeSheet,
  onbSave() {
    const f = $('#pf'), p = readProfile(f);
    if (!p.eta || !p.altezza || !p.peso) { toast('Inserisci età, altezza e peso.'); return; }
    if (p.eta < 14 || p.eta > 90 || p.altezza < 120 || p.altezza > 230 || p.peso < 35 || p.peso > 250) { toast('Controlla età, altezza e peso.'); return; }
    p.adj = 0; S.profile = p; const pr = new FormData(f).get('preset');
    S.weekPreset = pr; S.week = F_WEEKS[pr].d.slice();
    S.weights = [{ d: today(), kg: p.peso }];
    S.plan = genPlan(monday(today())); save(); location.hash = '#oggi'; render();
    toast('Piano pronto!');
  },
  profSave() {
    const p = readProfile($('#pf'), S.profile);
    if (!p.eta || !p.altezza) { toast('Inserisci età e altezza.'); return; }
    S.profile = p; S.plan = genPlan(monday(today())); save(); render(); toast('Profilo salvato, menu aggiornato.');
  },
  saveKman() { const v = num($('#kman').value); S.profile.kcalMan = v && v >= 1000 ? Math.round(v) : null; if (v && v < 1000) toast('Sotto le 1.000 kcal non è sicuro: uso il calcolo automatico.'); S.plan = genPlan(monday(today())); save(); render(); },
  resetAdj() { S.profile.adj = 0; S.plan = genPlan(monday(today())); save(); render(); },
  applyAdj(el) { S.profile.adj = (S.profile.adj || 0) + Number(el.dataset.v); S.plan = genPlan(monday(today())); save(); render(); toast(`Calorie aggiornate: ${f0(targets().kcal)} kcal. Menu ricalcolato.`); },
  quickWeight() { const v = num($('#qw').value); if (!v || v < 30 || v > 300) { toast('Scrivi il peso in kg, es. 78,4'); return; } setWeight(today(), v); render(); toast('Peso salvato'); },
  addWeight() { const d = $('#wd').value, v = num($('#wk').value); if (!d || !v || v < 30 || v > 300) { toast('Controlla data e peso.'); return; } setWeight(d, v); render(); },
  delWeight(el) { if (!confirm('Eliminare questa pesata?')) return; S.weights = S.weights.filter((w) => w.d !== el.dataset.d); save(); render(); },
  wRange(el) { wRange = Number(el.dataset.k); render(); },
  addMeasure() {
    const d = $('#md').value, m = { d }; let any = false;
    MIS.forEach(([k]) => { const v = num($(`#m_${k}`).value); if (v && v > 10 && v < 250) { m[k] = v; any = true; } });
    if (!d || !any) { toast('Inserisci almeno una misura in cm.'); return; }
    S.measures = S.measures.filter((x) => x.d !== d); S.measures.push(m); S.measures.sort((a, b) => (a.d < b.d ? -1 : 1)); save(); render(); toast('Misure salvate');
  },
  delMeasure(el) { if (!confirm('Eliminare queste misure?')) return; S.measures = S.measures.filter((x) => x.d !== el.dataset.d); save(); render(); },
  water(el) { const t = today(); S.water[t] = Math.max(0, (S.water[t] || 0) + Number(el.dataset.d)); save(); render(); },
  start(el) { startSession(el.dataset.id); },
  pickWorkout() { openSheet('Scegli l\'allenamento', `<div class="list">${allTpls().map((t) => `<button class="lrow" data-act="start" data-id="${t.id}"><div><b>${esc(t.n)}</b><span class="muted small">${esc(tplSummary(t))} · ~${tplMinutes(t)} min</span></div><span>›</span></button>`).join('')}</div>`); },
  resume() { openPlayer(); },
  logSave(el) {
    const fd = new FormData($('#lf')), t = getTpl(el.dataset.id), min = num(fd.get('min'));
    if (!min) { toast('Inserisci i minuti.'); return; }
    const d = fd.get('d') || today();
    S.sessions.push({ id: uid(), date: d, tpl: t.id, n: t.n, mode: 'log', start: parse(d).getTime() + 12 * 36e5, dur: Math.round(min), km: num(fd.get('km')) || 0, passi: num(fd.get('passi')) || 0, note: String(fd.get('note') || '').slice(0, 200), ex: [] });
    S.sessions.sort((a, b) => a.start - b.start); save(); closeSheet(); render(); toast('Attività salvata');
  },
  sessInfo(el) {
    const s = S.sessions.find((x) => x.id === el.dataset.id); if (!s) return;
    openSheet(s.n, `<p class="muted">${fmtD(s.date)} · ${s.dur} min${s.vol ? ` · volume ${f0(s.vol)} kg` : ''}${s.km ? ` · ${f1(s.km)} km` : ''}${s.passi ? ` · ${f0(s.passi)} passi` : ''}</p>
    ${s.note ? `<p>${esc(s.note)}</p>` : ''}<div class="list">${s.ex.map((x) => `<div class="frow"><div><b>${esc(EX[x.ex] ? EX[x.ex].n : x.ex)}</b><span class="muted small">${setsTxt(x.sets)}</span></div></div>`).join('')}</div>
    <button class="btn link danger" data-act="delSess" data-id="${s.id}">Elimina questo allenamento</button>`);
  },
  delSess(el) { if (!confirm('Eliminare questo allenamento dal diario?')) return; S.sessions = S.sessions.filter((x) => x.id !== el.dataset.id); save(); closeSheet(); render(); },
  exFilter(el) { exFilter = el.dataset.k; render(); },
  exInfo(el) {
    const e = EX[el.dataset.id], h = exHistory(e.id);
    CHARTS = {};
    openSheet(e.n, `<p class="muted">${e.m} · ${{ corpo: 'Corpo libero', manubri: 'Manubri', palestra: 'Palestra' }[e.e]}${e.lato ? ' · per lato' : ''}</p><ol class="cuel">${e.c.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
    ${h.length ? `<h3>I tuoi progressi</h3>${chartBox('exs', { points: h.map(({ x, y }) => ({ x, y })), unit: bestUnit(e.id, h.flatMap((x) => x.sets)), label: `Progressi ${e.n}` })}` : ''}`, drawCharts);
  },
  newTpl() { const id = `u_${uid()}`; EDIT = { id, n: 'La mia scheda', luogo: 'Casa', mode: 'sets', items: [], work: 40, restEx: 20, rounds: 3, restRound: 60 }; location.hash = `#allena/edit/${id}`; },
  edMove(el) { const i = Number(el.dataset.i), j = i + Number(el.dataset.d); if (j < 0 || j >= EDIT.items.length) return; [EDIT.items[i], EDIT.items[j]] = [EDIT.items[j], EDIT.items[i]]; render(); },
  edDel(el) { EDIT.items.splice(Number(el.dataset.i), 1); render(); },
  edAdd() {
    const groups = {}; F_EX.forEach((e) => { (groups[e.m] = groups[e.m] || []).push(e); });
    openSheet('Aggiungi esercizio', Object.entries(groups).map(([m, l]) => `<h3 class="gh">${m}</h3><div class="list">${l.map((e) => `<button class="lrow" data-act="edPick" data-id="${e.id}"><div><b>${esc(e.n)}</b><span class="muted small">${{ corpo: 'Corpo libero', manubri: 'Manubri', palestra: 'Palestra' }[e.e]}</span></div><span>+</span></button>`).join('')}</div>`).join(''));
  },
  edPick(el) { const e = EX[el.dataset.id]; EDIT.items.push(e.t === 'time' ? { ex: e.id, sets: 3, secs: 30, rest: 45 } : { ex: e.id, sets: 3, reps: '8-12', rest: 75 }); closeSheet(); render(); },
  edSave() {
    if (!EDIT.items.length) { toast('Aggiungi almeno un esercizio.'); return; }
    EDIT.n = EDIT.n.trim().slice(0, 60) || 'La mia scheda';
    S.templates[EDIT.id] = JSON.parse(JSON.stringify(EDIT)); save(); EDIT = null; location.hash = '#allena/schede'; toast('Scheda salvata');
  },
  edCancel() { EDIT = null; },
  edReset() {
    const isBase = F_TPL.some((x) => x.id === EDIT.id);
    if (!confirm(isBase ? 'Tornare alla scheda originale?' : 'Eliminare questa scheda?')) return;
    delete S.templates[EDIT.id]; if (!isBase) S.week = S.week.map((w) => (w === EDIT.id ? null : w));
    save(); EDIT = null; location.hash = '#allena/schede';
  },
  // dieta
  addFood(el) { FP = { d: el.dataset.d, s: el.dataset.s, q: '', f: null, g: null }; openSheet('Aggiungi alimento', foodPicker(), () => $('#fpq') && $('#fpq').focus()); },
  fpPick(el) { FP.f = el.dataset.id; const f = food(FP.f); FP.g = f.u ? f.u[1] : 100; setSheet(foodPicker()); },
  fpQ(el) { FP.g = Number(el.dataset.g); $('#fpg').value = FP.g; $('#fpPrev').textContent = fpPrev(); },
  fpBack() { FP.f = null; setSheet(foodPicker()); },
  fpAdd() {
    const g = num($('#fpg').value); if (!g || g <= 0 || g > 3000) { toast('Inserisci i grammi.'); return; }
    const d = FP.d; (S.food[d] = S.food[d] || []).push({ id: uid(), s: $('#fps').value, f: FP.f, g: Math.round(g) }); save(); closeSheet(); render();
  },
  delFood(el) { const d = el.dataset.d; S.food[d] = (S.food[d] || []).filter((e) => e.id !== el.dataset.id); save(); render(); },
  eatPlan(el) {
    const i = Number(el.dataset.day), slot = el.dataset.slot, d = el.dataset.d, ref = `${S.plan.start}:${i}:${slot}`, m = S.plan.days[i].find((x) => x.slot === slot);
    const list = S.food[d] = S.food[d] || [];
    if (list.some((e) => e.ref === ref)) { S.food[d] = list.filter((e) => e.ref !== ref); toast('Tolto dal diario'); }
    else { m.items.forEach(([f, g]) => list.push({ id: uid(), s: slotType(slot), f, g, ref })); toast('Aggiunto al diario'); }
    save(); render();
  },
  swapMeal(el) {
    const i = Number(el.dataset.day), m = S.plan.days[i].find((x) => x.slot === el.dataset.slot);
    const cand = mealsFor(slotType(m.slot)).filter((x) => x.id !== m.meal); if (!cand.length) { toast('Nessuna alternativa con le tue esclusioni.'); return; }
    const nm = pick(cand); m.meal = nm.id; m.items = scaleMeal(nm, m.share); save(); render();
  },
  regenPlan() { if (!confirm('Rigenerare il menu di tutta la settimana?')) return; S.plan = genPlan(monday(today())); save(); render(); toast('Nuovo menu pronto'); },
  shopFrom() { S.shopFrom = S.shopFrom === 'all' ? 'today' : 'all'; save(); render(); },
  shopReset() { S.shop.checked = {}; S.shop.extra.forEach((x) => { x.ok = false; }); save(); render(); },
  async shopShare() {
    const { tot } = shopList(), lines = [];
    F_REPARTI.forEach((rn, ri) => { const l = Object.entries(tot).filter(([f]) => food(f).r === ri && !S.shop.checked[`${S.plan.start}:${f}`]); if (l.length) { lines.push(`*${rn}*`); l.forEach(([f, g]) => lines.push(`- ${food(f).n}: ${qtyTxt(f, g)}`)); } });
    const ex = S.shop.extra.filter((x) => !x.ok); if (ex.length) { lines.push('*Altro*'); ex.forEach((x) => lines.push(`- ${x.n}`)); }
    const text = `Lista della spesa\n\n${lines.join('\n')}`;
    try { if (navigator.share) { await navigator.share({ title: 'Lista della spesa', text }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text); toast('Lista copiata: incollala dove vuoi'); } catch (e) { toast('Impossibile condividere da questo browser'); }
  },
  extraAdd() { const n = $('#extraN').value.trim(); if (!n) return; S.shop.extra.push({ id: uid(), n: n.slice(0, 80), ok: false }); save(); render(); $('#extraN') && $('#extraN').focus(); },
  extraDel(el) { S.shop.extra = S.shop.extra.filter((x) => x.id !== el.dataset.id); save(); render(); },
  addCustomFood() {
    const fd = new FormData($('#cf')), n = String(fd.get('n') || '').trim(), v = ['k', 'p', 'c', 'f'].map((k) => num(fd.get(k)) || 0);
    if (!n || !v[0]) { toast('Servono almeno nome e calorie.'); return; }
    S.customFoods.push({ id: `c_${uid()}`, n: n.slice(0, 60), r: 4, k: v[0], p: v[1], c: v[2], f: v[3], t: [] }); save(); render(); toast('Alimento aggiunto');
  },
  delCustomFood(el) { if (!confirm('Eliminare questo alimento?')) return; S.customFoods = S.customFoods.filter((f) => f.id !== el.dataset.id); save(); render(); },
  async delPhoto(el) { if (!confirm('Eliminare questa foto?')) return; await DB.del(el.dataset.id); fillPhotos(); },
  // profilo
  exportData() {
    const blob = new Blob([JSON.stringify({ ...S, active: null }, null, 1)], { type: 'application/json' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `forma-backup-${today()}.json`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  resetAll() { if (!confirm('Cancellare TUTTI i dati (allenamenti, pesate, diario)? Non si può annullare.')) return; if (!confirm('Sicuro? Scarica prima un backup se ti serve.')) return; localStorage.removeItem(KEY); S = fresh(); render(); },
  // player
  pClose() { P.open = false; $('#player').hidden = true; document.body.classList.remove('noscroll'); clearInterval(P.iv); P.iv = null; unwake(); render(); },
  pFinish() { finishSession(false); },
  pDoneClose() { closePlayer(); },
  pGo(el) { const a = S.active, i = Number(el.dataset.i); if (i < 0 || i >= a.ex.length) return; a.idx = i; save(); renderPlayer(); },
  pDone(el) { audio(); markDone(Number(el.dataset.j)); },
  pRestAdd() { const r = S.active.rest; if (!r) return; r.endAt += 15000; r.total += 15; save(); renderPlayer(); },
  pRestSkip() { S.active.rest = null; save(); renderPlayer(); },
  pWork(el) { audio(); const a = S.active, j = Number(el.dataset.j), secs = num(a.ex[a.idx].sets[j].secs) || 30; a.rest = null; a.work = { j, endAt: Date.now() + secs * 1000, total: secs }; P.beepAt = -1; beep(990, 0.2); say('Via'); save(); renderPlayer(); },
  pWorkStop() { workDone(); },
  cPause() { const c = S.active.c; audio(); if (c.paused) { c.endAt = Date.now() + c.left; c.paused = false; } else { c.left = c.endAt - Date.now(); c.paused = true; if (window.speechSynthesis) speechSynthesis.cancel(); } save(); renderPlayer(); },
  cNext() { const c = S.active.c; c.pi++; if (c.pi >= c.phases.length) { finishSession(true); return; } c.endAt = Date.now() + c.phases[c.pi].d * 1000; c.left = c.phases[c.pi].d * 1000; cue(c.phases[c.pi]); save(); renderPlayer(); },
  cPrev() { const c = S.active.c; c.pi = Math.max(0, c.pi - 1); c.endAt = Date.now() + c.phases[c.pi].d * 1000; c.left = c.phases[c.pi].d * 1000; save(); renderPlayer(); },
};
function setWeight(d, kg) { S.weights = S.weights.filter((w) => w.d !== d); S.weights.push({ d, kg: r1(kg) }); S.weights.sort((a, b) => (a.d < b.d ? -1 : 1)); save(); }

/* ---------- azioni (change / input) ---------- */
const C = {
  weekPreset(el) { if (el.value === 'custom') { S.weekPreset = 'custom'; save(); return; } S.weekPreset = el.value; S.week = F_WEEKS[el.value].d.slice(); save(); render(); },
  weekDay(el) { S.week[Number(el.dataset.i)] = el.value || null; S.weekPreset = 'custom'; save(); render(); },
  edLuogo(el) { EDIT.luogo = el.value; },
  edMode(el) { EDIT.mode = el.value; if (el.value === 'circuit') EDIT.items.forEach((it) => { it.sets = it.sets || 3; }); Object.assign(EDIT, { work: EDIT.work || 40, restEx: EDIT.restEx ?? 20, rounds: EDIT.rounds || 3, restRound: EDIT.restRound ?? 60 }); render(); },
  shopTog(el) { if (el.checked) S.shop.checked[el.dataset.k] = 1; else delete S.shop.checked[el.dataset.k]; el.closest('.shop').classList.toggle('on', el.checked); save(); },
  extraTog(el) { const x = S.shop.extra.find((y) => y.id === el.dataset.id); if (x) x.ok = el.checked; el.closest('.shop').classList.toggle('on', el.checked); save(); },
  mKey(el) { mKey = el.value; render(); },
  fEx(el) { fEx = el.value; render(); },
  set(el) { S.settings[el.dataset.k] = el.checked; save(); },
  theme(el) { S.settings.theme = el.value; save(); applyTheme(); drawCharts(); },
  async addPhoto(el) {
    const file = el.files && el.files[0]; if (!file) return;
    try { const blob = await compress(file); fotoView = $('#fv').value; await DB.put({ id: uid(), d: today(), view: fotoView, blob }); toast('Foto salvata'); fillPhotos(); } catch (e) { toast('Non riesco a salvare la foto.'); }
    el.value = '';
  },
  importData(el) {
    const file = el.files && el.files[0]; if (!file) return;
    file.text().then((txt) => {
      const o = JSON.parse(txt);
      if (!o || o.v !== 1 || !o.profile) throw new Error('formato');
      if (!confirm('Sostituire i dati attuali con quelli del backup?')) return;
      S = migrate(o); S.active = null; save(); render(); toast('Backup ripristinato');
    }).catch(() => toast('Questo file non è un backup di FORMA.'));
    el.value = '';
  },
};
const I = {
  fpq(el) { FP.q = el.value; const box = document.createElement('div'); box.innerHTML = foodPicker(); $('#fpres').replaceWith(box.querySelector('#fpres')); },
  fpg(el) { FP.g = num(el.value); $('#fpPrev').textContent = fpPrev(); },
  foodQ(el) { foodQ = el.value; $('#foodList').innerHTML = foodRows(); },
  edName(el) { EDIT.n = el.value; },
  pSet(el) { const s = S.active.ex[S.active.idx].sets[Number(el.dataset.j)]; s[el.dataset.k] = el.value.replace(',', '.'); save(); },
  edNum(el) { EDIT[el.dataset.k] = Math.max(0, Math.round(num(el.value) || 0)); },
  edIt(el) { const it = EDIT.items[Number(el.dataset.i)], k = el.dataset.k; it[k] = k === 'reps' ? el.value.replace(/[^0-9-]/g, '') || '10' : Math.max(1, Math.round(num(el.value) || 1)); },
};
document.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (!el || el.disabled) return; const f = A[el.dataset.act]; if (f) { if (el.tagName === 'BUTTON' || el.dataset.act === 'closeSheet') e.preventDefault(); f(el, e); } });
document.addEventListener('change', (e) => { const el = e.target.closest('[data-ch]'); if (el && C[el.dataset.ch]) C[el.dataset.ch](el, e); });
document.addEventListener('input', (e) => { const el = e.target.closest('[data-in]'); if (el && I[el.dataset.in]) I[el.dataset.in](el, e); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
  if (e.key === 'Enter' && e.target.id === 'qw') A.quickWeight();
  if (e.key === 'Enter' && e.target.id === 'extraN') A.extraAdd();
});

/* ---------- avvio ---------- */
$('#tabs').innerHTML = [['oggi', 'Oggi'], ['allena', 'Allenati'], ['dieta', 'Dieta'], ['progressi', 'Progressi'], ['profilo', 'Profilo']].map(([r, l]) => `<a href="#${r}" data-r="${r}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[r]}</svg><span>${l}</span></a>`).join('');
render();
if (S.active) openPlayer();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.FORMA = { get state() { return S; } };
})();
