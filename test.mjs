// Self-check: run `node test.mjs` in bike-nav/. Validates route parsing and snapping.
import { createRequire } from 'node:module';
import assert from 'node:assert';
const require = createRequire(import.meta.url);
const { parseRoute, filterFrontage, snap, bearing, hav, segKey, fmtDist, fmtTime, createRouteCache } = require('./route.js');

// 1. Sample BRouter-shaped response: straight east ~111 m, then 90° right (south) ~111 m,
//    elevation +11 m on the first leg (10% grade on a highway=primary for the test).
const r = parseRoute({
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {
      'track-length': '222', 'total-time': '60', 'filtered ascend': '11',
      messages: [
        ['Longitude', 'Latitude'],
        ['23721250', '37975000', '11', '111', '1000', '0', '0', '0', '0', 'highway=primary surface=asphalt', '', '30', '0'],
        ['23721250', '37974000', '11', '111', '1000', '0', '0', '0', '0', 'highway=residential surface=asphalt', '', '30', '0'],
      ],
    },
    geometry: {
      type: 'LineString',
      coordinates: [
        [23.7200, 37.9750, 0],
        [23.72125, 37.9750, 11],
        [23.72125, 37.9740, 11],
      ],
    },
  }],
});

assert.ok(Math.abs(r.total - 221) < 5, 'total length ~221 m, got ' + r.total);
assert.ok(r.segs[0].danger, 'first segment is a primary road');
assert.ok(!r.segs[1].danger, 'second segment is residential');
assert.ok(r.segs[0].grade > 0.08, 'first segment steep, got ' + r.segs[0].grade);
assert.equal(segKey(r.segs[0]), 'danger');
assert.equal(segKey(r.segs[1]), 'ok');
assert.equal(r.maneuvers.length, 1, 'one turn');
assert.equal(r.maneuvers[0].label, 'Turn right');
assert.equal(r.maneuvers[0].arrow, '➡');
assert.ok(r.warnings.dangerM > 100 && r.warnings.maxUp > 0.08);
assert.equal(r.ascent, 11);

// 2. Snapping: a point 20 m north of the first leg snaps to ~55 m from start.
const s = snap({ lat: 37.97518, lng: 23.7206 }, r);
assert.ok(Math.abs(s.dist - 20) < 3, 'off-route ~20 m, got ' + s.dist);
assert.ok(Math.abs(s.along - 55) < 12, 'along ~55 m, got ' + s.along);
const atCorner = snap({ lat: 37.9742, lng: 23.7225 }, r);
assert.ok(atCorner.dist > 60, 'off-route corner point, got ' + atCorner.dist);

// 2b. Frontage road clearance: primary segment coinciding with a frontage way stops
//     being danger; a parallel frontage 20 m away does not clear it.
const frRoute = () => parseRoute({
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { messages: [
      ['Longitude', 'Latitude'],
      ['23721250', '37975000', '0', '111', '0', '0', '0', '0', '0', 'highway=primary surface=asphalt', '', '30', '0'],
    ] },
    geometry: { type: 'LineString', coordinates: [[23.7200, 37.9750, 0], [23.72125, 37.9750, 0]] },
  }],
});
const f1 = frRoute();
filterFrontage(f1, [[[37.9750, 23.7200], [37.9750, 23.72125]]]);
assert.ok(!f1.segs[0].danger && f1.warnings.dangerM === 0, 'frontage way clears danger');
const f2 = frRoute();
filterFrontage(f2, [[[37.97518, 23.7200], [37.97518, 23.72125]]]);
assert.ok(f2.segs[0].danger && f2.warnings.dangerM > 100, 'parallel road 20 m away does not clear danger');

// 3. Formatting
assert.equal(fmtDist(950), '950 m');
assert.equal(fmtDist(1500), '1.5 km');
assert.equal(fmtTime(3600), '1 h 0 min');
assert.equal(fmtTime(240), '4 min');

// 4. Real BRouter response if present locally (from a live query)
import fs from 'node:fs';
if (fs.existsSync('/tmp/opencode/br.json')) {
  const real = parseRoute(JSON.parse(fs.readFileSync('/tmp/opencode/br.json')));
  assert.ok(real.total > 1000 && real.pts.length > 50);
  assert.ok(real.maneuvers.length > 0, 'real route has turns');
  assert.ok(real.segs.some(s => s.danger), 'real route touches a primary road');
  const near = snap({ lat: real.pts[10].lat, lng: real.pts[10].lng }, real);
  assert.ok(near.dist < 1, 'snap on route ~0 m, got ' + near.dist);
  console.log('real route:', Math.round(real.total), 'm,', real.maneuvers.length, 'turns, danger', Math.round(real.warnings.dangerM), 'm, maxUp', (real.warnings.maxUp * 100).toFixed(1) + '%');
}
// 5. Route cache: reuses results, dedupes in-flight requests, keys by endpoints/mode,
//    evicts old entries, and does not cache failures.
{
  const a = { lat: 37.975, lng: 23.727 }, b = { lat: 37.98, lng: 23.74 };
  const calls = [];
  const cache = createRouteCache((from, to, modeId) => {
    calls.push(modeId);
    return Promise.resolve({ modeId });
  }, 2);
  const [r1, r2] = await Promise.all([
    cache.get(a, b, 'balanced'),
    cache.get(a, b, 'balanced'),
  ]);
  assert.equal(r1, r2, 'concurrent calls share one result');
  assert.deepEqual(calls, ['balanced'], 'in-flight request is not duplicated');
  assert.equal(await cache.get(a, b, 'balanced'), r1, 'cached route is reused');
  assert.equal(calls.length, 1);
  assert.ok(cache.has(a, b, 'balanced'));
  await cache.get(a, b, 'shortest');
  assert.equal(calls.length, 2, 'different mode fetches separately');
  await cache.get(a, { lat: 37.981, lng: 23.74 }, 'shortest');
  assert.equal(calls.length, 3, 'different endpoints fetch separately');
  await cache.get(a, b, 'balanced');
  assert.equal(calls.length, 4, 'oldest entry evicted past max size');

  let fail = true;
  const flaky = createRouteCache(() => fail ? Promise.reject(new Error('boom')) : Promise.resolve({ ok: true }));
  await assert.rejects(() => flaky.get(a, b, 'balanced'), /boom/);
  fail = false;
  assert.deepEqual(await flaky.get(a, b, 'balanced'), { ok: true }, 'failed fetch can retry');
}
console.log('all checks passed');
