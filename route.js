// Pure route math/parsing for BRouter GeoJSON. No DOM, works in browser and Node.
const R_EARTH = 6371000;
const rad = d => d * Math.PI / 180;

function hav(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(s));
}

function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

const DANGER_HW = ['primary', 'trunk', 'motorway', 'motorway_link', 'trunk_link', 'primary_link'];
const UNPAVED = ['gravel', 'unpaved', 'ground', 'dirt', 'grass', 'sand', 'mud', 'earth'];

function maneuverLabel(delta) {
  const ad = Math.abs(delta), side = delta > 0 ? 'right' : 'left';
  if (ad >= 150) return 'Make a U-turn';
  if (ad >= 105) return 'Sharp ' + side;
  if (ad >= 55) return 'Turn ' + side;
  return 'Slight ' + side;
}

function maneuverArrow(delta) {
  const ad = Math.abs(delta), right = delta > 0;
  if (ad >= 150) return '↩';
  if (ad >= 105) return right ? '↘' : '↙';
  if (ad >= 55) return right ? '➡' : '⬅';
  return right ? '↗' : '↖';
}

function segKey(s) {
  if (s.danger) return 'danger';
  if (s.grade >= 0.09) return 'vsteep';
  if (s.grade >= 0.045) return 'steep';
  if (s.grade <= -0.08) return 'down';
  return 'ok';
}

function parseRoute(gj) {
  const f = gj && gj.features && gj.features[0];
  if (!f || !f.geometry || !f.geometry.coordinates || f.geometry.coordinates.length < 2) {
    throw new Error('No route found');
  }
  const cs = f.geometry.coordinates;
  const pts = cs.map(c => ({ lng: c[0], lat: c[1], elev: c[2] ?? 0 }));
  const n = pts.length;
  const segDist = new Array(n - 1), cum = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) {
    segDist[i] = hav(pts[i], pts[i + 1]);
    cum[i + 1] = cum[i] + segDist[i];
  }

  // Attach OSM way tags to geometry segments via the per-segment messages array.
  const props = f.properties || {}, msgs = props.messages || [];
  const segHw = new Array(n - 1).fill(''), segSurf = new Array(n - 1).fill('');
  let prev = 0;
  for (let k = 1; k < msgs.length; k++) {
    const r = msgs[k], lo = +r[0] / 1e6, la = +r[1] / 1e6;
    let best = prev, bd = Infinity;
    for (let i = prev; i < n; i++) {
      const d = (pts[i].lng - lo) ** 2 + (pts[i].lat - la) ** 2;
      if (d < bd) { bd = d; best = i; if (d === 0) break; }
    }
    const tags = r[9] || '';
    const hw = (tags.match(/highway=(\S+)/) || [])[1] || '';
    const surf = (tags.match(/surface=(\S+)/) || [])[1] || '';
    for (let s = prev; s < best; s++) { segHw[s] = hw; segSurf[s] = surf; }
    prev = best;
  }

  const segs = [];
  let dangerM = 0, unpavedM = 0, maxUp = 0, steepM = 0;
  for (let s = 0; s < n - 1; s++) {
    const d = segDist[s];
    const grade = d > 0.5 ? (pts[s + 1].elev - pts[s].elev) / d : 0;
    const seg = {
      grade,
      danger: DANGER_HW.includes(segHw[s]),
      unpaved: UNPAVED.includes(segSurf[s]),
    };
    segs.push(seg);
    if (seg.danger) dangerM += d;
    if (seg.unpaved) unpavedM += d;
    if (grade > 0.05) { steepM += d; maxUp = Math.max(maxUp, grade); }
  }

  // Turn cues: compare smoothed incoming/outgoing bearings (~8 m each side).
  const ptAt = (i, dir) => {
    let j = i, guard = 0;
    while (j + dir >= 0 && j + dir < n && Math.abs(cum[j] - cum[i]) < 8 && guard++ < 100) j += dir;
    return pts[j];
  };
  const raw = [];
  for (let i = 1; i < n - 1; i++) {
    if (cum[i] - cum[i - 1] < 0.3 && cum[i + 1] - cum[i] < 0.3) continue;
    const b1 = bearing(ptAt(i, -1), pts[i]);
    const b2 = bearing(pts[i], ptAt(i, 1));
    const delta = ((b2 - b1 + 540) % 360) - 180;
    if (Math.abs(delta) < 28) continue;
    raw.push({ idx: i, dist: cum[i], delta, label: maneuverLabel(delta), arrow: maneuverArrow(delta), saidNear: false, saidNow: false });
  }
  const maneuvers = [];
  for (const m of raw) {
    const last = maneuvers[maneuvers.length - 1];
    if (last && m.dist - last.dist < 20) {
      if (Math.abs(m.delta) > Math.abs(last.delta)) maneuvers[maneuvers.length - 1] = m;
    } else maneuvers.push(m);
  }

  return {
    pts, segs, segDist, cum,
    total: cum[n - 1],
    time: +props['total-time'] || 0,
    ascent: +props['filtered ascend'] || 0,
    maneuvers,
    warnings: { dangerM, unpavedM, maxUp, steepM },
  };
}

// A primary/trunk way can still be a frontage (side) road running next to the highway
// (OSM frontage_road=yes). Clear danger from route segments that lie on those ways.
// ways: array of polylines [[lat,lng], ...]; threshold ~8 m so the parallel main
// carriageway (10-30 m away) is not cleared by accident.
function filterFrontage(r, ways) {
  if (!r || !r.warnings || !r.warnings.dangerM || !ways || !ways.length) return 0;
  const K = 111320, cos = Math.cos(rad(r.pts[0].lat));
  const toXY = (lat, lng) => [lng * K * cos, lat * K];
  const F = [];
  for (const w of ways) for (let i = 0; i < w.length - 1; i++) F.push([toXY(w[i][0], w[i][1]), toXY(w[i + 1][0], w[i + 1][1])]);
  let cleared = 0;
  for (let s = 0; s < r.pts.length - 1; s++) {
    const seg = r.segs[s];
    if (!seg.danger) continue;
    const a = r.pts[s], b = r.pts[s + 1];
    const m = toXY((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
    let hit = false;
    for (const [fa, fb] of F) {
      const dx = fb[0] - fa[0], dy = fb[1] - fa[1], l2 = dx * dx + dy * dy;
      let t = l2 ? ((m[0] - fa[0]) * dx + (m[1] - fa[1]) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(m[0] - (fa[0] + t * dx), m[1] - (fa[1] + t * dy)) < 8) { hit = true; break; }
    }
    if (hit) { seg.danger = false; cleared += r.segDist[s]; }
  }
  r.warnings.dangerM = Math.max(0, r.warnings.dangerM - cleared);
  return cleared;
}

// Nearest point on route: returns {dist: off-route meters, along: meters from start, lat, lng}
function snap(p, r) {
  const cos = Math.cos(rad(p.lat));
  const K = 111320, KX = K * cos;
  let ax = (r.pts[0].lng - p.lng) * KX, ay = (r.pts[0].lat - p.lat) * K;
  let best = { dist: Infinity, along: 0, lat: p.lat, lng: p.lng };
  for (let i = 0; i < r.pts.length - 1; i++) {
    const b = r.pts[i + 1];
    const bx = (b.lng - p.lng) * KX, by = (b.lat - p.lat) * K;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? (-ax * dx - ay * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy;
    const dist = Math.hypot(px, py);
    if (dist < best.dist) {
      best = {
        dist,
        along: r.cum[i] + t * (r.cum[i + 1] - r.cum[i]),
        lat: p.lat + py / K,
        lng: p.lng + px / KX,
      };
    }
    ax = bx; ay = by;
  }
  return best;
}

function fmtDist(m) {
  if (m < 1000) return Math.max(0, Math.round(m / 10) * 10) + ' m';
  return (m / 1000).toFixed(1) + ' km';
}

function fmtCueDist(d) {
  if (d < 100) return Math.max(10, Math.round(d / 10) * 10) + ' m';
  if (d < 1000) return Math.round(d / 50) * 50 + ' m';
  return (d / 1000).toFixed(1) + ' km';
}

function fmtTime(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return min + ' min';
  return Math.floor(min / 60) + ' h ' + (min % 60) + ' min';
}

// Cache per-direction/per-mode routes, deduping concurrent requests.
// Failed fetches are dropped so a later attempt can retry.
function createRouteCache(fetchFn, max = 32) {
  const done = new Map(), pending = new Map();
  const key = (from, to, modeId) =>
    `${from.lat.toFixed(6)},${from.lng.toFixed(6)}|${to.lat.toFixed(6)},${to.lng.toFixed(6)}|${modeId}`;
  function get(from, to, modeId) {
    const k = key(from, to, modeId);
    if (done.has(k)) return Promise.resolve(done.get(k));
    if (pending.has(k)) return pending.get(k);
    const p = Promise.resolve().then(() => fetchFn(from, to, modeId)).then(r => {
      pending.delete(k);
      done.set(k, r);
      if (done.size > max) done.delete(done.keys().next().value);
      return r;
    }, e => {
      pending.delete(k);
      throw e;
    });
    pending.set(k, p);
    return p;
  }
  return { get, key, has: (from, to, modeId) => done.has(key(from, to, modeId)) };
}

if (typeof module !== 'undefined') {
  module.exports = { hav, bearing, parseRoute, filterFrontage, snap, segKey, fmtDist, fmtCueDist, fmtTime, maneuverLabel, maneuverArrow, createRouteCache };
}
