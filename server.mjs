import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = +(process.env.PORT || 8088);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.css': 'text/css; charset=utf-8',
};

// OSM frontage/side roads (frontage_road=yes, or named "Παράπλευρη"/"Παράδρομος") for a
// route bbox, proxied through Overpass so the browser avoids CORS and mirror roulette.
// ponytail: in-memory cache, 1h TTL; fine for a single-user PWA.
const frCache = new Map();
const OVERPASS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

async function frontage(bbox) {
  const key = bbox;
  const hit = frCache.get(key);
  if (hit && Date.now() - hit.t < 3600e3) return hit.ways;
  const [w, s, e, n] = bbox.split(',').map(Number);
  if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n || (e - w) > 1 || (n - s) > 1) return null;
  const q = `[out:json][timeout:10];(way["frontage_road"="yes"](${s},${w},${n},${e});way["name"~"Παράπλευρη|Παράδρομος|Παράπλευρος"](${s},${w},${n},${e}););out geom;`;
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'bike-nav/1.0' },
        body: 'data=' + encodeURIComponent(q),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const j = await res.json();
      if (!Array.isArray(j.elements)) continue;
      const ways = j.elements
        .filter(el => el.type === 'way' && Array.isArray(el.geometry))
        .map(el => el.geometry.map(p => [p.lat, p.lon]));
      if (frCache.size > 200) frCache.clear();
      frCache.set(key, { t: Date.now(), ways });
      return ways;
    } catch (e) {}
  }
  return null;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/frontage') {
    const ways = await frontage(u.searchParams.get('bbox') || '');
    if (!ways) { res.writeHead(502, { 'Content-Type': 'application/json' }).end('{"ways":null}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ ways }));
    return;
  }
  let rel = decodeURIComponent(u.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(root, path.normalize(rel));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`bike-nav on http://127.0.0.1:${port}`));
