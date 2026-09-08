'use strict';

const API = 'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120/GetDepBoardWithDetails';
const STORE = 'getHome.config';
const DEMO_AT = 'getHome.demoAt';
const SOON_MIN = 5;
const REFRESH_SEC = 300;
const RETRY_SEC = 20;
const NUM_ROWS = 10;     // API maximum
const TIME_WINDOW = 120; // API maximum
const LEAD_SEC = 30;     // doors margin, folded into leave-by
const MIN = 60000;

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const pad = n => String(n).padStart(2, '0');
const hhmm = time => `${pad(time.getHours())}:${pad(time.getMinutes())}`;
const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ESCAPES[c]);
const stripHtml = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function parseHHMM(text, now) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const at = new Date(now);
  at.setHours(+match[1], +match[2], 0, 0);
  if (at - now < -60 * MIN) at.setDate(at.getDate() + 1);                 // after-midnight service, seen before midnight
  if (at - now > (TIME_WINDOW + 60) * MIN) at.setDate(at.getDate() - 1);  // late-running service from yesterday
  return at;
}

function toRows(board, route, now) {
  const [origin, dest, walk] = route;
  return (board?.trainServices || []).map(service => {
    if (service.isCancelled || /cancel/i.test(service.etd || '')) return null;
    const booked = parseHHMM(service.std, now);
    const dep = parseHHMM(service.etd, now) || booked;
    if (!dep) return null;
    const stop = (service.subsequentCallingPoints || []).flatMap(leg => leg.callingPoint || []).find(p => p.crs === dest);
    const gone = new Date(+dep - LEAD_SEC * 1000);
    return {
      origin,
      originName: board.locationName || '',
      dest,
      walk,
      dep,
      gone,
      arr: stop ? parseHHMM(stop.et, now) || parseHHMM(stop.st, now) : null,
      leaveBy: new Date(+gone - walk * MIN),
      plat: service.platform || '',
      delayed: /delay/i.test(service.etd || ''),
      lateMin: booked ? Math.round((dep - booked) / MIN) : 0,
      reason: stripHtml(service.delayReason || ''),
    };
  }).filter(Boolean);
}

const boardable = (rows, now) => rows.filter(row => row.gone > now);

const dueAt = (row, now) => row.leaveBy > now ? row.leaveBy : row.gone;

const order = (rows, now) => [...rows].sort((a, b) =>
  (a.leaveBy > now) - (b.leaveBy > now) || dueAt(a, now) - dueAt(b, now));

const fmtMins = secs => {
  const mins = Math.ceil(secs / 60);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
};
const fmtMinSec = secs => `${Math.floor(secs / 60)}:${pad(Math.floor(secs % 60))}`;

function leadOf(row, now) {
  const toLeave = (row.leaveBy - now) / 1000;
  if (toLeave > SOON_MIN * 60) return { cls: 'go', label: 'Leave in', text: fmtMins(toLeave) };
  if (toLeave > 0) return { cls: 'soon', label: 'Leave', text: 'now' };
  const toDep = Math.max(0, (row.gone - now) / 1000);
  return { cls: 'late', label: 'Departs in', text: toDep > SOON_MIN * 60 ? fmtMins(toDep) : fmtMinSec(toDep) };
}

function noteOf(row) {
  if (row.delayed) return row.reason ? `Delayed · ${row.reason}` : 'Delayed';
  return row.lateMin > 0 ? `${row.lateMin} min late` : '';
}

function validate(config) {
  if (typeof config?.key !== 'string' || !config.key.trim()) return { error: 'Needs a key.' };
  if (!Array.isArray(config.routes) || !config.routes.length) return { error: 'Add at least one route.' };
  for (const route of config.routes) {
    const shown = Array.isArray(route) ? `${route[0] || '?'} → ${route[1] || '?'}`.toUpperCase() : JSON.stringify(route);
    if (!Array.isArray(route) || route.length !== 3) return { error: `Route ${shown} needs a from, a to and a walk time.` };
    const [from, to, walk] = route;
    if (!/^[A-Za-z]{3}$/.test(from) || !/^[A-Za-z]{3}$/.test(to)) return { error: `Route ${shown}: station codes are 3 letters.` };
    if (typeof walk !== 'number' || !(walk > 0)) return { error: `Route ${shown}: walk time must be a number of minutes.` };
  }
  const routes = config.routes.map(([from, to, walk]) => [from.toUpperCase(), to.toUpperCase(), walk]);
  return { config: { key: config.key.trim(), routes } };
}

function parseConfig(text) {
  try { return validate(JSON.parse(text)); } catch (e) { return { error: `Not valid JSON. ${e.message}` }; }
}

function rowHtml(row, now) {
  const lead = leadOf(row, now);
  const station = row.originName ? `<span class="name">${esc(row.originName)}</span>` : '';
  return `<div class="row ${lead.cls}">
<span class="lead"><small class="lab">${lead.label}</small><b class="num">${lead.text}</b></span>
<span class="head"><span class="from">${esc(row.origin)}</span>${station}</span>
<span class="sub">${row.walk} min walk${row.plat ? ` · <b class="plat">Plat ${esc(row.plat)}</b>` : ''}</span>
<span class="note">${esc(noteOf(row))}</span>
<span class="train">${hhmm(row.dep)} → ${esc(row.dest)}${row.arr ? ` ${hhmm(row.arr)}` : ''}</span>
</div>`;
}

function boardHtml(rows, now) {
  const live = order(boardable(rows, now), now);
  if (!live.length) return `<p class="empty">No trains home in the next ${TIME_WINDOW / 60} hours.</p>`;
  return live.map(row => rowHtml(row, now)).join('');
}

const CROSS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

function panelHtml({ key, routes, error }) {
  const backup = { key, routes: routes.filter(([from, to, walk]) => from && to && walk !== '') };
  return `<div class="panel">
<label class="field"><span>Consumer key</span>
<input id="key" type="text" spellcheck="false" autocapitalize="off" autocomplete="off" value="${esc(key)}" placeholder="from raildata.org.uk"></label>
<p class="colhead">Routes home</p>
<div class="routehead"><span>From</span><span>To</span><span>Walk</span></div>
<div id="routes">${routes.map(([from, to, walk], i) => `<div class="route">
<input class="from" maxlength="3" spellcheck="false" autocapitalize="characters" value="${esc(from)}" placeholder="EUS" aria-label="From station code">
<input class="to" maxlength="3" spellcheck="false" autocapitalize="characters" value="${esc(to)}" placeholder="WAT" aria-label="To station code">
<input class="walk" type="number" inputmode="numeric" min="1" value="${esc(walk)}" placeholder="10" aria-label="Walk minutes">
${routes.length > 1 ? `<button class="drop btn" data-i="${i}" aria-label="Remove route">${CROSS}</button>` : ''}
</div>`).join('')}</div>
<button id="add-route" class="btn">Add another route</button>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<button id="save-config" class="btn primary">Save</button>
<p class="hint">Three-letter station codes, direct trains only.</p>
<details><summary>Back up or restore</summary>
<p class="hint">Keep this text in your password manager. Pasting it back restores everything.</p>
<textarea id="json" rows="3" spellcheck="false">${esc(JSON.stringify(backup))}</textarea>
<button id="restore-config" class="btn">Restore from this text</button>
</details>
<p class="hint">Or <a href="?demo=1">see it with demo data</a>.</p>
</div>`;
}

const DEMO_ROUTES = [['EUS', 'WAT', 10], ['PAD', 'RDG', 15], ['VIC', 'GTW', 12]];

const demoTime = (base, mins) => hhmm(new Date(+base + mins * MIN));

const demoService = (base, dep, plat, dest, arr, extra) => ({
  std: demoTime(base, dep), etd: 'On time', platform: plat,
  subsequentCallingPoints: [{ callingPoint: [{ crs: dest, st: demoTime(base, arr) }] }],
  ...extra,
});

const demoBoards = base => [
  { locationName: 'London Euston', trainServices: [
    demoService(base, 13, '9', 'WAT', 35),
    demoService(base, 30, '2', 'WAT', 52),
    demoService(base, 45, '', 'WAT', 67, { etd: 'Cancelled', isCancelled: true }),
  ] },
  { locationName: 'London Paddington', trainServices: [
    demoService(base, 4, '5', 'RDG', 22),
    demoService(base, 12, '1', 'RDG', 30),
    demoService(base, 40, '5', 'RDG', 62, { etd: demoTime(base, 44) }),
  ] },
  { locationName: 'London Victoria', trainServices: null },
];

const demoRowsFrom = (base, now) => demoBoards(base).flatMap((board, i) => toRows(board, DEMO_ROUTES[i], now));

/** Anchor the fixture to one instant per session, so demo trains tick down and stay departed. */
function demoRows(now) {
  const saved = Number(sessionStorage.getItem(DEMO_AT));
  const rows = saved ? demoRowsFrom(new Date(saved), now) : [];
  if (boardable(rows, now).length) return rows;
  sessionStorage.setItem(DEMO_AT, String(+now));
  return demoRowsFrom(now, now);
}

const state = { config: null, rows: [], updated: null, panel: null, error: null, demo: false, busy: false, nextTry: 0 };
const $ = id => document.getElementById(id);

function openPanel(error) {
  const saved = localStorage.getItem(STORE);
  const { config } = parseConfig(saved || '');
  state.panel = {
    key: config?.key ?? '',
    routes: config?.routes ?? [['', '', '']],
    error: error || (saved && !config ? 'The saved config could not be read. Please re-enter it.' : null),
  };
  render();
}

/** Read the form back into the draft so a re-render never loses typing. */
function readForm() {
  state.panel.key = $('key').value.trim();
  state.panel.routes = [...document.querySelectorAll('.route')].map(row => {
    const walk = row.querySelector('.walk').value.trim();
    return [row.querySelector('.from').value.trim(), row.querySelector('.to').value.trim(), walk === '' ? '' : Number(walk)];
  });
}

function save({ config, error }) {
  if (error) { state.panel.error = error; return render(); }
  localStorage.setItem(STORE, JSON.stringify(config));
  state.config = config;
  state.demo = false;
  state.panel = null;
  refresh();
}

function saveForm() {
  readForm();
  const routes = state.panel.routes.filter(([from, to, walk]) => from || to || walk !== '');
  save(validate({ key: state.panel.key, routes }));
}

async function fetchBoard([origin, dest], key) {
  const res = await fetch(`${API}/${origin}?filterCrs=${dest}&filterType=to&numRows=${NUM_ROWS}&timeWindow=${TIME_WINDOW}`,
    { headers: { 'x-apikey': key } });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

async function refresh() {
  if (state.busy) return;
  if (state.demo) {
    state.rows = demoRows(new Date());
    state.nextTry = Date.now() + RETRY_SEC * 1000;
    return render();
  }
  if (!state.config) return openPanel();
  state.busy = true;
  try {
    const routes = state.config.routes;
    const results = await Promise.all(routes.map(route => fetchBoard(route, state.config.key).catch(e => e)));
    const failed = results.filter(result => result instanceof Error);
    if (failed.some(e => e.status === 401 || e.status === 403)) return openPanel('That key was rejected. Check it and save again.');
    if (failed.length === results.length) {
      state.error = state.updated ? `No connection, showing ${hhmm(state.updated)}` : `No connection (${failed[0].message})`;
      return render();
    }
    const now = new Date();
    state.rows = results.flatMap((result, i) => result instanceof Error ? [] : toRows(result, routes[i], now));
    state.updated = now;
    state.error = failed.length ? `${failed.length} of ${routes.length} routes unavailable` : null;
    render();
  } finally {
    state.busy = false;
    state.nextTry = Date.now() + (state.error ? RETRY_SEC : REFRESH_SEC) * 1000;
  }
}

function render() {
  if (state.panel) {
    $('view').innerHTML = '<p class="mode">Config</p>' + panelHtml(state.panel);
    $('footer').innerHTML = state.config || state.demo ? '<button id="close-config" class="btn">Back</button>' : '';
    $('updated').textContent = '';
    return;
  }
  $('view').innerHTML = (state.demo ? '<p class="mode">Demo data</p>' : '') + boardHtml(state.rows, new Date());
  $('footer').innerHTML = '<button id="open-config" class="btn">Config</button>';
  $('updated').textContent = state.error || (state.demo ? '' : state.updated ? `Updated ${hhmm(state.updated)}` : 'Loading…');
  document.body.classList.toggle('stale', !!state.error);
}

function tick() {
  if (state.panel) return;
  render();
  if (!document.hidden && Date.now() >= state.nextTry) refresh();
}

function onClick(e) {
  const hit = sel => e.target.closest(sel);
  const drop = hit('.drop');
  if (drop) { readForm(); state.panel.routes.splice(+drop.dataset.i, 1); render(); }
  else if (hit('#add-route')) { readForm(); state.panel.routes.push(['', '', '']); render(); }
  else if (hit('#refresh')) refresh();
  else if (hit('#open-config')) openPanel();
  else if (hit('#save-config')) saveForm();
  else if (hit('#restore-config')) save(parseConfig($('json').value));
  else if (hit('#close-config')) { state.panel = null; render(); }
}

state.demo = new URLSearchParams(location.search).has('demo');
if (!state.demo) state.config = parseConfig(localStorage.getItem(STORE) || '').config ?? null;
document.addEventListener('click', onClick);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.demo) refresh(); });
setInterval(tick, 1000);
refresh();
