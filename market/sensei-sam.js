/* sensei-sam.js · Sensei Sam v3.0 for the 15m Window Hub
 * Load AFTER the hub's main script (index.html does this). It reads the hub's globals directly
 * (liveCtx, series, kalshiAsk, helper, K ...), adds a "Sensei Sam" section to the side panel,
 * and runs the indicator's decision engine once per closed 1m bar:
 *   First Responder (min 5-12, score>=4) · Last Responder (min 12-14, score>=6) · time-of-day hit rate
 *   · choppiness · probability · price cap · edge after fees  ->  ENTER / WAIT / DON'T ENTER
 * Modes: Off · Paper (simulated, default) · LIVE (real orders via the helper's /order, tap twice).
 * Console: SenseiSam.cfg (settings), SenseiSam.state (this window).
 * Educational tool. Estimates use Coinbase candles + Kalshi asks, not guaranteed outcomes. */
(() => {
'use strict';
if (window.SenseiSam) return;
const W = WINDOW, LSK = 'sensei.v3', el$ = id => document.getElementById(id);
const DEF = { frStart: 5, frEnd: 12, frMin: 4, needFR: false, lrStart: 12, lrEnd: 14, lrMin: 6,
  tlStart: 10, tlEnd: 14, tlMin: 6, trStart: 14, trEnd: 14, trMin: 6,
  todOn: false, blockHrs: 4, tz: 'America/New_York', todMinPct: 85, todMinN: 10, todMode: 'both',
  needX: false, flipLook: 7, flipMult: 1.5, flipFloor: 3,
  maxCost: 85, minProb: 55, minEdge: 2, stake: 10, dailyLoss: 30 };
let ST; try { ST = JSON.parse(localStorage.getItem(LSK)) || {}; } catch { ST = {}; }
const CFG = ST.cfg = { ...DEF, ...(ST.cfg || {}) };
const newRec = () => ({ W: 0, L: 0, streak: 0, costSum: 0, dodged: 0, missed: 0, recent: [], hist: [] });
ST.rec ??= {}; ST.rec.paper ??= newRec(); ST.rec.live ??= newRec(); ST.pend ??= []; ST.tod ??= {}; ST.flips ??= {};
const save = () => { try { localStorage.setItem(LSK, JSON.stringify(ST)); } catch {} };
let MODE = 'paper', armLive = 0, S = null, IND = { key: '' }, fmtH = null, fmtTz = null;

// ---------- small helpers ----------
function hourOf(ts) {
  if (fmtTz !== CFG.tz) { try { fmtH = new Intl.DateTimeFormat('en-US', { timeZone: CFG.tz, hour: 'numeric', hourCycle: 'h23' }); } catch { fmtH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }); } fmtTz = CFG.tz; }
  return +fmtH.formatToParts(new Date(ts * 1000)).find(p => p.type === 'hour').value % 24;
}
const dayKey = ts => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: CFG.tz }).format(new Date(ts * 1000)); } catch { return new Date(ts * 1000).toDateString(); } };
const nBlocks = () => Math.floor(24 / CFG.blockHrs);
const blockLbl = b => { const h = x => ((x % 24) % 12 || 12) + ((x % 24) < 12 ? 'a' : 'p'); return h(b * CFG.blockHrs) + '-' + h((b + 1) * CFG.blockHrs); };
const belt = (w, n) => { const p = n ? w * 100 / n : 0; return n < 5 ? 'White belt (training)' : p >= 85 && n >= 20 ? 'BLACK BELT' : p >= 80 ? 'Brown belt' : p >= 75 ? 'Blue belt' : p >= 70 ? 'Green belt' : p >= 65 ? 'Orange belt' : p >= 60 ? 'Yellow belt' : 'White belt'; };
const Q = { 1: ['The tiger waits in the tall grass. WAIT.', 'The water is muddy, my son. Let it settle.', 'Haste is the enemy of the samurai.'],
  2: ['The sun has risen, my son. ENTER.', 'The bamboo bends. The sword is drawn.'],
  3: ['Not every battle must be fought, grasshopper.', 'Keep your coins in your gi. DO NOT ENTER.'] };
const quote = st => { const a = Q[st] || ['…']; return a[(Math.floor(S.w / W) + st) % a.length]; };

// ---------- indicators (same maths as the Pine script) ----------
const emaArr = (C, len) => { const a = 2 / (len + 1); let e = C[0]; return C.map((c, i) => (e = i ? a * c + (1 - a) * e : c)); };
function indicators(cs) {
  const last = cs[cs.length - 1], key = [cs.length, cs[0].t, last.t, last.c].join('|');
  if (IND.key === key) return IND;
  const n = cs.length, C = cs.map(k => k.c), LRt = C.map((c, i) => i ? Math.log(c / C[i - 1]) : 0);
  const R = new Array(n).fill(50), sd = new Array(n).fill(NaN); let g = 0, l = 0;
  for (let i = 1; i < n; i++) {
    const d = C[i] - C[i - 1], u = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= 14) { g += u / 14; l += dn / 14; } else { g = (g * 13 + u) / 14; l = (l * 13 + dn) / 14; }
    if (i >= 14) R[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  for (let i = 30; i < n; i++) { let s = 0, s2 = 0; for (let j = i - 29; j <= i; j++) { s += LRt[j]; s2 += LRt[j] * LRt[j]; } const m = s / 30; sd[i] = Math.sqrt(Math.max(s2 / 30 - m * m, 0)); }
  return (IND = { key, e5: emaArr(C, 5), e13: emaArr(C, 13), e60: emaArr(C, 60), R, sd });
}
// score every CLOSED 1m bar of window w (Pine: z, VWAP, EMA 5/13, EMA 60, RSI, up-vs-down candles; -7..+7)
function analyze(cs, ind, w, target, tMax) {
  const out = { bars: [], flips: 0 }; let i0 = -1;
  for (let i = cs.length - 1; i >= 0 && cs[i].t >= w; i--) i0 = i;
  if (i0 < 0) return out;
  let ups = 0, dns = 0, pv = 0, vv = 0, lastSide = 0;
  for (let i = i0; i < cs.length; i++) {
    const k = cs[i]; if (k.t >= w + W || k.t + 60 > tMax) break;
    if (k.c > k.o) ups++; else if (k.c < k.o) dns++;
    const v = k.v || 0; pv += (k.h + k.l + k.c) / 3 * v; vv += v;
    const el = Math.floor((k.t - w) / 60) + 1, left = Math.max(15 - el, 0), rs = ind.sd[i], ready = isFinite(rs) && rs > 0 && i >= 60;
    const z = ready ? (k.c - target) / (rs * k.c * Math.sqrt(Math.max(left, 1))) : 0, vw = vv > 0 ? pv / vv : null;
    const score = (z >= 1 ? 2 : z >= 0.4 ? 1 : z <= -1 ? -2 : z <= -0.4 ? -1 : 0) + (vw == null ? 0 : k.c > vw ? 1 : k.c < vw ? -1 : 0)
      + (ind.e5[i] > ind.e13[i] ? 1 : ind.e5[i] < ind.e13[i] ? -1 : 0) + (k.c > ind.e60[i] ? 1 : k.c < ind.e60[i] ? -1 : 0)
      + (ind.R[i] > 55 ? 1 : ind.R[i] < 45 ? -1 : 0) + (ups > dns ? 1 : dns > ups ? -1 : 0);
    const sdLeft = (rs || 0) * Math.sqrt(Math.max(left - 2 / 3, 1 / 3));
    const pUp = sdLeft > 0 ? Phi(Math.log(k.c / target) / sdLeft) : (k.c >= target ? 1 : 0);
    const side = k.c > target ? 1 : k.c < target ? -1 : 0;
    if (side) { if (lastSide && side !== lastSide) out.flips++; lastSide = side; }
    out.bars.push({ t: k.t, el, score, pUp, upCost: clamp(pUp * 100, 1, 99), ready, flips: out.flips, bucket: Math.floor(hourOf(k.t) / CFG.blockHrs) });
  }
  return out;
}
const voices = () => ({ fr: [CFG.frStart, CFG.frEnd, CFG.frMin], lr: [CFG.lrStart, CFG.lrEnd, CFG.lrMin], tl: [CFG.tlStart, CFG.tlEnd, CFG.tlMin], tr: [CFG.trStart, CFG.trEnd, CFG.trMin] });
function listen(calls, b) {
  for (const [nm, [s, e, m]] of Object.entries(voices()))
    if (!calls[nm] && b.el >= s && b.el <= e && Math.abs(b.score) >= m)
      calls[nm] = { dir: b.score > 0 ? 1 : -1, cost: b.score > 0 ? b.upCost : 100 - b.upCost, bucket: b.bucket, el: b.el };
}

// ---------- history: time-of-day hit rates + choppiness (built from the hub's candles, kept in localStorage) ----------
function getTod(pid) {
  let T = ST.tod[pid]; const n = nBlocks();
  if (!T || T.bh !== CFG.blockHrs) T = ST.tod[pid] = { bh: CFG.blockHrs, done: 0, WL: Array(n).fill(0), NL: Array(n).fill(0), WR: Array(n).fill(0), NR: Array(n).fill(0) };
  return T;
}
function settleHistory(pid) {
  const cs = series(pid).candles; if (cs.length < 120) return;
  const T = getTod(pid), now = nowSec(), lastFull = winStart(now) - W;
  let w = T.done ? T.done + W : winStart(cs[0].t) + W * 2; if (w > lastFull) return;
  const ind = indicators(cs), byT = new Map(cs.map((k, i) => [k.t, i])); let changed = false;
  for (; w <= lastFull; w += W) {
    if (now < w + W + 20) break;
    if (!byT.has(w) || !byT.has(w + W - 60) || byT.get(w) < 60) { T.done = w; continue; }
    const up = kalshiUp(pid, w), target = autoTarget(cs, w);
    if (up == null || target == null) { if (now > w + W + 3600) { T.done = w; continue; } break; }
    const A = analyze(cs, ind, w, target, Infinity), calls = {}; A.bars.forEach(b => listen(calls, b));
    for (const [nm, aw, an] of [['tl', 'WL', 'NL'], ['tr', 'WR', 'NR']]) { const c = calls[nm]; if (c) { T[an][c.bucket]++; if ((c.dir === 1) === up) T[aw][c.bucket]++; } }
    const f = (ST.flips[pid] ??= []); f.push({ w, h: hourOf(w), f: A.flips });
    while (f.length && f[0].w < now - CFG.flipLook * 86400) f.shift();
    T.done = w; changed = true;
  }
  if (changed) save();
}
function todInfo(pid, b) {
  const T = getTod(pid), lN = T.NL[b], lW = T.WL[b], rN = T.NR[b], rW = T.WR[b], m = CFG.todMode;
  const lR = lN >= CFG.todMinN, rR = rN >= CFG.todMinN, lP = lR && lW * 100 / lN >= CFG.todMinPct, rP = rR && rW * 100 / rN >= CFG.todMinPct;
  return { lN, lW, rN, rW, pass: m === 'both' ? lP && rP : m === 'left' ? lP : m === 'right' ? rP : lP || rP,
    learning: m === 'both' ? !lR || !rR : m === 'left' ? !lR : m === 'right' ? !rR : !lR && !rR };
}
function avgFlips(pid, h) { const r = (ST.flips[pid] || []).filter(x => x.h === h); return r.length ? r.reduce((a, x) => a + x.f, 0) / r.length : null; }

// ---------- results: paper/live bets and vetoes, scored by Kalshi's result when known ----------
const pnlToday = m => { const d = dayKey(nowSec()); return ST.rec[m].hist.filter(h => dayKey(h.t) === d).reduce((a, h) => a + h.pnl, 0); };
function resolvePending(now) {
  const keep = [];
  for (const p of ST.pend) {
    if (now < p.w + W + 10) { keep.push(p); continue; }
    const real = kxRes(p.pid, p.w);
    let up = real ? real.up : now > p.w + W + 300 ? kalshiUp(p.pid, p.w) : null;
    if (up == null) { if (now < p.w + 7200) keep.push(p); continue; }
    const won = (p.dir === 1) === up, R = ST.rec[p.mode];
    if (p.kind === 'veto') { won ? R.missed++ : R.dodged++; continue; }
    const pnl = (won ? p.count : 0) - p.count * p.paid / 100 - p.fees;
    won ? (R.W++, R.streak = R.streak > 0 ? R.streak + 1 : 1) : (R.L++, R.streak = R.streak < 0 ? R.streak - 1 : -1);
    R.costSum += p.paid; R.recent.push(won ? '✓' : '✗'); if (R.recent.length > 5) R.recent.shift();
    R.hist.push({ t: now, won, pnl }); R.hist = R.hist.filter(h => h.t > now - 172800);
  }
  if (keep.length !== ST.pend.length) { ST.pend = keep; save(); }
}
function rollWindow(prev) {   // a window that ended with a Last Responder call but no entry = a veto to grade later
  if (prev && prev.calls.lr && prev.state !== 2 && MODE !== 'off') { ST.pend.push({ kind: 'veto', mode: MODE, pid: prev.pid, w: prev.w, dir: prev.calls.lr.dir }); save(); }
}

// ---------- decision engine ----------
const crossDir = () => { const z = liveCtx?.conf?.z; return z == null ? null : z >= 0.4 ? 1 : z <= -0.4 ? -1 : 0; };
function tradeBlock() {
  if (MODE !== 'live') return null;
  if (!K.on) return 'LIVE needs the helper connected';
  if (product !== 'BTC-USD') return 'live orders are BTC only';
  if (CFG.stake > K.max) return `stake is over your helper max of $${K.max}`;
  if (pnlToday('live') <= -CFG.dailyLoss) return `daily stop of $${CFG.dailyLoss} reached`;
  if (!liveMarket(S.w)) return 'no open Kalshi market';
  if (S.w + W - nowSec() < 8) return 'too late in the window';
  return null;
}
function decide(b, A) {
  const L = S.calls.lr; if (!L || (S.state !== 0 && S.state !== 1) || S.locked) return;
  const d = L.dir, real = kalshiAsk(S.w, d === 1), est = d === 1 ? b.upCost : 100 - b.upCost;
  if (MODE === 'live' && real == null) { S.state = 1; S.why = 'no Kalshi price to trade against'; return; }
  const cost = real ?? est, prob = (d === 1 ? b.pUp : 1 - b.pUp) * 100, edge = prob - cost - kFee(cost);
  const ti = todInfo(S.pid, b.bucket), fr = S.calls.fr, ex = crossDir(), avg = avgFlips(S.pid, hourOf(S.w));
  const choppy = A.flips >= CFG.flipFloor && (avg == null || A.flips > avg * CFG.flipMult);
  let ns = 2, why = '';
  if (!b.ready) { ns = 1; why = 'waiting for reliable indicator data'; }
  else if (prob < CFG.minProb) { ns = 1; why = `win probability only ${prob.toFixed(1)}%`; }
  else if (CFG.todOn && !ti.pass) { ns = 3; why = ti.learning ? `still learning this hour (needs ${CFG.todMinN} calls)` : `this hour is under ${CFG.todMinPct}%`; }
  else if (CFG.needFR && !fr && b.el < CFG.frEnd) { ns = 1; why = 'waiting for First Responder'; }
  else if (CFG.needFR && !fr) { ns = 3; why = 'First Responder never spoke'; }
  else if (CFG.needFR && fr.dir !== d) { ns = 3; why = 'First Responder disagrees'; }
  else if (CFG.needX && ex === -d) { ns = 3; why = 'the other coin is going the other way'; }
  else if (choppy) { ns = 1; why = `too choppy (${A.flips} flips)`; }
  else if (CFG.needX && !ex) { ns = 1; why = 'the other coin is undecided'; }
  else if (cost > CFG.maxCost) { ns = 1; why = `price ~${cost.toFixed(0)}¢ is over your ${CFG.maxCost}¢ max`; }
  else if (edge < CFG.minEdge) { ns = 1; why = `edge ${edge.toFixed(1)}¢ after fees (needs ${CFG.minEdge}¢)`; }
  else { const blk = tradeBlock(); if (blk) { ns = 1; why = blk; } }
  if (ns !== S.state) S.quote = quote(ns);
  S.state = ns; S.why = why;
  if (ns === 2) { S.dir = d; S.cost = cost; execute(d, cost); }
}
async function execute(d, cost) {
  const fee = kFee(cost); if (alertOn) beep();
  if (MODE === 'paper') {
    const count = Math.max(1, Math.floor(CFG.stake * 100 / (cost + fee)));
    ST.pend.push({ kind: 'bet', mode: 'paper', pid: S.pid, w: S.w, dir: d, count, paid: cost, fees: count * fee / 100 }); save(); return;
  }
  if (S.ordering) return; S.ordering = true;
  const m = liveMarket(S.w);
  try {
    const o = await helper('/order', { method: 'POST', body: JSON.stringify({ ticker: m.ticker, side: d === 1 ? 'yes' : 'no', stake: CFG.stake, maxPrice: CFG.maxCost }) });
    if (o.filled > 0) {
      const count = +o.filled, paid = o.cost ? +o.cost / count * 100 : +o.limit, fees = +o.fees || 0;
      ST.pend.push({ kind: 'bet', mode: 'live', pid: S.pid, w: S.w, dir: d, count, paid, fees });
      MY.push({ pid: S.pid, ticker: m.ticker, w: S.w, side: d === 1 ? 'yes' : 'no', count, paid, fees, bot: 'Sensei' }); store.set('mybets', MY); save();
    } else { S.state = 1; S.why = `order not filled at ${o.limit}¢ or better`; }
  } catch (e) { S.locked = true; S.state = 1; S.why = 'order error: ' + e.message + ' (check Kalshi before doing anything)'; }
  S.ordering = false;
}

// ---------- main step (once a second) ----------
function step() {
  const ctx = liveCtx; if (!ctx) return;
  const now = nowSec(), w = winStart(now);
  if (S && S.pid !== product) S = null;
  if (!S || S.w !== w) { rollWindow(S); S = { w, pid: product, target: null, calls: {}, lastBar: 0, state: 0, why: '', quote: '', bars: [], flips: 0 }; }
  resolvePending(now); settleHistory(product);
  const cs = series(product).candles; if (ctx.w !== w || cs.length < 100) return;
  if (!Object.keys(S.calls).length) S.target = ctx.target;
  if (S.target == null) return;
  const A = analyze(cs, indicators(cs), w, S.target, now - 1); S.bars = A.bars; S.flips = A.flips;
  let fresh = null;
  for (const b of A.bars) if (b.t > S.lastBar) { listen(S.calls, b); S.lastBar = b.t; fresh = now - (b.t + 60) <= 25 ? b : null; }
  if (fresh && MODE !== 'off') decide(fresh, A);
}

// ---------- panel ----------
const UP = 'var(--up)', DN = 'var(--down)';
function build() {
  const aside = document.querySelector('aside.panel'), anchor = [...aside.querySelectorAll('.sec')].find(s => /^live bets/i.test(s.textContent.trim()));
  document.head.insertAdjacentHTML('beforeend', '<style>#ssBox input[type=checkbox]{width:auto}#ssBox .kbtn.on{background:rgba(255,255,255,.16)}#ssBox .kbtn.liveon{color:var(--down);border-color:var(--down)}</style>');
  const sec = document.createElement('div'); sec.className = 'sec'; sec.textContent = 'Sensei Sam';
  const box = document.createElement('div'); box.id = 'ssBox'; box.style.cssText = 'display:flex;flex-direction:column;gap:8px';
  const num = (k, lbl) => `<span class="muted">${lbl}</span><input data-k="${k}" type="number" step="1">`, chk = (k, lbl) => `<label class="row"><input data-k="${k}" type="checkbox"> ${lbl}</label>`;
  box.innerHTML = `<div class="kbtns" style="grid-template-columns:repeat(3,1fr)"><button class="kbtn" data-m="off">Off</button><button class="kbtn" data-m="paper">Paper</button><button class="kbtn" data-m="live">LIVE</button></div>
    <div id="ssBody"></div><div class="row">${num('stake', 'Stake $')}${num('maxCost', 'Max ¢')}</div><div class="row">${num('minProb', 'Min win %')}${num('minEdge', 'Min edge ¢')}</div>
    <div class="row">${num('dailyLoss', 'Daily stop $')}</div>${chk('needFR', 'First Responder must agree')}${chk('todOn', 'Time-of-day filter (needs history)')}${chk('needX', 'Other coin must agree')}
    <div class="foot">Paper mode simulates entries at the live Kalshi ask. LIVE sends real orders through your helper (BTC only, once per window, capped at Max ¢). Starts in Paper every time the page loads.</div>`;
  aside.insertBefore(sec, anchor); aside.insertBefore(box, anchor);
  sec.onclick = () => { sec.classList.toggle('shut'); ST.shut = sec.classList.contains('shut'); save(); }; if (ST.shut) sec.classList.add('shut');
  box.querySelectorAll('[data-k]').forEach(i => {
    const k = i.dataset.k; i.type === 'checkbox' ? (i.checked = !!CFG[k]) : (i.value = CFG[k]);
    i.onchange = () => { CFG[k] = i.type === 'checkbox' ? i.checked : Math.max(1, +i.value || DEF[k]); save(); };
  });
  box.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    const m = b.dataset.m;
    if (m === 'live' && MODE !== 'live') { if (Date.now() > armLive) { armLive = Date.now() + 4000; return; } armLive = 0; }
    MODE = m; if (S) { S.state = 0; S.why = ''; }
  });
}
function render() {
  const body = el$('ssBody'); if (!body) return;
  document.querySelectorAll('#ssBox [data-m]').forEach(b => { const m = b.dataset.m; b.className = 'kbtn' + (MODE === m ? (m === 'live' ? ' liveon on' : ' on') : '');
    if (m === 'live') b.textContent = MODE === 'live' ? (K.env === 'prod' ? 'LIVE ●' : 'LIVE ● demo') : Date.now() < armLive ? 'Tap again' : 'LIVE'; });
  const R = ST.rec[MODE === 'off' ? 'paper' : MODE], n = R.W + R.L, now = nowSec(), el = Math.floor((now - winStart(now)) / 60) + 1, v = voices();
  const st = S?.state ?? 0, lr = S?.calls.lr, fr = S?.calls.fr, b = S?.bars?.at(-1), pid = S?.pid ?? product;
  const verdict = MODE === 'off' ? 'Off' : st === 2 ? `ENTER ${S.dir === 1 ? '▲ UP' : '▼ DOWN'}` : st === 3 ? "DON'T ENTER" : st === 1 ? 'WAIT' : el > v.lr[1] ? 'No call this window' : 'Watching…';
  const col = st === 2 ? (S.dir === 1 ? UP : DN) : st === 3 ? DN : st === 1 ? 'var(--gold)' : 'var(--text)';
  const call = (c, [s, e]) => c ? `<b style="color:${c.dir === 1 ? UP : DN}">${c.dir === 1 ? '▲ UP' : '▼ DOWN'} @${Math.round(c.cost)}¢</b>` : el >= s && el <= e ? 'listening…' : el < s ? 'not yet' : 'no call';
  const bk = b ? b.bucket : Math.floor(hourOf(now) / CFG.blockHrs), ti = todInfo(pid, bk), ex = crossDir();
  const avg = avgFlips(pid, hourOf(winStart(now))), pr = (x, c, a) => a ? Math.round(c * 100 / a) + '%' : '—';
  const row = (l, r) => `<div class="rule"><span class="muted">${l}</span><span>${r}</span></div>`, p = lr && b ? (lr.dir === 1 ? b.pUp : 1 - b.pUp) * 100 : null, ask = lr ? kalshiAsk(winStart(now), lr.dir === 1) : null;
  const edgeAvg = n ? R.W * 100 / n - R.costSum / n : null, today = pnlToday(MODE === 'off' ? 'paper' : MODE), tot = R.hist.reduce((a, h) => a + h.pnl, 0);
  body.innerHTML = `<div class="rule"><b style="font-size:16px;color:${col}">${verdict}</b><span class="muted">${MODE === 'live' ? (K.env === 'prod' ? '<b class="down">REAL MONEY</b>' : 'demo account') : MODE === 'paper' ? 'paper' : ''}</span></div>
    ${S?.why ? `<div class="kstat">${esc(S.why)}</div>` : ''}<div class="kstat" style="font-style:italic">${esc(S?.quote || 'Sensei is meditating on this window…')}</div>
    ${row('1) First Responder', call(fr, v.fr))}${row('2) Time of day ' + blockLbl(bk), `${pr(0, ti.lW, ti.lN)} (${ti.lN}) · ${pr(0, ti.rW, ti.rN)} (${ti.rN}) ${!CFG.todOn ? '<span class="muted">off</span>' : ti.pass ? `<b class="up">pass</b>` : ti.learning ? 'learning' : '<b class="down">fail</b>'}`)}
    ${row('3) Other coin', ex == null ? '—' : ex === 1 ? '<span class="up">▲ above</span>' : ex === -1 ? '<span class="down">▼ below</span>' : 'undecided')}${row('   Choppiness', `${S?.flips ?? 0} flips (avg ${avg == null ? '—' : avg.toFixed(1)})`)}
    ${row('4) Last Responder', call(lr, v.lr))}${row('Win prob / ask', p == null ? '—' : `${p.toFixed(0)}% · ${ask == null ? 'no ask' : ask + '¢'}`)}
    <div class="sec" style="cursor:default;margin-top:4px;padding-top:6px">Record (${MODE === 'live' ? 'live' : 'paper'})</div>
    ${row('Belt', belt(R.W, n))}${row('W–L', `${R.W}W – ${R.L}L ${n ? Math.round(R.W * 100 / n) + '%' : ''}`)}${row('Streak / last 5', `${R.streak > 0 ? 'W' : R.streak < 0 ? 'L' : ''}${Math.abs(R.streak)}  ${R.recent.join(' ') || '—'}`)}
    ${row('Edge / contract', edgeAvg == null ? '—' : `<b class="${edgeAvg >= 0 ? 'up' : 'down'}">${edgeAvg >= 0 ? '+' : ''}${edgeAvg.toFixed(1)}¢</b> (avg ~${Math.round(R.costSum / n)}¢)`)}
    ${row('🛡 Dodged / missed', `${R.dodged} / ${R.missed}`)}${row('P&L today / 2 days', `<b class="${today >= 0 ? 'up' : 'down'}">${money(today)}</b> / <b class="${tot >= 0 ? 'up' : 'down'}">${money(tot)}</b>`)}`;
}
function init() {
  // Prices: always read Kalshi's real public market data, even when the helper is on the demo account.
  const _fetch = window.fetch.bind(window);
  window.fetch = (u, o) => _fetch(typeof u === 'string' ? u.replace('https://demo-api.kalshi.co/', 'https://api.elections.kalshi.com/') : u, o);
  build(); const tick = () => { try { step(); } catch (e) { console.error('[Sensei Sam]', e); } try { render(); } catch (e) { console.error('[Sensei Sam]', e); } };
  setInterval(tick, 1000); tick();
  window.SenseiSam = { version: 'v3.0', cfg: CFG, get state() { return S; }, get mode() { return MODE; } };
}
try { init(); } catch (e) { console.error('[Sensei Sam] could not start. Is it loaded after the hub script?', e); }
})();
