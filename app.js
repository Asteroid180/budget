import { DEFAULT_CATEGORIES, DEFAULT_PINNED, DEFAULT_SALARY, categorise, displayName, suggestKey } from './categories.js';
import { getConfig, setConfig, syncOnce, testConfig, makeSetupCode, readSetupCode } from './sync.js';

// ---------- Storage ----------
const KEY = 'budget.v1';
// Every editable item carries a timestamp `t`, and deletions leave a tombstone, so two
// devices' changes can be merged instead of one overwriting the other.
const now = () => Date.now();
const fresh = () => ({
  version: 1, txns: {}, overrides: {}, rules: [], holder: null, imports: [], wipedAt: 0,
  categories: DEFAULT_CATEGORIES.map(c => ({ ...c, t: 0 })), pinned: { ...structuredClone(DEFAULT_PINNED), t: 0 },
  tomb: { rules: {}, cats: {}, ov: {} }, salary: { ...DEFAULT_SALARY, t: 0 },
});
function normalise(s) {
  if (!s || s.version !== 1) return fresh();
  s.txns ||= {}; s.rules ||= []; s.imports ||= []; s.categories ||= []; s.wipedAt ||= 0;
  s.tomb ||= {}; s.tomb.rules ||= {}; s.tomb.cats ||= {}; s.tomb.ov ||= {};
  s.overrides ||= {};
  for (const k in s.overrides) if (typeof s.overrides[k] === 'string') s.overrides[k] = { c: s.overrides[k], t: 0 };
  for (const r of s.rules) r.t ||= 0;
  for (const c of s.categories) c.t ||= 0;
  const inc = s.categories.find(c => c.id === 'income'); if (inc && inc.name === 'Income' && !inc.t) inc.name = 'Other income'; // renamed default
  // add any built-in categories introduced after this data was created
  for (const c of DEFAULT_CATEGORIES) if (!s.categories.find(x => x.id === c.id) && !s.tomb.cats[c.id]) s.categories.push({ ...c, t: 0 });
  s.pinned ||= { ...structuredClone(DEFAULT_PINNED) }; s.pinned.t ||= 0;
  s.salary ||= { ...DEFAULT_SALARY, t: 0 };
  return s;
}
function load() { try { return normalise(JSON.parse(localStorage.getItem(KEY))); } catch { return fresh(); } }
let S = load();
let localRev = 0;
const DIRTY_KEY = 'budget.dirty';
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('Could not save — storage may be full. Export a backup from Settings.'); }
}
function save() { persist(); localRev++; localStorage.setItem(DIRTY_KEY, '1'); scheduleSync(); }
const ruleKey = r => r.book + '|' + r.text.toUpperCase();
const ovMap = () => { const m = {}; for (const k in S.overrides) m[k] = S.overrides[k].c; return m; };

// Combine two copies of the data. On a tie, `a` (this device) wins.
function merge(a, b) {
  a = normalise(structuredClone(a)); b = normalise(structuredClone(b));
  if (b.wipedAt > a.wipedAt) return b;      // the other device deleted everything / restored a backup after our last sync
  if (a.wipedAt > b.wipedAt) return a;
  const newer = (x, y) => (!x ? y : !y ? x : (y.t > x.t ? y : x));
  const tomb = { rules: { ...b.tomb.rules }, cats: { ...b.tomb.cats }, ov: { ...b.tomb.ov } };
  for (const k of ['rules', 'cats', 'ov']) for (const [id, t] of Object.entries(a.tomb[k])) tomb[k][id] = Math.max(t, tomb[k][id] || 0);
  const ov = {};
  for (const id of new Set([...Object.keys(a.overrides), ...Object.keys(b.overrides)])) {
    const v = newer(a.overrides[id], b.overrides[id]); if (!(tomb.ov[id] >= v.t)) ov[id] = v;
  }
  const rules = {};
  for (const r of [...b.rules, ...a.rules]) { const k = ruleKey(r); rules[k] = newer(rules[k], r); }
  const cats = [];
  for (const c of [...a.categories, ...b.categories.filter(x => !a.categories.find(y => y.id === x.id))]) {
    const v = newer(a.categories.find(x => x.id === c.id), b.categories.find(x => x.id === c.id));
    if (!(tomb.cats[c.id] >= v.t)) cats.push(v);
  }
  const imports = {}; for (const im of [...b.imports, ...a.imports]) imports[im.file + im.at] = im;
  return {
    version: 1, wipedAt: a.wipedAt, holder: a.holder || b.holder,
    txns: { ...b.txns, ...a.txns }, overrides: ov,
    rules: Object.entries(rules).filter(([k, r]) => !(tomb.rules[k] >= r.t)).map(([, r]) => r).sort((x, y) => y.t - x.t),
    categories: cats, pinned: newer(a.pinned, b.pinned), salary: newer(a.salary, b.salary), tomb,
    imports: Object.values(imports).sort((x, y) => x.at.localeCompare(y.at)),
  };
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

// ---------- Helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const gbp0 = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 });
const fmt = p => gbp.format(p / 100);
const fmt0 = p => gbp0.format(Math.round(p / 100));
const monthName = m => new Date(m + '-01T12:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const monthShort = m => new Date(m + '-01T12:00').toLocaleDateString('en-GB', { month: 'short' });
const dayName = d => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const catById = id => S.categories.find(c => c.id === id) || S.categories.find(c => c.id === 'other');
const isPotInternal = t => t.account.startsWith('Pot:') && t.cat === 'pots';

let toastTimer;
function toast(msg, ms = 4500) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div'); el.className = 'toast'; el.innerHTML = msg;
  document.body.append(el); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
  el.onclick = () => el.remove();
}

// ---------- View state ----------
const V = { book: 'personal', month: null, cat: null, q: '', showTransfers: false, limit: 60 };

function allTx() {
  const ctx = { overrides: ovMap(), rules: S.rules, holder: S.holder, salary: S.salary };
  return Object.values(S.txns).map(t => ({ ...t, cat: categorise(t, ctx) }));
}
const monthsOf = list => [...new Set(list.map(t => t.date.slice(0, 7)))].sort();

// Per-month totals for one book
function summarise(list) {
  const byCat = {}; let spent = 0, moneyIn = 0, toPots = 0, ownNet = 0;
  for (const t of list) {
    const c = catById(t.cat);
    if (c.kind === 'spend') { byCat[c.id] = (byCat[c.id] || 0) - t.amount; spent -= t.amount; }
    else if (c.kind === 'income') { byCat[c.id] = (byCat[c.id] || 0) + t.amount; moneyIn += t.amount; }
    else { if (!isPotInternal(t)) byCat[c.id] = (byCat[c.id] || 0) - t.amount; if (c.id === 'pots' && !isPotInternal(t)) toPots -= t.amount; if (c.id === 'own') ownNet += t.amount; }
  }
  // Money arriving from your own other accounts (e.g. where salary lands) counts as money in
  if (ownNet > 0) moneyIn += ownNet;
  return { byCat, spent, moneyIn, toPots };
}

// ---------- Render ----------
function render() {
  const all = allTx();
  const bookTx = all.filter(t => t.book === V.book);
  const months = monthsOf(bookTx);
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.book === V.book));

  const sel = $('#monthSel');
  if (!months.includes(V.month)) V.month = months[months.length - 1] || null;
  sel.innerHTML = months.map(m => `<option value="${m}">${monthName(m)}</option>`).join('') || '<option>No data</option>';
  sel.value = V.month || '';
  const mi = months.indexOf(V.month);
  $('#prevM').disabled = mi <= 0; $('#nextM').disabled = mi < 0 || mi >= months.length - 1;

  if (!months.length) return renderEmpty();

  const byMonth = {}; for (const m of months) byMonth[m] = summarise(bookTx.filter(t => t.date.startsWith(m)));
  const cur = byMonth[V.month];
  const prev = months.slice(Math.max(0, mi - 3), mi);
  const avg = id => prev.length ? prev.reduce((s, m) => s + (byMonth[m].byCat[id] || 0), 0) / prev.length : null;

  const monthTx = bookTx.filter(t => t.date.startsWith(V.month));
  const net = cur.moneyIn - cur.spent;
  const inLabel = V.book === 'shared' ? 'Paid in' : 'Money in';

  // Pinned tiles
  const tiles = (S.pinned[V.book] || []).map(id => {
    const c = catById(id); const v = cur.byCat[id] || 0; const a = avg(id);
    let cmp = 'First month';
    if (a !== null) {
      const d = v - a;
      cmp = Math.abs(d) < 100 ? `About the same as avg` :
        `<span class="${(d > 0) === (c.kind === 'spend') ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${fmt0(Math.abs(d))}</span> vs ${prev.length}-mo avg`;
    }
    return `<button class="tile" data-cat="${c.id}" aria-pressed="${V.cat === c.id}">
      <div class="t-name">${esc(c.name)}</div><div class="t-val num">${fmt0(v)}</div><div class="t-cmp">${cmp}</div></button>`;
  }).join('');

  // Category rows
  const rows = kind => S.categories.filter(c => c.kind === kind && cur.byCat[c.id])
    .sort((a, b) => cur.byCat[b.id] - cur.byCat[a.id]);
  const spendRows = rows('spend');
  // Pie: five largest categories get colours (in size order, so neighbouring slices use
  // neighbouring, colour-blind-checked palette slots); the rest share one grey slice.
  const positive = spendRows.filter(c => cur.byCat[c.id] > 0);
  const top = positive.slice(0, positive.length > 6 ? 5 : 6).map((c, i) => ({ id: c.id, name: c.name, v: cur.byCat[c.id], col: i < 5 ? `var(--s${i + 1})` : 'var(--s-rest)' }));
  const restIds = positive.slice(top.length).map(c => c.id);
  const slices = restIds.length ? [...top, { id: null, name: `Everything else (${restIds.length})`, v: restIds.reduce((s, id) => s + cur.byCat[id], 0), col: 'var(--s-rest)' }] : top;
  const swatch = id => { const sl = top.find(x => x.id === id); return sl ? sl.col : restIds.includes(id) ? 'var(--s-rest)' : 'transparent'; };
  const catRow = (c, max, total) => {
    const v = cur.byCat[c.id]; const n = monthTx.filter(t => t.cat === c.id && !isPotInternal(t)).length;
    const pct = total > 0 && v > 0 ? Math.round(v / total * 100) + '% · ' : '';
    return `<button class="cat-row" data-cat="${c.id}" aria-pressed="${V.cat === c.id}">
      <span class="c-name">${max ? `<i class="sw" style="background:${swatch(c.id)}"></i>` : ''}${esc(c.name)}</span><span class="c-val num">${c.kind === 'transfer' ? (v >= 0 ? fmt(v) + ' out' : '+' + fmt(-v) + ' in') : fmt(v)}</span>
      <span class="c-meta" ${max ? 'style="padding-left:18px"' : ''}>${pct}${n} transaction${n === 1 ? '' : 's'}</span></button>`;
  };
  const incomeRows = rows('income'), transferRows = rows('transfer');

  // Trend
  const trendMonths = months.slice(Math.max(0, mi - 11), mi + 1);
  const trendVal = m => V.cat ? (byMonth[m].byCat[V.cat] || 0) : byMonth[m].spent;
  const trendTitle = V.cat ? catById(V.cat).name : 'Total spending';

  $('#main').innerHTML = `
  <div class="grid">
    <div class="col">
      <section class="card">
        <div class="hero-label">Spent in ${monthName(V.month)}${V.book === 'shared' ? ' · shared' : ''}</div>
        <div class="hero-value num">${fmt(cur.spent)}</div>
        <div class="hero-stats">
          <div>${inLabel}<b class="num">${fmt0(cur.moneyIn)}</b></div>
          <div>Net<b class="num" style="color:${net >= 0 ? 'var(--pos)' : 'var(--neg)'}">${net >= 0 ? '+' : '−'}${fmt0(Math.abs(net))}</b></div>
          <div>Into pots<b class="num">${fmt0(cur.toPots)}</b></div>
        </div>
      </section>
      <section class="tiles">${tiles}</section>
      <section class="card">
        <h2>${esc(trendTitle)}<span class="spacer"></span>${V.cat ? '<button class="link" data-clear>Show all</button>' : ''}</h2>
        <div class="chart-sub">Monthly, last ${trendMonths.length} month${trendMonths.length === 1 ? '' : 's'} · tap a bar to jump to that month</div>
        <div class="chart" id="chart"></div>
      </section>
      <section class="card">
        <h2>Spending by category</h2>
        ${slices.length ? `<div class="donut ${V.cat ? 'has-sel' : ''}" id="donut"></div>` : ''}
        ${spendRows.map(c => catRow(c, 1, cur.spent)).join('') || '<p style="color:var(--text-2)">Nothing spent this month.</p>'}
        ${incomeRows.length ? `<div class="sub-head" style="display:flex"><span style="flex:1">Income</span><span class="num">${fmt(incomeRows.reduce((s, c) => s + cur.byCat[c.id], 0))}</span></div>${incomeRows.map(c => catRow(c, 0, 0)).join('')}` : ''}
        ${transferRows.length ? `<div class="sub-head">Transfers <span style="text-transform:none;letter-spacing:0">· between your own accounts and pots</span></div>${transferRows.map(c => catRow(c, 0, 0)).join('')}` : ''}
      </section>
    </div>
    <div class="col">
      <section class="card" id="txCard"></section>
    </div>
  </div>`;

  drawChart(trendMonths.map(m => ({ m, v: trendVal(m) })));
  drawDonut(slices, cur.spent);
  renderTx(all, bookTx, monthTx);
}

function renderTx(all, bookTx, monthTx) {
  const searching = V.q.trim().length > 0;
  let list = searching ? bookTx : monthTx;
  if (searching) { const q = V.q.trim().toUpperCase(); list = list.filter(t => t.description.toUpperCase().includes(q) || catById(t.cat).name.toUpperCase().includes(q)); }
  if (V.cat) list = list.filter(t => t.cat === V.cat);
  list = list.filter(t => !isPotInternal(t));
  const hiddenTransfers = V.cat ? 0 : list.filter(t => catById(t.cat).kind === 'transfer').length;
  if (!V.showTransfers && !V.cat) list = list.filter(t => catById(t.cat).kind !== 'transfer');
  list.sort((a, b) => b.date.localeCompare(a.date) || a.seq - b.seq);
  const total = list.length; const shown = list.slice(0, V.limit);

  let html = '', lastDay = '';
  for (const t of shown) {
    if (t.date !== lastDay) { html += `<div class="day">${dayName(t.date)}</div>`; lastDay = t.date; }
    const c = catById(t.cat);
    html += `<button class="tx ${c.kind === 'transfer' ? 'muted' : ''}" data-tx="${esc(t.id)}">
      <span class="x-name">${esc(displayName(t.description))}</span>
      <span class="x-amt num ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${fmt(t.amount).replace('-', '−')}</span>
      <span class="x-sub"><span class="chip">${esc(c.name)}</span>${t.account.startsWith('Pot:') ? esc(t.account.slice(5)) + ' pot' : ''}</span>
      <span></span></button>`;
  }
  $('#txCard').innerHTML = `
    <h2>Transactions${V.cat ? ' · ' + esc(catById(V.cat).name) : ''}<span class="spacer"></span><span class="num" style="text-transform:none;letter-spacing:0">${total}</span></h2>
    <input class="search" id="search" type="search" placeholder="Search all months…" value="${esc(V.q)}">
    <div class="filters">
      ${V.cat ? `<button class="pill on" data-clear>${esc(catById(V.cat).name)} ✕</button>` : ''}
      ${hiddenTransfers || V.showTransfers ? `<button class="pill ${V.showTransfers ? 'on' : ''}" id="tTransfers">${V.showTransfers ? 'Hide' : 'Show'} transfers${V.showTransfers ? '' : ' (' + hiddenTransfers + ')'}</button>` : ''}
    </div>
    ${html || '<p style="color:var(--text-2)">No transactions.</p>'}
    ${total > V.limit ? `<button class="btn more" id="moreTx">Show ${Math.min(60, total - V.limit)} more</button>` : ''}`;
  const s = $('#search');
  s.oninput = () => { V.q = s.value; V.limit = 60; const pos = s.selectionStart; renderTx(allTx(), allTx().filter(t => t.book === V.book), allTx().filter(t => t.book === V.book && t.date.startsWith(V.month))); const n = $('#search'); n.focus(); n.setSelectionRange(pos, pos); };
}

function renderEmpty() {
  const shared = V.book === 'shared';
  $('#main').innerHTML = `<div class="card empty">
    <h1>${shared ? 'No shared account statements yet' : 'Upload your first statement'}</h1>
    <p>${shared
      ? 'Upload a Monzo <b>joint account</b> PDF statement. It is recognised automatically and kept separate from your personal account.'
      : 'Download a monthly PDF statement from the Monzo app, then upload it here. Everything is read on this device and nothing is sent anywhere.'}</p>
    <button class="btn primary" id="emptyUpload">Upload statement</button>
    ${!matchMedia('(display-mode: standalone)').matches ? `<p style="margin-top:22px;font-size:13px">Tip: add this page to your home screen to open it full screen.<br>iPhone: Share → Add to Home Screen. Android: ⋮ → Install app.</p>` : ''}
  </div>`;
}

// ---------- Chart (single series, so one hue; selected month in full accent) ----------
function drawChart(data) {
  const el = $('#chart'); if (!el) return;
  const W = el.clientWidth || 320, H = 180, padT = 18, padB = 22;
  const max = Math.max(1, ...data.map(d => d.v));
  const step = W / data.length, bw = Math.min(36, step - 2 * Math.max(2, step * 0.18));
  const y = v => padT + (H - padT - padB) * (1 - Math.max(0, v) / max);
  const ticks = [0, max / 2, max];
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly totals">`;
  for (const t of ticks) svg += `<line x1="0" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)" stroke-width="1"/>
    <text x="0" y="${y(t) - 4}" font-size="10" fill="var(--text-3)">${t ? fmt0(t) : ''}</text>`;
  data.forEach((d, i) => {
    const x = i * step + (step - bw) / 2, top = y(d.v), h = Math.max(0, H - padB - top);
    const r = Math.min(4, h, bw / 2);
    const fill = d.m === V.month ? 'var(--accent)' : 'var(--accent-mid)';
    if (h > 0) svg += `<path d="M${x},${H - padB} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${H - padB} Z" fill="${fill}"/>`;
    svg += `<text x="${x + bw / 2}" y="${H - 6}" font-size="11" text-anchor="middle" fill="${d.m === V.month ? 'var(--text)' : 'var(--text-3)'}" font-weight="${d.m === V.month ? 600 : 400}">${monthShort(d.m)}</text>`;
    svg += `<rect x="${i * step}" y="0" width="${step}" height="${H}" fill="transparent" data-i="${i}" style="cursor:pointer"/>`;
  });
  el.innerHTML = svg + '</svg><div class="tip"></div>';
  const tip = el.querySelector('.tip');
  el.querySelectorAll('rect[data-i]').forEach(r => {
    const d = data[+r.dataset.i];
    const show = () => { tip.innerHTML = `${monthName(d.m)}: <b>${fmt(d.v)}</b>`; tip.style.left = `${(+r.dataset.i + 0.5) * step / W * 100}%`; tip.style.top = `${y(d.v) - 6}px`; tip.classList.add('show'); };
    r.addEventListener('mouseenter', show);
    r.addEventListener('mouseleave', () => tip.classList.remove('show'));
    r.addEventListener('click', () => { V.month = d.m; V.limit = 60; render(); });
  });
}

// ---------- Donut ----------
function drawDonut(slices, spent) {
  const el = $('#donut'); if (!el) return;
  const total = slices.reduce((s, x) => s + x.v, 0); if (total <= 0) return el.remove();
  const R = 100, r = 62, C = 110;
  const pt = (a, rad) => [C + rad * Math.sin(a), C - rad * Math.cos(a)];
  let a0 = 0, paths = '';
  slices.forEach((s, i) => {
    const a1 = a0 + s.v / total * 2 * Math.PI, big = a1 - a0 > Math.PI ? 1 : 0;
    const d = slices.length === 1
      ? `M${C},${C - R} A${R},${R} 0 1 1 ${C - 0.01},${C - R} Z M${C},${C - r} A${r},${r} 0 1 0 ${C + 0.01},${C - r} Z`
      : (() => { const [x1, y1] = pt(a0, R), [x2, y2] = pt(a1, R), [x3, y3] = pt(a1, r), [x4, y4] = pt(a0, r);
          return `M${x1},${y1} A${R},${R} 0 ${big} 1 ${x2},${y2} L${x3},${y3} A${r},${r} 0 ${big} 0 ${x4},${y4} Z`; })();
    paths += `<path d="${d}" fill="${s.col}" stroke="var(--card)" stroke-width="2" stroke-linejoin="round" fill-rule="evenodd" data-i="${i}" class="${s.id && s.id === V.cat ? 'sel' : ''}"/>`;
    a0 = a1;
  });
  const selSlice = slices.find(s => s.id && s.id === V.cat);
  const midHtml = s => s ? `<b class="num">${fmt0(s.v)}</b><span>${esc(s.name)} · ${Math.round(s.v / total * 100)}%</span>` : `<b class="num">${fmt0(spent)}</b><span>spent</span>`;
  el.innerHTML = `<svg viewBox="0 0 220 220" role="img" aria-label="Spending split by category">${paths}</svg><div class="mid">${midHtml(selSlice)}</div>`;
  const mid = el.querySelector('.mid');
  el.querySelectorAll('path').forEach(p => {
    const s = slices[+p.dataset.i];
    p.addEventListener('mouseenter', () => { mid.innerHTML = midHtml(s); });
    p.addEventListener('mouseleave', () => { mid.innerHTML = midHtml(selSlice); });
    p.addEventListener('click', () => { if (!s.id) { mid.innerHTML = midHtml(s); return; } V.cat = V.cat === s.id ? null : s.id; V.limit = 60; render(); });
  });
}

// ---------- Sheets ----------
function openSheet(html, onMount) {
  closeSheet(); document.querySelector('.toast')?.remove();
  const scrim = document.createElement('div'); scrim.className = 'scrim';
  scrim.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  scrim.addEventListener('click', e => { if (e.target === scrim) closeSheet(); });
  document.body.append(scrim); document.body.style.overflow = 'hidden';
  onMount?.(scrim.querySelector('.sheet'));
}
function closeSheet() { document.querySelector('.scrim')?.remove(); document.body.style.overflow = ''; }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

function newCategory() {
  const name = prompt('Name for the new category:');
  if (!name?.trim()) return null;
  const isIncome = confirm('Is this money coming IN (e.g. income)?\nOK = money in, Cancel = spending');
  const id = 'c' + Date.now().toString(36);
  S.categories.push({ id, name: name.trim(), kind: isIncome ? 'income' : 'spend', custom: true, t: now() });
  save(); return id;
}

function openTx(id) {
  const t = allTx().find(x => x.id === id); if (!t) return;
  let chosen = t.cat;
  const key = suggestKey(t.description);
  const draw = sheet => {
    const cats = S.categories.filter(c => c.id !== 'contrib' || t.book === 'shared').filter(c => c.id !== 'shared' || t.book === 'personal');
    sheet.innerHTML = `
      <h3>${esc(displayName(t.description))}</h3>
      <div class="meta">${dayName(t.date)} · <b class="num">${fmt(t.amount)}</b> · ${esc(t.account)}<br>${esc(t.description)}${t.note ? '<br>' + esc(t.note) : ''}</div>
      <div class="cat-grid">${cats.map(c => `<button data-c="${c.id}" class="${c.id === chosen ? 'on' : ''}">${esc(c.name)}</button>`).join('')}
        <button class="add" data-new>+ New category</button></div>
      <div class="rule-box">
        <label><input type="checkbox" id="always" checked> Always use this for transactions containing:</label>
        <input type="text" id="ruleText" value="${esc(key)}" autocapitalize="off" autocomplete="off" spellcheck="false">
        <div class="hint" id="ruleHint"></div>
      </div>
      <div class="actions"><button class="btn" data-cancel>Cancel</button><button class="btn primary" data-save>Save</button></div>`;
    const hint = () => {
      const txt = sheet.querySelector('#ruleText').value.trim().toUpperCase();
      const on = sheet.querySelector('#always').checked;
      const n = txt ? Object.values(S.txns).filter(x => x.book === t.book && x.description.toUpperCase().includes(txt)).length : 0;
      sheet.querySelector('#ruleHint').textContent = !on ? 'Only this transaction will change.' :
        !txt ? 'Enter some text to match.' :
        !t.description.toUpperCase().includes(txt) ? 'This text doesn’t appear in this transaction’s description.' :
        `Matches ${n} transaction${n === 1 ? '' : 's'} in your ${t.book} account, plus future uploads.`;
    };
    hint();
    sheet.querySelector('#ruleText').oninput = hint;
    sheet.querySelector('#always').onchange = hint;
    sheet.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { chosen = b.dataset.c; sheet.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x.dataset.c === chosen)); });
    sheet.querySelector('[data-new]').onclick = () => { const nid = newCategory(); if (nid) { chosen = nid; draw(sheet); } };
    sheet.querySelector('[data-cancel]').onclick = closeSheet;
    sheet.querySelector('[data-save]').onclick = () => {
      const always = sheet.querySelector('#always').checked;
      const txt = sheet.querySelector('#ruleText').value.trim();
      if (always && txt) {
        const rule = { text: txt, cat: chosen, book: t.book, t: now() };
        S.rules = S.rules.filter(r => ruleKey(r) !== ruleKey(rule));
        S.rules.unshift(rule);
        // drop one-off overrides this rule now covers, so the rule wins
        for (const x of Object.values(S.txns)) if (x.book === t.book && S.overrides[x.id] && x.description.toUpperCase().includes(txt.toUpperCase())) { delete S.overrides[x.id]; S.tomb.ov[x.id] = now(); }
        if (!t.description.toUpperCase().includes(txt.toUpperCase())) S.overrides[t.id] = { c: chosen, t: now() };
      } else {
        S.overrides[t.id] = { c: chosen, t: now() };
      }
      save(); closeSheet(); render();
    };
  };
  openSheet('', draw);
}

function openSettings() {
  const draw = sheet => {
    const catOpts = sel => S.categories.map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const counts = {};
    for (const t of Object.values(S.txns)) counts[t.book] = (counts[t.book] || 0) + 1;
    sheet.innerHTML = `
      <h3>Settings</h3>
      <div class="meta">${counts.personal || 0} personal and ${counts.shared || 0} shared transactions stored on this device.</div>

      <div class="set-sec"><h4>Headline cards</h4><p>The four categories shown as cards at the top of each view.</p>
        ${['personal', 'shared'].map(b => `<div style="font-size:13px;color:var(--text-2);margin:8px 0 4px">${b === 'personal' ? 'Personal' : 'Shared'}</div>
          <div class="set-list">${[0, 1, 2, 3].map(i => `<div class="set-item"><span class="grow">Card ${i + 1}</span><select data-pin="${b}:${i}">${catOpts(S.pinned[b][i])}</select></div>`).join('')}</div>`).join('')}
      </div>

      <div class="set-sec"><h4>Categories</h4>
        <div class="set-list">${S.categories.map(c => `<div class="set-item"><span class="grow">${esc(c.name)} <span style="color:var(--text-3);font-size:12px">${c.kind === 'spend' ? '' : c.kind === 'income' ? '· money in' : '· transfer, not counted'}</span></span>
          <button data-rename="${c.id}">Rename</button>${c.custom ? `<button data-delcat="${c.id}" class="danger" style="color:var(--neg)">Delete</button>` : ''}</div>`).join('')}</div>
        <div class="btn-row" style="margin-top:8px"><button class="btn" data-addcat>+ New category</button></div>
      </div>

      <div class="set-sec"><h4>Salary</h4>
        <p>A transfer from yourself into your personal account counts as salary when it is at least this much and arrives on or after this day of the month. Smaller or earlier ones count as own-account transfers.</p>
        <div class="set-list">
          <div class="set-item"><span class="grow">At least (£)</span><input id="salMin" type="number" inputmode="decimal" min="0" step="50" value="${S.salary.min / 100}" style="width:110px;border:1px solid var(--line);background:var(--card);border-radius:6px;padding:4px 6px"></div>
          <div class="set-item"><span class="grow">On or after day</span><input id="salDay" type="number" inputmode="numeric" min="1" max="31" value="${S.salary.fromDay}" style="width:110px;border:1px solid var(--line);background:var(--card);border-radius:6px;padding:4px 6px"></div>
        </div>
      </div>

      <div class="set-sec"><h4>Rules you’ve taught it (${S.rules.length})</h4>
        <p>Checked before the built-in rules, top first. Tap any transaction to add one.</p>
        <div class="set-list">${S.rules.map((r, i) => `<div class="set-item"><span class="grow"><code>${esc(r.text)}</code> → ${esc(catById(r.cat).name)} <span style="color:var(--text-3);font-size:12px">· ${r.book}</span></span><button data-delrule="${i}" style="color:var(--neg)">Remove</button></div>`).join('') || '<div class="set-item"><span class="grow" style="color:var(--text-3)">None yet</span></div>'}</div>
        ${Object.keys(S.overrides).length ? `<p style="margin-top:8px">Plus ${Object.keys(S.overrides).length} one-off change(s). <button class="link" data-clearov>Reset them</button></p>` : ''}
      </div>

      <div class="set-sec"><h4>Statements uploaded</h4>
        <div class="set-list">${S.imports.slice().reverse().map(im => `<div class="set-item"><span class="grow">${esc(im.period || im.file)} · ${im.book === 'shared' ? 'Shared' : 'Personal'}</span><span style="font-size:12px;color:var(--text-3)">${im.added} new</span></div>`).join('') || '<div class="set-item"><span class="grow" style="color:var(--text-3)">None yet</span></div>'}</div>
      </div>

      ${syncSection()}

      <div class="set-sec"><h4>Your data</h4>
        <p>A backup file is a snapshot you can keep safe, or use instead of sync to move data between devices.</p>
        <div class="btn-row">
          <button class="btn" data-backup>Export backup</button>
          <button class="btn" data-restore>Restore backup</button>
          <button class="btn" data-csv>Export CSV for Excel</button>
          <button class="btn danger" data-wipe>Delete all data</button>
        </div>
      </div>
      <div class="actions" style="margin-top:6px"><button class="btn primary" data-close>Done</button></div>`;

    sheet.querySelectorAll('[data-pin]').forEach(s => s.onchange = () => { const [b, i] = s.dataset.pin.split(':'); S.pinned[b][+i] = s.value; S.pinned.t = now(); save(); render(); });
    sheet.querySelectorAll('[data-rename]').forEach(b => b.onclick = () => { const c = catById(b.dataset.rename); const n = prompt('New name:', c.name); if (n?.trim()) { c.name = n.trim(); c.t = now(); save(); draw(sheet); render(); } });
    sheet.querySelectorAll('[data-delcat]').forEach(b => b.onclick = () => {
      const id = b.dataset.delcat; if (!confirm('Delete this category? Its transactions go back to automatic categorisation.')) return;
      S.categories = S.categories.filter(c => c.id !== id); S.tomb.cats[id] = now();
      for (const r of S.rules.filter(r => r.cat === id)) S.tomb.rules[ruleKey(r)] = now();
      S.rules = S.rules.filter(r => r.cat !== id);
      for (const k in S.overrides) if (S.overrides[k].c === id) { delete S.overrides[k]; S.tomb.ov[k] = now(); }
      for (const b of ['personal', 'shared']) S.pinned[b] = S.pinned[b].map(p => p === id ? 'other' : p);
      S.pinned.t = now();
      if (V.cat === id) V.cat = null; save(); draw(sheet); render();
    });
    const salSave = () => {
      const min = Math.round(parseFloat(sheet.querySelector('#salMin').value) * 100), day = parseInt(sheet.querySelector('#salDay').value, 10);
      if (!(min >= 0) || !(day >= 1 && day <= 31)) return;
      S.salary = { min, fromDay: day, t: now() }; save(); render();
    };
    sheet.querySelector('#salMin').onchange = salSave; sheet.querySelector('#salDay').onchange = salSave;
    sheet.querySelector('[data-addcat]').onclick = () => { if (newCategory()) { draw(sheet); render(); } };
    sheet.querySelectorAll('[data-delrule]').forEach(b => b.onclick = () => { const [r] = S.rules.splice(+b.dataset.delrule, 1); S.tomb.rules[ruleKey(r)] = now(); save(); draw(sheet); render(); });
    sheet.querySelector('[data-clearov]')?.addEventListener('click', () => { if (confirm('Reset all one-off category changes?')) { for (const k in S.overrides) S.tomb.ov[k] = now(); S.overrides = {}; save(); draw(sheet); render(); } });
    sheet.querySelector('[data-backup]').onclick = () => download(`budget-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S), 'application/json');
    sheet.querySelector('[data-restore]').onclick = () => $('#restoreIn').click();
    sheet.querySelector('[data-csv]').onclick = exportCsv;
    sheet.querySelector('[data-wipe]').onclick = () => {
      const synced = !!getConfig();
      if (!confirm(`Delete ALL transactions, rules and categories${synced ? ' — on every synced device' : ' from this device'}? This cannot be undone. Export a backup first if unsure.`)) return;
      S = fresh(); S.wipedAt = now(); save(); V.cat = null; closeSheet(); render(); toast('All data deleted.');
      if (synced) runSync({ forcePush: true });
    };
    sheet.querySelector('[data-close]').onclick = closeSheet;
    bindSync(sheet, draw);
  };
  openSheet('', draw);
}

async function download(name, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function exportCsv() {
  const q = v => /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v;
  const rows = [['Date', 'Account type', 'Account', 'Description', 'Name', 'Category', 'Category kind', 'Amount', 'Balance']];
  for (const t of allTx().sort((a, b) => a.date.localeCompare(b.date) || b.seq - a.seq)) {
    const c = catById(t.cat);
    rows.push([t.date, t.book, t.account, t.description, displayName(t.description), c.name, c.kind, (t.amount / 100).toFixed(2), t.balance === null ? '' : (t.balance / 100).toFixed(2)]);
  }
  download(`budget-transactions-${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n'), 'text/csv');
}

// ---------- Upload ----------
let pdfjsPromise;
function getPdfjs() {
  pdfjsPromise ||= import('./vendor/pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href; return m; });
  return pdfjsPromise;
}

async function importFiles(files) {
  if (!files.length) return;
  const busy = document.createElement('div'); busy.className = 'busy'; busy.textContent = 'Reading statement…'; document.body.append(busy);
  const msgs = []; let jump = null;
  try {
    const [{ readStatementPdf }, pdfjs] = await Promise.all([import('./parser.js'), getPdfjs()]);
    for (const f of files) {
      try {
        const r = await readStatementPdf(pdfjs, new Uint8Array(await f.arrayBuffer()));
        if (!r.transactions.length) { msgs.push(`<b>${esc(f.name)}</b>: no transactions found. Is it a Monzo PDF statement?`); continue; }
        if (!S.holder && r.holder) S.holder = r.holder;
        let added = 0, dupes = 0;
        for (const t of r.transactions) { if (S.txns[t.id]) dupes++; else { S.txns[t.id] = t; added++; } }
        const book = r.transactions[0].book;
        S.imports.push({ file: f.name, period: r.period, book, added, dupes, at: new Date().toISOString() });
        const ok = Object.values(r.accounts).every(a => !a.breaks);
        const label = r.period ? monthName(r.period.slice(6, 10) + '-' + r.period.slice(3, 5)) : f.name;
        msgs.push(`<b>${esc(label)}</b> · ${book === 'shared' ? 'Shared' : 'Personal'}: ${added} new${dupes ? `, ${dupes} already had` : ''}. ${ok ? '✓ Balances reconcile.' : '⚠ ' + esc(r.warnings.join('; '))}`);
        jump = { book, month: r.transactions.map(t => t.date).sort().pop().slice(0, 7) };
      } catch (e) { console.error(e); msgs.push(`<b>${esc(f.name)}</b>: couldn’t read this file (${esc(e.message)}).`); }
    }
    save();
  } finally { busy.remove(); }
  if (jump) { V.book = jump.book; V.month = jump.month; V.cat = null; V.q = ''; }
  render(); toast(msgs.join('<br>'), 7000);
}

// ---------- Sync ----------
let syncTimer, syncing = false, syncAgain = false, syncState = { status: 'off', msg: '' };
const isDirty = () => localStorage.getItem(DIRTY_KEY) === '1';
const deviceName = () => /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' :
  /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows PC' : 'browser';
function setSync(status, msg = '') {
  syncState = { status, msg };
  const dot = $('#syncDot'); if (dot) { dot.dataset.s = status; dot.title = syncLabel(); }
  const el = document.getElementById('syncStatus'); if (el) el.textContent = syncLabel();
}
function syncLabel() {
  const cfg = getConfig(); const when = cfg?.lastSync ? new Date(cfg.lastSync).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
  return { off: 'Sync is off', syncing: 'Syncing…', ok: `Synced · last ${when}`, offline: `Offline · will sync when back online (last ${when})`,
    error: `Sync problem: ${syncState.msg}` }[syncState.status];
}
function scheduleSync(delay = 1500) { if (!getConfig()) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => runSync(), delay); }
async function runSync(opts = {}) {
  if (!getConfig()) return setSync('off');
  if (syncing) { syncAgain = true; return; }
  if (!navigator.onLine) return setSync('offline');
  syncing = true; setSync('syncing');
  const startRev = localRev;
  try {
    const res = await syncOnce({
      getLocal: () => S, isDirty, merge, forcePush: opts.forcePush,
      apply: (state, { dirty }) => {
        if (localRev !== startRev) { S = merge(S, state); localStorage.setItem(DIRTY_KEY, '1'); } // edited mid-sync: keep both
        else { S = normalise(state); if (dirty) localStorage.setItem(DIRTY_KEY, '1'); }
        persist(); render();
      },
      markClean: () => { if (localRev === startRev) localStorage.removeItem(DIRTY_KEY); },
    });
    setSync('ok');
    if (res === 'pulled' || res === 'merged') toast('Updated with changes from your other device.', 2500);
  } catch (e) {
    console.error(e); setSync('error', e.message);
  } finally {
    syncing = false;
    if (syncAgain || isDirty()) { syncAgain = false; if (syncState.status !== 'error') scheduleSync(500); }
  }
}

function syncSection() {
  const cfg = getConfig();
  if (cfg) return `<div class="set-sec"><h4>Sync between devices</h4>
      <p id="syncStatus">${esc(syncLabel())}</p>
      <p>Repository: <code>${esc(cfg.repo)}</code> · this device: ${esc(cfg.device || '')}</p>
      <div class="btn-row">
        <button class="btn" data-syncnow>Sync now</button>
        <button class="btn" data-setupcode>Set up another device</button>
        <button class="btn danger" data-unsync>Turn off on this device</button>
      </div>
      <div id="setupOut" class="hidden" style="margin-top:10px"></div></div>`;
  return `<div class="set-sec"><h4>Sync between devices</h4>
      <p>Keeps your phone and computer in step automatically through a <b>private</b> GitHub repository. Data is encrypted with your passphrase before it leaves the device.</p>
      <details style="margin-bottom:10px"><summary style="font-size:13px;cursor:pointer">Have a setup code from your other device?</summary>
        <input class="search" id="sCode" placeholder="Paste BUDGET1:… code" autocomplete="off" style="margin-top:8px">
        <button class="btn primary" data-usecode>Connect with code</button></details>
      <div class="set-list">
        <input class="search" id="sRepo" placeholder="Repository, e.g. Asteroid180/budget-data" autocapitalize="off" autocomplete="off" spellcheck="false" style="margin:0">
        <input class="search" id="sToken" type="password" placeholder="Access token (github_pat_…)" autocomplete="off" style="margin:0">
        <input class="search" id="sPass" type="password" placeholder="Passphrase (same on every device)" autocomplete="new-password" style="margin:0">
      </div>
      <p style="margin-top:8px">Use a long passphrase you won’t forget: without it the synced copy can’t be read.</p>
      <div class="btn-row"><button class="btn primary" data-connect>Connect</button></div>
      <p id="syncErr" style="color:var(--neg)"></p></div>`;
}

async function connectSync(sheet, draw, c) {
  const err = sheet.querySelector('#syncErr'); const btns = sheet.querySelectorAll('[data-connect],[data-usecode]');
  const cfg = { repo: c.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''), token: c.token.trim(), pass: c.pass, device: deviceName() };
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo) || !cfg.token || !cfg.pass) { if (err) err.textContent = 'Fill in all three fields.'; return; }
  btns.forEach(b => b.disabled = true); if (err) err.textContent = 'Checking…';
  try {
    const kind = await testConfig(cfg);
    setConfig(cfg);
    if (Object.keys(S.txns).length || kind === 'new') localStorage.setItem(DIRTY_KEY, '1'); // merge what's here with what's there
    await runSync();
    draw(sheet);
    toast(kind === 'existing' ? 'Connected and synced with your other device.' : 'Sync is on. Now connect your other device.');
  } catch (e) { if (err) err.textContent = e.code === 'pass' ? 'Wrong passphrase for the data already in that repository.' : e.message; }
  finally { btns.forEach(b => b.disabled = false); }
}

function bindSync(sheet, draw) {
  sheet.querySelector('[data-connect]')?.addEventListener('click', () => connectSync(sheet, draw, {
    repo: sheet.querySelector('#sRepo').value, token: sheet.querySelector('#sToken').value, pass: sheet.querySelector('#sPass').value }));
  sheet.querySelector('[data-usecode]')?.addEventListener('click', () => {
    try { connectSync(sheet, draw, readSetupCode(sheet.querySelector('#sCode').value)); }
    catch (e) { sheet.querySelector('#syncErr').textContent = e.message; }
  });
  sheet.querySelector('[data-syncnow]')?.addEventListener('click', () => runSync());
  sheet.querySelector('[data-unsync]')?.addEventListener('click', () => {
    if (!confirm('Stop syncing on this device? Your data stays here and in the repository.')) return;
    setConfig(null); setSync('off'); draw(sheet);
  });
  sheet.querySelector('[data-setupcode]')?.addEventListener('click', async () => {
    const code = makeSetupCode(getConfig()); const out = sheet.querySelector('#setupOut');
    let copied = false; try { await navigator.clipboard.writeText(code); copied = true; } catch {}
    out.classList.remove('hidden');
    out.innerHTML = `<p>${copied ? 'Copied. ' : ''}On the other device, open Budget → Settings → “Have a setup code…” and paste it. <b>Treat it like a password</b>: it contains your token and passphrase. Delete it from wherever you paste it in transit.</p>
      <input class="search" readonly value="${esc(code)}">`;
    out.querySelector('input').onclick = e => e.target.select();
  });
}

// ---------- Events ----------
$('#uploadBtn').onclick = () => $('#fileIn').click();
$('#settingsBtn').onclick = openSettings;
$('#fileIn').onchange = e => { importFiles([...e.target.files]); e.target.value = ''; };
$('#restoreIn').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.version !== 1 || !d.txns) throw new Error('not a budget backup');
    if (!confirm(`Replace the data on this device with this backup (${Object.keys(d.txns).length} transactions)?`)) return;
    S = normalise(d); S.wipedAt = now(); save(); closeSheet(); render(); toast('Backup restored.');
    if (getConfig()) runSync({ forcePush: true });
  } catch (err) { toast('That file isn’t a valid backup: ' + esc(err.message)); }
};
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => { V.book = b.dataset.book; V.cat = null; V.month = null; V.limit = 60; render(); });
$('#monthSel').onchange = e => { V.month = e.target.value; V.limit = 60; render(); };
$('#prevM').onclick = () => step(-1); $('#nextM').onclick = () => step(1);
function step(d) { const ms = monthsOf(Object.values(S.txns).filter(t => t.book === V.book)); const i = ms.indexOf(V.month) + d; if (ms[i]) { V.month = ms[i]; V.limit = 60; render(); } }

$('#main').addEventListener('click', e => {
  const el = e.target.closest('[data-cat],[data-clear],[data-tx],#tTransfers,#moreTx,#emptyUpload');
  if (!el) return;
  if (el.id === 'emptyUpload') return $('#fileIn').click();
  if (el.id === 'tTransfers') { V.showTransfers = !V.showTransfers; return render(); }
  if (el.id === 'moreTx') { V.limit += 60; return render(); }
  if (el.dataset.tx) return openTx(el.dataset.tx);
  if ('clear' in el.dataset) { V.cat = null; return render(); }
  if (el.dataset.cat) { V.cat = V.cat === el.dataset.cat ? null : el.dataset.cat; V.limit = 60; render(); if (V.cat && innerWidth < 900) $('#txCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 150); });

// Drag-and-drop on desktop
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); importFiles([...e.dataTransfer.files].filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name))); });

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// Sync triggers: on open, when the app comes back to the foreground, when back online, and every few minutes
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runSync(); });
addEventListener('online', () => runSync());
setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, 5 * 60 * 1000);

render();
setSync(getConfig() ? 'ok' : 'off');
runSync();
