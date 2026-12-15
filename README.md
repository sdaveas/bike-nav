# Bike Athens

A bike-first navigation PWA for Athens. It plans routes with [BRouter](https://brouter.de/), colors them by grade and main-road exposure, and gives turn-by-turn cues with voice guidance while you ride.

**Live:** [https://bike.br3.space](https://bike.br3.space)

| Plan | Navigate |
| --- | --- |
| ![Planning a route](docs/plan.jpg) | ![Turn-by-turn navigation](docs/nav.jpg) |

![Route options on mobile](docs/options.jpg)

![Desktop view](docs/desktop.jpg)

## Features

- **Cycling-optimized routes**: avoid steep climbs, big roads, and their main-road danger segments.
- **Four route profiles**: Balanced (default), Less highway, Less ascent, Shortest.
- **Turn-by-turn navigation**: banner instructions, voice cues, remaining distance/time, wake lock, and automatic rerouting after ~8 s off-route.
- **Phone-first controls**: From/To search, ◎ my location, ⇅ swap, draggable start pin, long-press/right-click destination, saved places (Home, Tennis, …) in `localStorage`.
- **Map declutter**: single tap hides all dialogs while a route is active; tap again to restore.
- **Route coloring**: blue normal, orange uphill 5–9%, red steep ≥9%, teal downhill ≥8%, purple dashed main road.
- **Frontage-road aware**: OSM side roads marked `frontage_road=yes` or named Παράπλευρη / Παράδρομος are excluded from main-road danger counts.
- **Installable PWA**: works offline for the app shell via a network-first service worker; map tiles and routing still need network.

## How it works

- Routing uses the public BRouter API (`https://brouter.de/brouter`) with GeoJSON output and per-segment messages:
  - Balanced → `trekking`
  - Less highway → `safety`
  - Less ascent → `trekking` with `profile:uphillcost=200`
  - Shortest → `shortest` (time shown at a flat 15 km/h)
- `route.js` parses BRouter segments into turn maneuvers, snapping, grade, surface, and main-road warnings. `frontage.json` is a prebuilt Overpass snapshot of Athens frontage roads; if a segment's midpoint is within 8 m of one, it stops counting as danger.
- `app.js` handles planning, saved places, navigation, rerouting, speech synthesis, and UI state.
- Map tiles come from CyclOSM; search uses Nominatim only when you press Enter in a field.
- `server.mjs` is a tiny local static server; GitHub Pages serves the same files in production.

## Run locally

```sh
cd bike-nav
node server.mjs
# open http://127.0.0.1:8088
```

Or use any static file server. No build step.

## Tests

```sh
node test.mjs
```

Covers route parsing, maneuver generation, snapping, formatting, and frontage-road danger clearing.

## Deploy

Pushing to `master` deploys via GitHub Pages. `CNAME` points `bike.br3.space` at `sdaveas.github.io`; HTTPS is enforced in the Pages settings.

`frontage.json` was generated once from the Overpass API (bbox `37.80,23.45,38.10,24.05`) and is bundled with the app. Refresh it if OSM's side-road tagging changes:

```sh
curl -s -A "bike-nav/1.0" -X POST https://overpass.openstreetmap.fr/api/interpreter \
  --data-urlencode 'data=[out:json][timeout:25];(way["frontage_road"="yes"](37.80,23.45,38.10,24.05);way["name"~"Παράπλευρη|Παράδρομος|Παράπλευρος"](37.80,23.45,38.10,24.05););out geom;' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const w=j.elements.filter(e=>e.type==="way"&&e.geometry).map(e=>e.geometry.map(p=>[+p.lat.toFixed(5),+p.lon.toFixed(5)]));require("fs").writeFileSync("frontage.json",JSON.stringify(w))})'
```

## Credits

- Routing: [BRouter](https://brouter.de/)
- Maps: [OpenStreetMap](https://www.openstreetmap.org/copyright) · [CyclOSM](https://www.cyclosm.org/)
- Search: [Nominatim](https://nominatim.org/)
