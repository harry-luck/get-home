'use strict';

const API = 'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120/GetDepBoardWithDetails';
const STORE = 'getHome.config';
const DEMO_AT = 'getHome.demoAt';
const SOON_MIN = 5;      // the "leave now" window, and when a departure countdown switches to seconds
const REFRESH_SEC = 300; // background refresh; countdowns tick locally between fetches
const RETRY_SEC = 20;    // after a failed fetch
const NUM_ROWS = 10;     // API maximum
const TIME_WINDOW = 120; // API maximum (2h horizon)
const LEAD_SEC = 30;     // doors margin, folded into leave-by
const MIN = 60000;

// ---- pure helpers -------------------------------------------------------

const pad = n => String(n).padStart(2, '0');
const hhmm = t => `${pad(t.getHours())}:${pad(t.getMinutes())}`;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const stripHtml = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** "HH:mm" against a reference instant, resolving which side of midnight it falls on. */
function parseHHMM(text, now) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const t = new Date(now);
  t.setHours(+m[1], +m[2], 0, 0);
  if (t - now < -60 * MIN) t.setDate(t.getDate() + 1);                 // after-midnight service, seen before midnight
  if (t - now > (TIME_WINDOW + 60) * MIN) t.setDate(t.getDate() - 1);  // late-running service from yesterday
  return t;
}

/** One LDBWS board plus its route to display rows. Cancelled services never become rows. */
function toRows(board, route, now) {
  const [origin, dest, walk] = route;
  return (board?.trainServices || []).map(s => {
    if (s.isCancelled || /cancel/i.test(s.etd || '')) return null;
    const booked = parseHHMM(s.std, now);
    const dep = parseHHMM(s.etd, now) || booked;
    if (!dep) return null;
    const stop = (s.subsequentCallingPoints || []).flatMap(l => l.callingPoint || []).find(p => p.crs === dest);
    const gone = new Date(+dep - LEAD_SEC * 1000);   // doors close, the real deadline
    return {
      origin,
      originName: board.locationName || '',
      dest,
      walk,
      dep,
      gone,
      arr: stop ? parseHHMM(stop.et, now) || parseHHMM(stop.st, now) : null,
      leaveBy: new Date(+gone - walk * MIN),
      plat: s.platform || '',
      delayed: /delay/i.test(s.etd || ''),
      lateMin: booked ? Math.round((dep - booked) / MIN) : 0,
      reason: stripHtml(s.delayReason || ''),
    };
  }).filter(Boolean);
}

/** A row stays on the board until its doors close, not until you can no longer catch it. */
const boardable = (rows, now) => rows.filter(r => r.gone > now);

/** The deadline a row counts down to: your leave time, or the train's own once that has gone. */
const dueAt = (row, now) => row.leaveBy > now ? row.leaveBy : row.gone;

/**
 * Every "Departs in" row sits above every "Leave in" one. Those are the trains actually about to
 * go, and grouping by phase keeps the colours in blocks instead of interleaving them. A "leave in
 * 8 min" row would otherwise sort above a train departing in 9, even though its own train is a
 * walk further away than that. Within each group, rows order by the clock they are showing.
 */
const order = (rows, now) => [...rows].sort((a, b) =>
  (a.leaveBy > now) - (b.leaveBy > now) || dueAt(a, now) - dueAt(b, now));

const fmtMins = secs => {
  const mins = Math.ceil(secs / 60);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
};
const fmtMinSec = secs => `${Math.floor(secs / 60)}:${pad(Math.floor(secs % 60))}`;

/**
 * The one number each row shows, and which of the two clocks it belongs to. Before your leave
 * time it counts down to leaving; after it, the same slot becomes the train's own countdown,
 * which is what you want when you are already most of the way to the station.
 */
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

function validate(text) {
  let c;
  try { c = JSON.parse(text); } catch (e) { return { error: `Not valid JSON. ${e.message}` }; }
  if (typeof c?.key !== 'string' || !c.key.trim()) return { error: 'Needs a key.' };
  if (!Array.isArray(c.routes) || !c.routes.length) return { error: 'Add at least one route.' };
  for (const r of c.routes) {
    const shown = Array.isArray(r) ? `${r[0] || '?'} → ${r[1] || '?'}`.toUpperCase() : JSON.stringify(r);
    if (!Array.isArray(r) || r.length !== 3) return { error: `Route ${shown} needs a from, a to and a walk time.` };
    if (!/^[A-Za-z]{3}$/.test(r[0]) || !/^[A-Za-z]{3}$/.test(r[1])) return { error: `Route ${shown}: station codes are 3 letters.` };
    if (typeof r[2] !== 'number' || !(r[2] > 0)) return { error: `Route ${shown}: walk time must be a number of minutes.` };
  }
  return { config: { key: c.key.trim(), routes: c.routes.map(([a, b, w]) => [a.toUpperCase(), b.toUpperCase(), w]) } };
}

// ---- render (strings, so it can be tested without a DOM) ----------------

function rowHtml(row, now) {
  const lead = leadOf(row, now);
  const station = row.originName ? `<span class="name">${esc(row.originName)}</span>` : '';
  return `<div class="row ${lead.cls}">
<span class="lead"><small class="lab">${esc(lead.label)}</small><b class="num">${esc(lead.text)}</b></span>
<span class="head"><span class="from">${esc(row.origin)}</span>${station}</span>
<span class="sub">${row.walk} min walk${row.plat ? ` · <b class="plat">Plat ${esc(row.plat)}</b>` : ''}</span>
<span class="note">${esc(noteOf(row))}</span>
<span class="train">${hhmm(row.dep)} → ${esc(row.dest)}${row.arr ? ` ${hhmm(row.arr)}` : ''}</span>
</div>`;
}

function boardHtml(rows, now) {
  const live = order(boardable(rows, now), now);
  if (!live.length) return `<p class="empty">No trains home in the next ${TIME_WINDOW / 60} hours.</p>`;
  return live.map(r => rowHtml(r, now)).join('');
}

/** A centred caps banner naming the mode you are in, so "Config" and "Demo data" read as places. */
const mode = text => `<p class="mode">${text}</p>`;
const FOOTER = '<button id="open-config" class="btn">Config</button>';
const BACK = '<button id="close-config" class="btn">Back</button>';

// An icon rather than a character, so it can be sized without adding a type level to the form.
const CROSS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

/** The config form. Routes are edited as boxes; the JSON only exists in storage. */
function panelHtml(draft, error) {
  const routes = draft.routes.length ? draft.routes : [['', '', '']];
  // The backup text must be restorable, so a half-typed row never goes into it.
  const backup = { key: draft.key, routes: draft.routes.filter(([from, to, walk]) => from && to && walk !== '') };
  return `<div class="panel">
<label class="field"><span>Consumer key</span>
<input id="key" type="text" spellcheck="false" autocapitalize="off" autocomplete="off" value="${esc(draft.key)}" placeholder="from raildata.org.uk"></label>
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

// ---- demo data (deliberately not real journeys) -------------------------

const DEMO_ROUTES = [['EUS', 'WAT', 10], ['PAD', 'RDG', 15], ['KGX', 'FPK', 20], ['VIC', 'GTW', 12]];

function demoBoards(now) {
  const at = mins => hhmm(new Date(+now + mins * MIN));
  const svc = (dep, plat, dest, name, arr, extra) => ({
    std: at(dep), etd: 'On time', platform: plat,
    subsequentCallingPoints: [{ callingPoint: [{ crs: dest, locationName: name, st: at(arr) }] }],
    ...extra,
  });
  return [
    { locationName: 'London Euston', trainServices: [   // walk 10: one to leave now, one comfortable, one cancelled
      svc(13, '9', 'WAT', 'Waterloo', 35),
      svc(30, '2', 'WAT', 'Waterloo', 52),
      svc(45, '', 'WAT', 'Waterloo', 67, { etd: 'Cancelled', isCancelled: true }),
    ] },
    { locationName: 'London Paddington', trainServices: [   // walk 15: one inside the seconds window, one running late
      svc(4, '5', 'RDG', 'Reading', 22),
      svc(40, '5', 'RDG', 'Reading', 62, { etd: at(44) }),
    ] },
    { locationName: 'London Kings Cross', trainServices: [  // walk 20: one past its leave time, minutes from departing
      svc(14, '1', 'FPK', 'Finsbury Park', 31),
      svc(55, '4', 'FPK', 'Finsbury Park', 72),
    ] },
    { locationName: 'London Victoria', trainServices: null },   // a route running no services
  ];
}

// ---- app ---------------------------------------------------------------

/**
 * The fixture hangs off one instant remembered for the session, so reloading doesn't rewind every
 * countdown: demo trains tick down, depart, and stay departed, the way real ones do. Once the last
 * of them has gone the anchor is spent, and a new one starts. Otherwise the board would sit empty
 * for the rest of the session.
 */
function demoRows(now) {
  const build = at => DEMO_ROUTES.flatMap((route, i) => toRows(demoBoards(at)[i], route, now));
  const saved = Number(sessionStorage.getItem(DEMO_AT));
  const rows = saved ? build(new Date(saved)) : [];
  if (boardable(rows, now).length) return rows;
  sessionStorage.setItem(DEMO_AT, String(+now));
  return build(now);
}

const state = { config: null, rows: [], updated: null, panel: null, panelError: null, error: null, demo: false, busy: false, nextTry: 0 };
const $ = id => document.getElementById(id);
const stored = () => validate(localStorage.getItem(STORE) || '');

function openPanel(error) {
  const { config } = stored();
  state.panel = config ? { key: config.key, routes: config.routes } : { key: '', routes: [['', '', '']] };
  state.panelError = error || (localStorage.getItem(STORE) && !config ? 'The saved config could not be read. Please re-enter it.' : null);
  render();
}

/** Scrape the form back into the draft so a re-render never loses typing, blanks included. */
function readForm() {
  state.panel = {
    key: $('key').value.trim(),
    routes: [...document.querySelectorAll('.route')].map(r => {
      const walk = r.querySelector('.walk').value.trim();
      return [r.querySelector('.from').value.trim(), r.querySelector('.to').value.trim(), walk === '' ? '' : Number(walk)];
    }),
  };
}

function save(text) {
  const { config, error } = validate(text);
  if (error) { state.panelError = error; return render(); }
  localStorage.setItem(STORE, JSON.stringify(config));
  state.config = config;
  state.demo = false;
  state.panel = state.panelError = null;
  refresh();
}

function saveForm() {
  readForm();
  // A row you added but never filled in shouldn't block saving the ones you did.
  const routes = state.panel.routes.filter(([from, to, walk]) => from || to || walk !== '');
  save(JSON.stringify({ key: state.panel.key, routes }));
}

async function fetchBoard([origin, dest], key) {
  const res = await fetch(`${API}/${origin}?filterCrs=${dest}&filterType=to&numRows=${NUM_ROWS}&timeWindow=${TIME_WINDOW}`,
    { headers: { 'x-apikey': key } });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

function apply(rows, error) {
  state.rows = rows;
  state.updated = new Date();
  state.error = error || null;
  render();
}

async function refresh() {
  if (state.busy) return;
  if (state.demo) { apply(demoRows(new Date())); state.nextTry = Date.now() + RETRY_SEC * 1000; return; }
  if (!state.config) { openPanel(); return; }
  state.busy = true;
  try {
    const routes = state.config.routes;
    const results = await Promise.all(routes.map(r => fetchBoard(r, state.config.key).then(b => b, e => e)));
    const failed = results.filter(r => r instanceof Error);
    if (failed.some(e => e.status === 401 || e.status === 403)) return openPanel('That key was rejected. Check it and save again.');
    if (failed.length === results.length) {
      state.error = state.updated ? `No connection, showing ${hhmm(state.updated)}` : `No connection (${failed[0].message})`;
      return render();
    }
    const boards = results.map(r => r instanceof Error ? null : r);
    const now = new Date();
    apply(routes.flatMap((route, i) => toRows(boards[i], route, now)),
      failed.length ? `${failed.length} of ${routes.length} routes unavailable` : null);
  } finally {
    state.busy = false;
    state.nextTry = Date.now() + (state.error ? RETRY_SEC : REFRESH_SEC) * 1000;
  }
}

function render() {
  if (state.panel !== null) {
    $('view').innerHTML = mode('Config') + panelHtml(state.panel, state.panelError);
    $('footer').innerHTML = state.config || state.demo ? BACK : '';
    $('updated').textContent = '';
    return;
  }
  $('view').innerHTML = (state.demo ? mode('Demo data') : '') + boardHtml(state.rows, new Date());
  $('footer').innerHTML = FOOTER;
  $('updated').textContent = state.error || (state.demo ? '' : state.updated ? `Updated ${hhmm(state.updated)}` : 'Loading…');
  document.body.classList.toggle('stale', !!state.error);
}

function tick() {
  if (state.panel !== null) return;
  render();
  if (!document.hidden && Date.now() >= state.nextTry) refresh();
}

function init() {
  state.demo = new URLSearchParams(location.search).has('demo');
  if (!state.demo) state.config = stored().config ?? null;
  document.addEventListener('click', e => {
    const hit = sel => e.target.closest(sel);
    const drop = hit('.drop');
    if (drop) { readForm(); state.panel.routes.splice(+drop.dataset.i, 1); render(); }
    else if (hit('#add-route')) { readForm(); state.panel.routes.push(['', '', '']); render(); }
    else if (hit('#refresh')) refresh();
    else if (hit('#open-config')) openPanel();
    else if (hit('#save-config')) saveForm();
    else if (hit('#restore-config')) save($('json').value);
    else if (hit('#close-config')) { state.panel = state.panelError = null; render(); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.demo) refresh(); });
  setInterval(tick, 1000);
  refresh();
}

globalThis.GH = { parseHHMM, toRows, boardable, dueAt, order, leadOf, noteOf, validate, boardHtml, panelHtml, demoBoards, DEMO_ROUTES, stripHtml, FOOTER, state };
globalThis.document?.addEventListener('DOMContentLoaded', init);
