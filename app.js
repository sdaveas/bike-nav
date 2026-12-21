const BROUTER = 'https://brouter.de/brouter';
const MODES = [
  { id: 'balanced', label: 'Balanced', profile: 'trekking', params: '' },
  { id: 'less_highway', label: 'Less highway', profile: 'safety', params: '' },
  { id: 'less_ascent', label: 'Less ascent', profile: 'trekking', params: '&profile:uphillcost=200' },
  { id: 'shortest', label: 'Shortest', profile: 'shortest', params: '' },
];
const COLORS = { ok: '#1a73e8', steep: '#f57c00', vsteep: '#d93025', danger: '#9c27b0', down: '#00897b' };
const LEGEND = `<div id="legend">
  <span><svg><line x1="2" y1="5" x2="20" y2="5" stroke="${COLORS.ok}" stroke-width="4" stroke-linecap="round"/></svg>normal</span>
  <span><svg><line x1="2" y1="5" x2="20" y2="5" stroke="${COLORS.steep}" stroke-width="4" stroke-linecap="round"/></svg>uphill 5–9%</span>
  <span><svg><line x1="2" y1="5" x2="20" y2="5" stroke="${COLORS.vsteep}" stroke-width="4" stroke-linecap="round"/></svg>steep ≥9%</span>
  <span><svg><line x1="2" y1="5" x2="20" y2="5" stroke="${COLORS.down}" stroke-width="4" stroke-linecap="round"/></svg>downhill ≥8%</span>
  <span><svg><line x1="2" y1="5" x2="20" y2="5" stroke="${COLORS.danger}" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 9"/></svg>main road</span>
</div>`;

const $ = s => document.querySelector(s);

// ---------- theme ----------
const THEME_KEY = 'bike-nav-theme';
const darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function storedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'dark' || t === 'light' ? t : null;
  } catch (e) { return null; }
}
function effectiveDark() {
  const t = storedTheme();
  return t ? t === 'dark' : !!(darkMedia && darkMedia.matches);
}
function applyTheme() {
  const dark = effectiveDark();
  const t = storedTheme();
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const btn = $('#themeBtn');
  if (btn) {
    btn.textContent = dark ? '☀️' : '🌙';
    btn.setAttribute('aria-pressed', String(dark));
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#202124' : '#1a73e8';
}
$('#themeBtn').onclick = () => {
  try { localStorage.setItem(THEME_KEY, effectiveDark() ? 'light' : 'dark'); } catch (e) {}
  applyTheme();
};
if (darkMedia) {
  const onChange = () => { if (!storedTheme()) applyTheme(); };
  if (darkMedia.addEventListener) darkMedia.addEventListener('change', onChange);
  else if (darkMedia.addListener) darkMedia.addListener(onChange);
}
applyTheme();

const map = L.map('map', { zoomControl: false }).setView([37.9755, 23.7275], 13);
L.control.zoom({ position: 'bottomright' }).addTo(map);
L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', {
  maxZoom: 19, subdomains: 'abc',
  attribution: '© OpenStreetMap · CyclOSM · Routing BRouter',
}).addTo(map);

const routeLayer = L.layerGroup().addTo(map);
let startPt = null, destPt = null, destName = '', profile = 'balanced';
let lastField = 'to', savedTarget = 'to';
let route = null, nav = null, planSeq = 0, prefetchSeq = 0;
let hadRoute = false, uiHidden = false, lastCtxAt = 0;
let startMarker = null, destMarker = null, meMarker = null;

// ---------- small UI helpers ----------
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.textContent = '', 3500);
}

const chipsEl = $('#chips');
for (const m of MODES) {
  const b = document.createElement('button');
  b.className = 'chip' + (m.id === profile ? ' on' : '');
  b.textContent = m.label;
  b.dataset.id = m.id;
  b.onclick = () => {
    profile = m.id;
    [...chipsEl.children].forEach(c => c.classList.toggle('on', c.dataset.id === m.id));
    if (startPt && destPt) planRoute();
  };
  chipsEl.appendChild(b);
}
$('#legendSlot').innerHTML = LEGEND;
$('#startBtn').onclick = startNav;
$('#expandBtn').onclick = () => { setPlanMore($('#planMore').hidden); if (route) fitRoute(route); };

function setPlanMore(open) {
  $('#planMore').hidden = !open;
  const b = $('#expandBtn');
  b.textContent = open ? '⌄' : '⌃';
  b.setAttribute('aria-expanded', String(open));
}
function setPlanMsg(txt, err) {
  const el = $('#planMsg');
  el.textContent = txt || '';
  el.hidden = !txt;
  el.classList.toggle('err', !!err);
}
function setLoading(on) {
  const b = $('#startBtn');
  b.classList.toggle('loading', on);
  b.disabled = on || !route;
  b.setAttribute('aria-busy', String(on));
}
function setNoRoute(msg, err) {
  hadRoute = false;
  $('#planStats').textContent = 'Plan a route';
  setLoading(false);
  $('#warn').innerHTML = '';
  $('#elev').innerHTML = '';
  $('#elevDetails').hidden = true;
  setPlanMsg(msg, err);
}

// Tap map toggles all overlays, but only while a route is on. Leaflet 'click'
// does not fire for marker clicks/drag or zoom-control clicks, and a
// contextmenu (long-press) suppresses the click it synthesizes right after.
function setUiHidden(v) {
  uiHidden = v;
  document.body.classList.toggle('ui-hidden', v);
  if (v) { $('#savedPanel').hidden = true; $('#results').innerHTML = ''; }
}
map.on('click', () => {
  if (Date.now() - lastCtxAt < 800) return;
  if (!route && !nav) return;
  setUiHidden(!uiHidden);
});

function pin(letter, cls, p) {
  return L.marker([p.lat, p.lng], {
    icon: L.divIcon({ className: '', html: `<div class="pin ${cls}">${letter}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
    interactive: letter === 'A',
    draggable: letter === 'A',
    zIndexOffset: letter === 'A' ? 500 : 0,
  });
}

function setStart(p, name) {
  startPt = p;
  if (name !== undefined) $('#from').value = name;
  if (startMarker) startMarker.remove();
  startMarker = pin('A', 'a', p).addTo(map);
  startMarker.on('dragend', () => {
    const ll = startMarker.getLatLng();
    startPt = { lat: ll.lat, lng: ll.lng };
    $('#from').value = 'Pinned on map';
    if (destPt && !nav) planRoute();
  });
}

function setDest(p, name) {
  destPt = p;
  if (name !== undefined) {
    destName = name || 'Destination';
    $('#to').value = name;
  }
  if (destMarker) destMarker.remove();
  destMarker = pin('B', 'b', p).addTo(map);
}

function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('No geolocation'));
    navigator.geolocation.getCurrentPosition(
      c => res({ lat: c.coords.latitude, lng: c.coords.longitude }),
      e => rej(new Error(e.message || 'Location denied')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
  });
}

// ---------- planning ----------
let frontageWays = null;
async function getFrontage() {
  if (frontageWays) return frontageWays;
  const c = new AbortController(), t = setTimeout(() => c.abort(), 6000);
  try {
    const res = await fetch('frontage.json', { signal: c.signal });
    if (res.ok) frontageWays = await res.json();
  } catch (e) {} finally { clearTimeout(t); }
  return frontageWays || [];
}

async function fetchRoute(from, to, modeId) {
  const m = MODES.find(x => x.id === modeId) || MODES.find(x => x.id === 'balanced');
  const url = `${BROUTER}?lonlats=${from.lng.toFixed(6)},${from.lat.toFixed(6)}|${to.lng.toFixed(6)},${to.lat.toFixed(6)}&profile=${m.profile}&alternativeidx=0&format=geojson${m.params}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Router error ' + res.status);
  const gj = await res.json();
  const r = parseRoute(gj);
  // ponytail: BRouter's "shortest" profile reports walking-ish time; use a flat 15 km/h bike estimate
  if (m.id === 'shortest') r.time = Math.round(r.total / (15 / 3.6));
  if (r.warnings.dangerM > 0) {
    // BRouter's way tags omit OSM frontage_road; frontage.json is a prebuilt Overpass
    // snapshot of Athens frontage/side roads (frontage_road=yes or Παράπλευρη/Παράδρομος).
    try { filterFrontage(r, await getFrontage()); } catch (e) {}
  }
  return r;
}

const routeCache = createRouteCache(fetchRoute, 32);

async function planRoute() {
  if (!startPt || !destPt) return;
  ++prefetchSeq; // cancel prefetch for the previous endpoints/request
  if (hav(startPt, destPt) < 15) {
    route = null;
    routeLayer.clearLayers();
    setNoRoute('Start and destination are the same place.');
    return;
  }
  const seq = ++planSeq;
  setPlanMsg('');
  setLoading(true);
  // no layout shift: spinner replaces GO, text sits in the stats slot (left of GO)
  if (!hadRoute) $('#planStats').textContent = 'Finding a bike route…';
  try {
    const r = await routeCache.get(startPt, destPt, profile);
    if (seq !== planSeq) return;
    route = r;
    renderRoute(r);
    showSummary(r);
    fitRoute(r);
    prefetchRoutes(startPt, destPt);
  } catch (e) {
    if (seq !== planSeq) return;
    route = null;
    setNoRoute('Routing failed: ' + e.message, true);
  }
}

// Once A and B are set, fetch the other route types in the background (one at a
// time so the selected route stays prioritized and BRouter isn't hammered).
async function prefetchRoutes(from, to) {
  const seq = ++prefetchSeq;
  for (const m of MODES) {
    if (seq !== prefetchSeq) return;
    if (routeCache.has(from, to, m.id)) continue;
    try { await routeCache.get(from, to, m.id); } catch (e) {}
  }
}

function fitRoute(r) {
  const bounds = L.latLngBounds(r.pts.map(p => [p.lat, p.lng]));
  // collapsed bar ≈ 68 px; expanded sheet (details closed) ≈ 200 px
  const bottom = $('#planMore').hidden ? 88 : 210;
  map.fitBounds(bounds, { paddingTopLeft: [30, 150], paddingBottomRight: [30, bottom] });
}

function renderRoute(r) {
  routeLayer.clearLayers();
  const n = r.pts.length;
  let s = 0;
  while (s < n - 1) {
    const key = segKey(r.segs[s]);
    let e = s;
    while (e < n - 1 && segKey(r.segs[e]) === key) e++;
    const latlngs = r.pts.slice(s, e + 1).map(p => [p.lat, p.lng]);
    L.polyline(latlngs, {
      color: COLORS[key],
      weight: key === 'ok' ? 6 : 7,
      opacity: 1,
      dashArray: key === 'danger' ? '1 9' : null,
      lineCap: 'round',
      interactive: false,
    }).addTo(routeLayer);
    s = e;
  }
}

function showSummary(r) {
  const w = r.warnings;
  let warn = '';
  if (w.dangerM > 15) warn += `<span class="bad">⚠ ${fmtDist(w.dangerM)} on main roads</span>`;
  if (w.maxUp > 0.08) warn += `<span class="bad">⛰ up to ${Math.round(w.maxUp * 100)}% climb</span>`;
  else if (w.steepM > 20) warn += `<span>⛰ ${Math.round(w.steepM)} m steep</span>`;
  if (w.unpavedM > 15) warn += `<span>🪨 ${Math.round(w.unpavedM)} m unpaved</span>`;
  if (!warn) warn = '<span class="ok">✅ no main roads or big climbs</span>';
  $('#warn').innerHTML = warn;

  // single line, compact units so it fits 360px: 3.9km · 22min · ↑101m · ⚠28m
  let danger = '';
  if (w.dangerM > 15) {
    const d = w.dangerM >= 1000 ? (w.dangerM / 1000).toFixed(1) + 'km' : Math.round(w.dangerM) + 'm';
    danger = ` · <span class="danger">⚠${d}</span>`;
  }
  const mins = Math.max(1, Math.round(r.time / 60));
  const timeStr = mins < 60 ? mins + 'min' : Math.floor(mins / 60) + 'h' + String(mins % 60).padStart(2, '0') + 'min';
  $('#planStats').innerHTML = `${fmtDist(r.total).replace(' ', '')} · ${timeStr} · ↑${Math.round(r.ascent)}m${danger}`;
  setPlanMsg('');
  setLoading(false);
  $('#elevDetails').hidden = false;
  if (!hadRoute) setPlanMore(false); // first route: collapse to the one-line bar
  hadRoute = true;
  drawElevation(r);
}

function drawElevation(r) {
  const svg = $('#elev');
  const W = 340, H = 56, pad = 4;
  const elevs = r.pts.map(p => p.elev);
  const min = Math.min(...elevs), max = Math.max(...elevs);
  const range = Math.max(5, max - min);
  const pts = r.pts.map((p, i) => [
    pad + (r.cum[i] / r.total) * (W - 2 * pad),
    H - pad - ((p.elev - min) / range) * (H - 2 * pad),
  ]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const area = line + ` L${pts[pts.length - 1][0].toFixed(1)} ${H} L${pts[0][0].toFixed(1)} ${H} Z`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path d="${area}" fill="#1a73e8" opacity=".15"/><path d="${line}" fill="none" stroke="#1a73e8" stroke-width="2" stroke-linejoin="round"/>`;
}

// ---------- search / map picking ----------
async function doSearch(field) {
  const q = $(field === 'from' ? '#from' : '#to').value.trim();
  if (!q) return;
  const base = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=' + encodeURIComponent(q);
  try {
    let list = await (await fetch(base + '&viewbox=23.45,38.10,24.05,37.80&bounded=1')).json();
    if (!list.length) list = await (await fetch(base)).json();
    renderResults(list, field);
  } catch (e) { toast('Search failed'); }
}

function renderResults(list, field) {
  const el = $('#results');
  $('#savedPanel').hidden = true;
  $('#hintPanel').hidden = true;
  el.innerHTML = '';
  if (!list.length) { el.innerHTML = '<button disabled>No results</button>'; return; }
  for (const r of list) {
    const b = document.createElement('button');
    const parts = r.display_name.split(', ');
    b.innerHTML = `<b>${parts[0]}</b><small>${parts.slice(1, 4).join(', ')}</small>`;
    b.onclick = () => {
      el.innerHTML = '';
      const p = { lat: +r.lat, lng: +r.lon };
      if (field === 'from') {
        setStart(p, parts[0]);
        if (destPt) planRoute();
      } else {
        setDest(p, parts[0]);
        ensureStartThenPlan();
      }
    };
    el.appendChild(b);
  }
}

async function ensureStartThenPlan() {
  if (!startPt) {
    try { setStart(await locate(), 'My location'); }
    catch (e) { toast('Set a From place first (' + e.message + ')'); return; }
  }
  await planRoute();
}

for (const field of ['from', 'to']) {
  const input = $(field === 'from' ? '#from' : '#to');
  input.addEventListener('focus', () => { lastField = field; });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); doSearch(field); }
  });
  input.addEventListener('input', () => { $('#results').innerHTML = ''; });
}

document.querySelectorAll('.myLoc').forEach(btn => {
  btn.onclick = async () => {
    const field = btn.dataset.t;
    lastField = field;
    try {
      const p = await locate();
      if (field === 'from') {
        setStart(p, 'My location');
        map.setView([p.lat, p.lng], 15);
        if (destPt) planRoute();
      } else {
        setDest(p, 'My location');
        ensureStartThenPlan();
      }
    } catch (e) { toast('Location failed: ' + e.message); }
  };
});

// ---------- saved places (localStorage) ----------
const PLACES_KEY = 'bike-nav-places';
function loadPlaces() {
  try { return JSON.parse(localStorage.getItem(PLACES_KEY) || '[]'); } catch (e) { return []; }
}
function storePlaces(list) {
  try { localStorage.setItem(PLACES_KEY, JSON.stringify(list)); } catch (e) { toast('Could not save (storage blocked)'); }
}

function renderSaved() {
  const panel = $('#savedPanel');
  panel.innerHTML = '';
  const top = document.createElement('div');
  top.className = 'savedTarget';
  top.append('Use as:');
  for (const [f, label] of [['from', 'From'], ['to', 'To']]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = savedTarget === f ? 'on' : '';
    b.onclick = () => { savedTarget = f; lastField = f; renderSaved(); };
    top.append(b);
  }
  panel.append(top);
  const places = loadPlaces();
  if (!places.length) {
    const d = document.createElement('div');
    d.className = 'savedEmpty';
    d.textContent = 'No saved places yet. Set From or To, then tap ☆ on that row to save it.';
    panel.append(d);
    return;
  }
  for (const pl of places) {
    const row = document.createElement('div');
    row.className = 'savedRow';
    const nb = document.createElement('button');
    nb.className = 'name';
    nb.textContent = pl.name;
    nb.onclick = () => useSaved(pl);
    const db = document.createElement('button');
    db.className = 'del';
    db.textContent = '✕';
    db.setAttribute('aria-label', 'Delete ' + pl.name);
    db.onclick = () => { storePlaces(loadPlaces().filter(x => x.name !== pl.name)); renderSaved(); };
    row.append(nb, db);
    panel.append(row);
  }
}

function useSaved(pl) {
  const p = { lat: pl.lat, lng: pl.lng };
  $('#savedPanel').hidden = true;
  $('#results').innerHTML = '';
  if (savedTarget === 'from') {
    setStart(p, pl.name);
    if (destPt) planRoute();
  } else {
    setDest(p, pl.name);
    ensureStartThenPlan();
  }
}

document.querySelectorAll('.savePlace').forEach(btn => {
  btn.onclick = () => {
    const t = btn.dataset.t;
    const p = t === 'from' ? startPt : destPt;
    if (!p) { toast('Set a place first'); return; }
    const cur = t === 'from' ? $('#from').value : $('#to').value;
    const suggested = cur === 'My location' || cur === 'Pinned on map' ? '' : cur;
    const name = prompt('Save this place as', suggested);
    if (name === null || !name.trim()) return;
    const nm = name.trim();
    const list = loadPlaces().filter(x => x.name !== nm);
    list.push({ name: nm, lat: p.lat, lng: p.lng });
    storePlaces(list);
    if (t === 'from') setStart(p, nm); else setDest(p, nm);
    toast('Saved ' + nm);
    if (!$('#savedPanel').hidden) renderSaved();
  };
});

$('#savedBtn').onclick = () => {
  const panel = $('#savedPanel');
  panel.hidden = !panel.hidden;
  $('#results').innerHTML = '';
  $('#hintPanel').hidden = true;
  if (!panel.hidden) { savedTarget = lastField; renderSaved(); }
};

$('#hintBtn').onclick = () => {
  const panel = $('#hintPanel');
  panel.hidden = !panel.hidden;
  $('#savedPanel').hidden = true;
  $('#results').innerHTML = '';
  $('#hintBtn').setAttribute('aria-expanded', String(!panel.hidden));
};

$('#swapBtn').onclick = () => {
  if (nav) return;
  const p = startPt, n = $('#from').value;
  startPt = destPt; destPt = p;
  $('#from').value = $('#to').value; $('#to').value = n;
  const dn = destName; destName = n || 'Destination';
  if (startMarker) { startMarker.remove(); startMarker = null; }
  if (destMarker) { destMarker.remove(); destMarker = null; }
  if (startPt) { setStart(startPt); }
  if (destPt) { setDest(destPt); }
  $('#results').innerHTML = '';
  if (startPt && destPt) planRoute();
  else { route = null; routeLayer.clearLayers(); setNoRoute(''); setPlanMore(true); planSeq++; }
};

map.on('contextmenu', async e => { // long-press on touch, right-click on desktop
  lastCtxAt = Date.now(); // suppress the click this long-press synthesizes
  if (uiHidden) { setUiHidden(false); return; } // long-press while hidden just brings panels back
  if (nav) return;
  setDest(e.latlng, 'Dropped pin');
  $('#results').innerHTML = '';
  ensureStartThenPlan();
});

// ---------- navigation ----------
function setMe(here, heading) {
  if (!meMarker) {
    meMarker = L.marker([here.lat, here.lng], {
      interactive: false,
      icon: L.divIcon({ className: '', html: `<div class="me" style="transform:rotate(${heading}deg)">➤</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }),
      zIndexOffset: 1000,
    }).addTo(map);
  } else {
    meMarker.setLatLng([here.lat, here.lng]);
    meMarker.setIcon(L.divIcon({ className: '', html: `<div class="me" style="transform:rotate(${heading}deg)">➤</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }));
  }
}

function speak(text) {
  if (!window.speechSynthesis) return;
  try {
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch (e) {}
}

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try { nav.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if (nav && document.visibilityState === 'visible') acquireWakeLock();
});

function startNav() {
  if (!route) return;
  route.maneuvers.forEach(m => { m.saidNear = false; m.saidNow = false; });
  nav = { startedAt: Date.now(), off: 0, rerouting: false, arrived: false, heading: 0, lastPos: null, watchId: null, wake: null };
  setUiHidden(false);
  document.body.classList.add('nav-on');
  $('#banner').hidden = false;
  $('#navbar').hidden = false;
  acquireWakeLock();
  nav.watchId = navigator.geolocation.watchPosition(onPos,
    err => toast('GPS: ' + (err.message || 'unavailable')),
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  updateBanner(null);
}

function endNav() {
  if (!nav) return;
  navigator.geolocation.clearWatch(nav.watchId);
  if (nav.wake) { try { nav.wake.release(); } catch (e) {} }
  nav = null;
  setUiHidden(false);
  document.body.classList.remove('nav-on');
  $('#banner').hidden = true;
  $('#navbar').hidden = true;
  if (startMarker) { startMarker.remove(); startMarker = null; }
}
$('#endBtn').onclick = endNav;

function onPos(pos) {
  if (!nav) return;
  const c = pos.coords;
  const here = { lat: c.latitude, lng: c.longitude };
  const moved = nav.lastPos ? hav(nav.lastPos, here) : 0;
  let heading = (c.heading != null && !isNaN(c.heading)) ? c.heading : (moved > 3 ? bearing(nav.lastPos, here) : nav.heading);
  nav.heading = heading;
  nav.lastPos = here;
  setMe(here, heading);
  map.panTo([here.lat, here.lng], { animate: true, duration: 0.4 });
  updateBanner(here);
}

function updateBanner(here) {
  if (!nav || !route) return;
  let along = 0, text = '', arrow = '⬆';
  if (here) {
    const s = snap(here, route);
    along = s.along;
    if (s.dist > 40) {
      nav.off++;
      if (nav.off >= 3 && Date.now() - nav.startedAt > 8000 && !nav.rerouting) {
        nav.off = 0;
        reroute(here); // actual GPS position, not the snapped point on the old route
      }
    } else nav.off = 0;
  }
  const rem = Math.max(0, route.total - along);
  $('#remTxt').textContent = `${fmtDist(rem)} · ${fmtTime(route.time * rem / Math.max(1, route.total))}`;

  if (nav.rerouting) {
    arrow = '↻'; text = 'Rerouting…';
  } else if (rem < 25) {
    arrow = '🏁'; text = 'You have arrived';
    if (!nav.arrived) { nav.arrived = true; speak('You have arrived.'); }
  } else {
    const next = route.maneuvers.find(m => m.dist > along - 2);
    if (next) {
      const d = next.dist - along;
      arrow = next.arrow;
      if (d < 12) {
        text = next.label;
        if (!next.saidNow) { next.saidNow = true; speak(next.label); }
      } else {
        text = `${next.label} in ${fmtCueDist(d)}`;
        if (d < 120 && !next.saidNear) {
          next.saidNear = true;
          speak(`In ${Math.max(10, Math.round(d / 10) * 10)} meters, ${next.label}`);
        }
      }
    } else {
      text = `Continue for ${fmtDist(rem)}`;
    }
  }
  $('#banner').innerHTML = `<span class="arrow">${arrow}</span><span>${text}</span>`;
}

async function reroute(from) {
  nav.rerouting = true;
  updateBanner(null);
  try {
    const r = await fetchRoute(from, destPt, profile);
    if (!nav) return;
    route = r;
    renderRoute(r);
    nav.rerouting = false;
    nav.startedAt = Date.now();
    updateBanner(nav.lastPos);
  } catch (e) {
    nav.rerouting = false;
    toast('Reroute failed, retrying…');
    nav.off = 2; // retry on next off-route fix
  }
}

// ---------- boot ----------
locate().then(p => { if (!startPt) setStart(p, 'My location'); }).catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
