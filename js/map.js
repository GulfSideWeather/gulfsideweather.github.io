/* map.js
   Draws the Leaflet map and a data layer on top of it (a color field plus direction arrows).

   Load order: index.html loads this file before app.js. It uses `$` and `state` from app.js,
   which is safe because they are only used inside functions that run after app.js has loaded.
   app.js calls initMap(callback) once at startup, and updateMap() when the tab or day changes.

   How the data works:
   - The visible map is covered by a lattice of points (see grid()); spacing depends on zoom.
   - Each lattice point is fetched once and cached. Wind and rain come from the forecast API
     (forecastCache). Waves come from the marine API (waveCache) and are only fetched once the
     Wave Height or Swell tab is opened (one request covers both). Panning only fetches points we
     haven't seen, and switching days
     or between wind and rain reads the cache with no network at all.
   - Both caches are also saved in the browser for 3 hours, so reloading the page (or saving a
     file while Live Server is running) does not fetch the grid again. This keeps us under
     Open-Meteo's daily request limit.

   Picking a place: the user clicks the map, or presses "My location" (handled in app.js, which
   calls goTo). Either way a pin is dropped here and app.js is called back to load that
   place's forecast.

   How a layer is drawn (see draw()): the lattice values are blended smoothly onto a small grid
   of screen samples, colored through the layer's color scale, and stretched over the map. Wave
   Height and Swell then have land erased from them, using the coastlines in land.js.
*/

// Two CARTO basemap keys. Each is restricted to its own hosts in the CARTO dashboard
// (local key: localhost and 127.0.0.1, live key: the GitHub Pages site), so using the wrong
// key gives blank tiles with a 403. The keys are visible in this file; the host
// restrictions are what protect them.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const CARTO_KEY = LOCAL ? "cb1_5j75_2_9f42b56bff0e1758ffd3a3f9" : "cb1_5j75_1_947ea6515be1e948c4bfebbf";


// The map can be panned anywhere on Earth (so "My location" works on a trip), but not past one
// copy of the world. That keeps longitudes between -180 and 180 and avoids wrap-around math in
// grid(). Format: [[south, west], [north, east]]. 85 degrees is the limit of the map tiles.
const WORLD = [[-85, -180], [85, 180]];

const DAYS = 7; // forecast days fetched per point; must match forecast_days in coordsQuery

// Two caches, one per API, so wave data can be fetched only when it is needed. Each maps
// "lat,lon" -> { t: time fetched (ms), v: Float32Array }. v holds blocks of DAYS values, and the
// value for block b on day d sits at index b * DAYS + d. NaN means "no data" (e.g. waves over land).
//   forecastCache blocks: 0 wind speed (mph), 1 wind direction (degrees), 2 rain chance (%)
//   waveCache blocks:     0 wave height (m), 1 wave direction (degrees),
//                         2 swell height (m), 3 swell direction (degrees), 4 swell period (s)
// "Wave" is the combined sea state. "Swell" is the longer, smoother waves that travelled in from
// distant storms, which is usually what surfers care about. Directions are where waves come FROM.
const forecastCache = new Map();
const waveCache = new Map();

// One entry per map tab. The keys match data-layer in index.html and state.layer in app.js.
//   cache:    which cache holds this layer's values (forecastCache or waveCache)
//   field:    which block of that cache holds the values to color
//   dir:      which block holds directions for arrows (null means no arrows)
//   max:      the value at the top of the color scale; anything higher is clamped to it
//   label, ticks: the legend's title, and the values labelled under its color bar
//   maskLand: erase this layer over land, for data that only exists at sea (see eraseLand)
//   stops:    the color scale as [value, [red, green, blue, alpha]], lowest value first, ending at max.
//             Colors are blended between stops. Alpha (0-255) lets calm areas fade out, so the
//             map shows through and the strong areas stand out.
// To add another layer: add an entry here, request its variable in fetchForecastBatch or
// fetchWaveBatch, give that cache another block (and update its size in the loadCache call),
// and add a tab button in index.html whose data-layer matches the key.
const RAMPS = {
    wind: { cache: forecastCache, field: 0, dir: 1, max: 40, label: "Wind speed, mph", ticks: [0, 10, 20, 30, 40], stops: [
        [0, [30, 60, 120, 30]], [3, [40, 100, 190, 120]], [6, [30, 150, 210, 160]], [10, [40, 190, 190, 175]],
        [14, [90, 205, 130, 185]], [18, [190, 220, 80, 195]], [23, [245, 200, 60, 205]], [28, [250, 140, 50, 215]],
        [34, [235, 70, 70, 225]], [40, [200, 60, 170, 235]]] },
    wave: { cache: waveCache, field: 0, dir: 1, max: 6, label: "Wave height, m", ticks: [0, 1, 2, 3, 4, 5, 6], maskLand: true, stops: [
        [0, [20, 40, 100, 30]], [0.5, [35, 90, 180, 130]], [1, [40, 150, 210, 165]], [1.5, [50, 195, 195, 180]],
        [2, [110, 210, 130, 190]], [2.5, [200, 225, 90, 200]], [3, [245, 190, 60, 210]], [4, [245, 120, 50, 220]],
        [5, [230, 60, 90, 228]], [6, [190, 60, 170, 235]]] },
    swell: { cache: waveCache, field: 2, dir: 3, max: 4, label: "Swell height, m", ticks: [0, 1, 2, 3, 4], maskLand: true, stops: [
        [0, [30, 30, 100, 30]], [0.5, [60, 80, 190, 130]], [1, [90, 120, 230, 165]], [1.5, [140, 120, 235, 185]],
        [2, [190, 110, 225, 200]], [2.5, [235, 110, 190, 212]], [3, [250, 130, 150, 222]], [4, [255, 190, 130, 235]]] },
    rain: { cache: forecastCache, field: 2, dir: null, max: 100, label: "Rain chance, %", ticks: [0, 25, 50, 75, 100], stops: [
        [0, [30, 50, 90, 0]], [10, [40, 90, 170, 40]], [25, [50, 140, 215, 110]], [50, [80, 190, 235, 170]],
        [75, [150, 170, 245, 200]], [100, [210, 150, 250, 225]]] }
};

// Turns a color scale into a 256-entry lookup table (red, green, blue, alpha per step) covering
// 0 to `max`, so drawing can look colors up by index instead of blending them for every pixel.
function makeLut(stops, max) {
    const lut = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
        const v = i / 255 * max;
        let k = 1;
        while (k < stops.length - 1 && stops[k][0] < v) k++;
        const [v0, c0] = stops[k - 1], [v1, c1] = stops[k];
        const f = Math.min(1, Math.max(0, (v - v0) / (v1 - v0)));
        for (let j = 0; j < 4; j++) lut[i * 4 + j] = c0[j] + (c1[j] - c0[j]) * f;
    }
    return lut;
}
Object.values(RAMPS).forEach(r => { r.lut = makeLut(r.stops, r.max); });

// Cache key. Rounding to 2 decimals means the same lattice point always gives the same key.
const key = (lat, lon) => lat.toFixed(2) + "," + lon.toFixed(2);

// How fine the lattice is. 1 is the standard spacing below. 2 halves the spacing, which gives
// four times as many points per view: a more detailed map, but four times the API requests.
// Raise it only if you have plenty of room under Open-Meteo's daily limit.
const GRID_DETAIL = 1;

// Lattice spacing in degrees for each zoom level. Zooming in halves the visible area, so the
// spacing shrinks to match and a view holds roughly the same number of points. At standard
// detail it never goes finer than 0.5 degrees, which also keeps the number of API calls bounded.
const stepFor = z => (z <= 4 ? 6 : z === 5 ? 3 : z === 6 ? 1.5 : z === 7 ? 0.75 : 0.5) / GRID_DETAIL;

// ---- Saving the caches in the browser ----
// Why: the caches used to live only in memory, so every page load (and every Live Server reload
// while editing) fetched the whole view again. Open-Meteo's free tier has a daily request limit
// per IP address, and requests for many locations count for much more than one call, so the
// allowance ran out. Now each cache is saved in localStorage and reloaded, so reloads cost nothing.
const CACHE_TTL = 3 * 60 * 60 * 1000; // points older than this are fetched again (3 hours)
const MAX_SAVED = 2000;               // most points kept in storage, newest first
const BACKOFF_BASE = 30 * 1000;       // pause after a failed request: 30 s, doubling each time it fails again,
const BACKOFF_MAX = 5 * 60 * 1000;    // up to 5 minutes
const REQUEST_TIMEOUT = 15 * 1000;    // give up on a request that has not answered after this long
const PARALLEL = 2;                   // batches in flight at once, per cache
// If the saved layout ever changes, bump the "v1" so old saved data is ignored.
const STORAGE = { // forecast v2: it is now fetched with cell_selection=nearest, so old v1 data is ignored
    forecast: "gulfside.grid.forecast.v2",
    wave: "gulfside.grid.wave.v2" // v2: the wave cache now also holds swell
};
let retryAfter = 0;                   // time (ms) before which we won't call the APIs again
let failures = 0;                     // failed rounds in a row, which sets how long the pause is
let lastError = "";                   // the API's own reason for the latest failure, e.g. a rate limit
let mapNote = "";                     // the short message drawn at the top of the map, or ""
let retryTimer = null, drawQueued = false;

// True if a cache entry exists and is recent enough to use. Forecasts only update every few
// hours, so 3 hours is fresh enough; near local midnight, "day 0" may be a few hours stale.
const fresh = e => e && Date.now() - e.t < CACHE_TTL;

// Writes a cache to localStorage as { "lat,lon": [time, value, value, ...] }. Only the newest
// MAX_SAVED points are kept so storage stays small. NaN becomes null (JSON can't hold NaN) and
// values are rounded to 2 decimals. If storage is full or blocked we just skip saving.
function saveCache(map, storageKey) {
    try {
        const newest = [...map].sort((a, b) => b[1].t - a[1].t).slice(0, MAX_SAVED);
        const out = {};
        for (const [k, e] of newest) {
            out[k] = [e.t, ...Array.from(e.v, x => Number.isNaN(x) ? null : Math.round(x * 100) / 100)];
        }
        localStorage.setItem(storageKey, JSON.stringify(out));
    } catch { /* storage full or blocked: we simply fetch again next time */ }
}

// Reads a saved cache back, skipping entries that are too old or the wrong shape (`size` is the
// number of values per point). Runs once at startup, below.
function loadCache(map, storageKey, size) {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        for (const [k, a] of Object.entries(saved || {})) {
            if (a.length !== size + 1 || Date.now() - a[0] > CACHE_TTL) continue;
            map.set(k, { t: a[0], v: Float32Array.from(a.slice(1), x => x ?? NaN) });
        }
    } catch { /* nothing saved yet, or storage blocked */ }
}
loadCache(forecastCache, STORAGE.forecast, 3 * DAYS);
loadCache(waveCache, STORAGE.wave, 5 * DAYS);

// map: the Leaflet map. canvas/ctx: the overlay canvas drawn on top of it.
// onPick: callback from app.js, called with (lat, lon) whenever a place is picked.
// pinned: the picked place as { lat, lng }, or null before the first pick. It is drawn on the canvas.
let map, canvas, ctx, onPick, pinned;

// Works out which lattice points cover the current view. The edges are rounded outward to
// multiples of `step`, so neighboring views share points and hit the cache. pad(0.1) adds a
// 10% margin so data reaches the map edges while panning. Rows run north to south, columns
// west to east.
function grid() {
    const step = stepFor(Math.round(map.getZoom()));
    const b = map.getBounds().pad(0.1);
    const s = Math.floor(b.getSouth() / step) * step, n = Math.ceil(b.getNorth() / step) * step;
    const w = Math.floor(b.getWest() / step) * step, e = Math.ceil(b.getEast() / step) * step;
    return { step, n, s, w, e, rows: Math.round((n - s) / step) + 1, cols: Math.round((e - w) / step) + 1 };
}

// The part of the query both APIs share: a batch of lattice points and the number of days.
const coordsQuery = pts =>
    `latitude=${pts.map(p => p[0]).join(",")}&longitude=${pts.map(p => p[1]).join(",")}&timezone=auto&forecast_days=${DAYS}`;

// Fetches a URL and always returns a list of results: [] if the request failed (so one bad batch
// can't break the map), the list itself for many locations, or a one-item list for a single
// location (the API returns a plain object in that case). A request that hasn't answered after
// REQUEST_TIMEOUT is abandoned, so one stuck connection can't freeze all loading. On failure the
// API's own explanation (such as a rate limit message) is kept in lastError for the map note.
async function getJson(url) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), REQUEST_TIMEOUT);
    try {
        const res = await fetch(url, { signal: stop.signal });
        if (!res.ok) {
            lastError = await res.json().then(j => j.reason || "", () => "");
            return [];
        }
        const json = await res.json();
        return Array.isArray(json) ? json : [json];
    } catch {
        lastError = "";
        return [];
    } finally {
        clearTimeout(timer);
    }
}

// Fetches wind, wind direction and rain chance for a batch of lattice points and stores them in
// forecastCache. Returns false if the request failed: nothing is stored in that case, so a later
// pass retries the same points.
// cell_selection=nearest matters here. By default the forecast API looks for the nearest LAND grid
// cell, even for a point out at sea, which put land values over the water and a seam along every
// coast. "nearest" takes the closest cell of any kind, so the field is continuous across the shore.
async function fetchForecastBatch(pts) {
    const results = await getJson(`https://api.open-meteo.com/v1/forecast?${coordsQuery(pts)}&daily=wind_speed_10m_max,wind_direction_10m_dominant,precipitation_probability_max&wind_speed_unit=mph&cell_selection=nearest`);
    if (!results.length) return false;
    const now = Date.now();
    pts.forEach((p, i) => {
        const d = results[i]?.daily;
        if (!d) return; // this point came back without data: leave it, it is tried again later
        const v = new Float32Array(3 * DAYS);
        for (let k = 0; k < DAYS; k++) {
            v[k] = d.wind_speed_10m_max?.[k] ?? NaN;
            v[DAYS + k] = d.wind_direction_10m_dominant?.[k] ?? NaN;
            v[2 * DAYS + k] = d.precipitation_probability_max?.[k] ?? NaN;
        }
        forecastCache.set(key(p[0], p[1]), { t: now, v });
    });
    return true;
}

// Fetches wave and swell data (height, direction, and swell period) for a batch of lattice points
// and stores them in waveCache, all in one request. Returns false if the request failed (nothing
// stored, so it is retried later). A point that comes back without data, such as one over land, is
// stored as all NaN on purpose: "no waves here" is a real answer, and storing it stops us from
// asking again. (The marine API's default already prefers sea cells, so it needs no extra setting.)
async function fetchWaveBatch(pts) {
    const results = await getJson(`https://marine-api.open-meteo.com/v1/marine?${coordsQuery(pts)}&daily=wave_height_max,wave_direction_dominant,swell_wave_height_max,swell_wave_direction_dominant,swell_wave_period_max`);
    if (!results.length) return false;
    const now = Date.now();
    pts.forEach((p, i) => {
        const d = results[i]?.daily;
        const v = new Float32Array(5 * DAYS).fill(NaN);
        if (d) {
            for (let k = 0; k < DAYS; k++) {
                v[k] = d.wave_height_max?.[k] ?? NaN;
                v[DAYS + k] = d.wave_direction_dominant?.[k] ?? NaN;
                v[2 * DAYS + k] = d.swell_wave_height_max?.[k] ?? NaN;
                v[3 * DAYS + k] = d.swell_wave_direction_dominant?.[k] ?? NaN;
                v[4 * DAYS + k] = d.swell_wave_period_max?.[k] ?? NaN;
            }
        }
        waveCache.set(key(p[0], p[1]), { t: now, v });
    });
    return true;
}

// Fetches whatever is missing (or too old) from one cache, in batches of 100 points to keep the
// URLs and responses small, with PARALLEL batches in flight at once. The map is redrawn as each
// batch lands, so colors appear piece by piece. After a failed batch no new batches are started.
// New data is saved to the browser afterwards. Returns false if anything failed.
async function fillCache(map, storageKey, cells, fetchBatch) {
    const missing = cells.filter(([lat, lon]) => !fresh(map.get(key(lat, lon))));
    if (!missing.length) return true;
    mapNote = "Loading map data…";
    scheduleDraw();
    const batches = [];
    for (let i = 0; i < missing.length; i += 100) batches.push(missing.slice(i, i + 100));
    let ok = true, next = 0;
    const worker = async () => {
        while (ok && next < batches.length) {
            if (await fetchBatch(batches[next++])) scheduleDraw(); else ok = false;
        }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    saveCache(map, storageKey);
    return ok;
}

// Every lattice point in the current view, as [lat, lon] pairs.
function cellsInView() {
    const g = grid(), cells = [];
    for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) cells.push([g.n - r * g.step, g.w + c * g.step]);
    }
    return cells;
}

// Turns the API's failure reason into the short text shown on the map. Open-Meteo's rate limit
// messages say whether it was the minutely, hourly or daily limit.
function describeError(reason) {
    const m = /(minutely|hourly|daily)/i.exec(reason || "");
    if (!m) return "Map data unavailable. Retrying…";
    const which = m[1].toLowerCase();
    return which === "daily" ? "Daily data limit reached. Try again tomorrow." : `Request limit reached (${which}). Retrying…`;
}

// Redraws on the next animation frame, at most once per frame. Map events can fire several times
// per frame while dragging, and each used to queue its own full redraw.
function scheduleDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => { drawQueued = false; draw(); });
}

// After a failure we pause, but the pause must END in a retry. Without this the view stayed blank
// until the user happened to move the map again. One timer at a time.
function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; ensureData(); }, Math.max(0, retryAfter - Date.now()) + 250);
}

// Makes sure every lattice point in view is cached: wind and rain always, wave data only while
// the Wave Height or Swell tab is open (both read waveCache). Then redraws.
//   - Nothing missing: just clears any old message and redraws.
//   - Pausing after a failure: leaves the retry timer to try again.
//   - Otherwise fetches, and on failure sets the pause (30 s, then 60 s, 120 s ... up to 5 minutes).
// If a run is already going, this asks for one more run when it finishes (instead of starting a
// second at the same time and fetching the same points twice).
let loading = false, loadAgain = false;
async function ensureData() {
    if (loading) { loadAgain = true; return; }
    const cells = cellsInView();
    const needWaves = RAMPS[state.layer].cache === waveCache;
    const missingAny = cells.some(([lat, lon]) =>
        !fresh(forecastCache.get(key(lat, lon))) || (needWaves && !fresh(waveCache.get(key(lat, lon)))));
    if (!missingAny) { mapNote = ""; draw(); return; }
    if (Date.now() < retryAfter) { scheduleRetry(); draw(); return; }

    loading = true;
    let ok = true;
    try {
        const jobs = [fillCache(forecastCache, STORAGE.forecast, cells, fetchForecastBatch)];
        if (needWaves) jobs.push(fillCache(waveCache, STORAGE.wave, cells, fetchWaveBatch));
        ok = (await Promise.all(jobs)).every(Boolean);
    } catch (e) {
        console.warn("Loading map data failed:", e);
        ok = false;
    } finally {
        loading = false;
    }
    if (ok) {
        failures = 0;
        mapNote = "";
    } else {
        failures++;
        retryAfter = Date.now() + Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** (failures - 1));
        mapNote = describeError(lastError);
        scheduleRetry();
    }
    draw();
    if (loadAgain) { loadAgain = false; ensureData(); }
}

// Draws one arrow centered on (x, y), `len` pixels long. At rotation 0 it points up (north).
// Wind and wave directions say where they come FROM, so we add 180 degrees to point the arrow
// where they are heading.
function drawArrow(x, y, deg, len) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((deg + 180) * Math.PI / 180); // direction values say where it comes FROM
    ctx.beginPath();
    ctx.moveTo(0, len / 2);
    ctx.lineTo(0, -len / 2);
    ctx.moveTo(-3.5, -len / 2 + 5);
    ctx.lineTo(0, -len / 2);
    ctx.lineTo(3.5, -len / 2 + 5);
    ctx.stroke();
    ctx.restore();
}

// ---- Land mask ----
// Wave and swell only exist over water, but the lattice values are stretched across the whole
// view, so their colors would spill onto land. LAND (from land.js) holds coastline rings, and the
// functions below erase everything drawn so far wherever there is land.

// Converts the rings to Web Mercator "world" coordinates, where x and y both run from 0 to 1
// across the whole map. These don't depend on the zoom level, so this runs once, and each frame
// then needs only a multiply and an add per point. Each ring also keeps its bounding box, so rings
// that are off screen can be skipped.
function buildLand() {
    if (typeof LAND === "undefined") return []; // land.js isn't loaded: no masking
    const MAXLAT = 85.0511287798; // the northern and southern limit of the map
    return LAND.map(flat => {
        const pts = new Float32Array(flat.length);
        let minX = 1, minY = 1, maxX = 0, maxY = 0;
        for (let i = 0; i < flat.length; i += 2) {
            const lat = Math.max(-MAXLAT, Math.min(MAXLAT, flat[i + 1])) * Math.PI / 180;
            const x = (flat[i] + 180) / 360;
            const y = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2;
            pts[i] = x;
            pts[i + 1] = y;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
        return { pts, minX, minY, maxX, maxY };
    });
}
let landRings = null; // built the first time a sea-only layer is drawn

// Erases whatever has been drawn on the canvas over land. "destination-out" removes existing
// pixels wherever the new shape is painted. All rings go into one path and are filled with the
// even-odd rule, so lakes and other holes inside a landmass stay uncovered.
function eraseLand(size) {
    landRings ??= buildLand();
    if (!landRings.length) return;
    // Where the world's top-left corner sits on screen, and how many pixels the world is wide.
    const S = map.options.crs.scale(map.getZoom());
    const o = map.latLngToContainerPoint([85.0511287798, -180]);
    // The visible area in world coordinates, to skip rings that can't be on screen.
    const vx0 = -o.x / S, vx1 = (size.x - o.x) / S, vy0 = -o.y / S, vy1 = (size.y - o.y) / S;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    for (const ring of landRings) {
        if (ring.maxX < vx0 || ring.minX > vx1 || ring.maxY < vy0 || ring.minY > vy1) continue;
        const p = ring.pts;
        let lx = 0, ly = 0, started = false;
        for (let i = 0; i < p.length; i += 2) {
            const x = o.x + p[i] * S, y = o.y + p[i + 1] * S;
            if (started && Math.abs(x - lx) + Math.abs(y - ly) < 1) continue; // less than a pixel from the last point: skip it
            if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
            lx = x;
            ly = y;
        }
        ctx.closePath();
    }
    ctx.fill("evenodd");
    ctx.restore();
}

// ---- Drawing ----
// The color field is sampled every SAMPLE screen pixels into a small canvas, then scaled up. That
// keeps the per-frame work small while the blend stays smooth. These three are reused every frame.
const SAMPLE = 4;
let fieldCanvas, fieldCtx, fieldImg;

// Redraws the whole overlay from the cache: the color field, the arrows, the land mask for
// sea-only layers, then the pin. It never touches the network, so it is cheap enough to run on
// every frame while panning.
function draw() {
    if (!map) return;
    const ramp = RAMPS[state.layer], day = state.dayIndex, g = grid(), size = map.getSize();
    // Match the canvas to the map size, scaled up for high-density screens so lines stay sharp.
    // Setting canvas.width reallocates it, which is slow to do every frame, so that only happens
    // when the size actually changed. Otherwise the canvas is just cleared.
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(size.x * dpr), ph = Math.round(size.y * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
        canvas.style.width = size.x + "px";
        canvas.style.height = size.y + "px";
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);

    // 1. This day's lattice values (and arrow directions) as flat arrays: index = row * cols + col.
    // NaN means there is no data at that point.
    const cols = g.cols, rows = g.rows;
    const vals = new Float32Array(rows * cols).fill(NaN);
    const dirs = ramp.dir != null ? new Float32Array(rows * cols).fill(NaN) : null;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const v = ramp.cache.get(key(g.n - r * g.step, g.w + c * g.step))?.v; // this point's cached values, if loaded
            if (!v) continue;
            vals[r * cols + c] = v[ramp.field * DAYS + day];
            if (dirs) dirs[r * cols + c] = v[ramp.dir * DAYS + day];
        }
    }

    // 2. The color field. For each sample on a small screen grid, find where it falls on the
    // lattice and blend the four surrounding values. The blend is bilinear, eased with smoothstep
    // so there are no visible creases along the lattice lines. We blend the VALUES and color the
    // result afterwards, which follows the color scale properly (blending colors would pass
    // through muddy in-between hues). Points with no data get no weight, and samples with too
    // little data around them stay transparent.
    const fw = Math.ceil(size.x / SAMPLE), fh = Math.ceil(size.y / SAMPLE);
    fieldCanvas ??= document.createElement("canvas");
    if (fieldCanvas.width !== fw || fieldCanvas.height !== fh) {
        fieldCanvas.width = fw;
        fieldCanvas.height = fh;
        fieldImg = null; // the old image is the wrong size now
    }
    fieldCtx ??= fieldCanvas.getContext("2d");
    fieldImg ??= fieldCtx.createImageData(fw, fh);

    // Where each sample column and row falls on the lattice, as a fractional column and row.
    // Longitude is a straight line across the screen, so each column is looked up once; latitude
    // is not (Mercator), so each row is looked up once too.
    const colF = new Float32Array(fw), rowF = new Float32Array(fh);
    for (let sx = 0; sx < fw; sx++) colF[sx] = (map.containerPointToLatLng([sx * SAMPLE + SAMPLE / 2, 0]).lng - g.w) / g.step;
    for (let sy = 0; sy < fh; sy++) rowF[sy] = (g.n - map.containerPointToLatLng([0, sy * SAMPLE + SAMPLE / 2]).lat) / g.step;

    const out = fieldImg.data, lut = ramp.lut, max = ramp.max;
    let o = 0;
    for (let sy = 0; sy < fh; sy++) {
        const j = Math.floor(rowF[sy]);
        let ty = rowF[sy] - j;
        ty = ty * ty * (3 - 2 * ty); // smoothstep
        for (let sx = 0; sx < fw; sx++, o += 4) {
            out[o + 3] = 0; // transparent unless we find data below
            const i = Math.floor(colF[sx]);
            if (j < 0 || j >= rows - 1 || i < 0 || i >= cols - 1) continue; // outside the lattice
            let tx = colF[sx] - i;
            tx = tx * tx * (3 - 2 * tx);
            const k = j * cols + i;
            const va = vals[k], vb = vals[k + 1], vc = vals[k + cols], vd = vals[k + cols + 1];
            let w = 0, sum = 0; // total weight, and weighted sum, of the neighbors that have data
            if (va === va) { const m = (1 - tx) * (1 - ty); w += m; sum += m * va; } // v === v is false only for NaN
            if (vb === vb) { const m = tx * (1 - ty); w += m; sum += m * vb; }
            if (vc === vc) { const m = (1 - tx) * ty; w += m; sum += m * vc; }
            if (vd === vd) { const m = tx * ty; w += m; sum += m * vd; }
            if (w < 0.3) continue; // too little data nearby to say anything
            const li = Math.round(Math.min(1, Math.max(0, sum / w / max)) * 255) * 4;
            out[o] = lut[li];
            out[o + 1] = lut[li + 1];
            out[o + 2] = lut[li + 2];
            out[o + 3] = lut[li + 3] * Math.min(1, (w - 0.3) / 0.4); // fade out toward the edge of the data
        }
    }
    fieldCtx.putImageData(fieldImg, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(fieldCanvas, 0, 0, fw * SAMPLE, fh * SAMPLE);

    // 3. Arrows at lattice points that have both a value and a direction. Arrow length grows with
    // the value, from 10 up to 24 pixels. Each arrow is drawn twice: a wider dark outline first,
    // so the white arrow stays readable over the bright parts of the color scale.
    if (dirs) {
        const arrows = [];
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const val = vals[r * cols + c], dir = dirs[r * cols + c];
                if (val !== val || dir !== dir) continue;
                const p = map.latLngToContainerPoint([g.n - r * g.step, g.w + c * g.step]);
                if (p.x < -30 || p.y < -30 || p.x > size.x + 30 || p.y > size.y + 30) continue; // off screen
                arrows.push([p.x, p.y, dir, 10 + 14 * Math.min(1, val / max)]);
            }
        }
        ctx.lineCap = "round";
        for (const [style, width] of [["rgba(0, 0, 0, 0.35)", 3.5], ["rgba(255, 255, 255, 0.92)", 1.5]]) {
            ctx.strokeStyle = style;
            ctx.lineWidth = width;
            for (const [x, y, dir, len] of arrows) drawArrow(x, y, dir, len);
        }
    }

    // 4. Sea-only layers (wave, swell): erase everything drawn so far wherever there is land.
    if (ramp.maskLand) eraseLand(size);

    // The pin marking the picked place. Drawn last so it sits on top of the color field and the
    // arrows. A light fill with a dark outline stays visible against every color in the scales.
    if (pinned) {
        const p = map.latLngToContainerPoint([pinned.lat, pinned.lng]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7, 0, 2 * Math.PI);
        ctx.fillStyle = "#e6ecf1";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#0d1115";
        ctx.stroke();
    }

    // A short message at the top of the map while data is loading, or when it couldn't be loaded
    // (rate limit, outage), so a missing layer is explained instead of just looking broken.
    if (mapNote) {
        ctx.font = "600 12px 'IBM Plex Mono', ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const w = Math.min(size.x - 24, ctx.measureText(mapNote).width + 28), x = (size.x - w) / 2, y = 12;
        ctx.fillStyle = "rgba(13, 17, 21, 0.88)";
        ctx.fillRect(x, y, w, 28);
        ctx.strokeStyle = "#222c35";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 27);
        ctx.fillStyle = "#e6ecf1";
        ctx.fillText(mapNote, size.x / 2, y + 14.5, w - 12);
    }
}

// Rebuilds the legend for the active tab: its title, the color bar, and the tick values under it.
// The bar shows the colors at full strength; on the map they are partly see-through.
function updateLegend() {
    const r = RAMPS[state.layer];
    const bar = r.stops.map(([v, c]) => `rgb(${c[0]},${c[1]},${c[2]}) ${v / r.max * 100}%`).join(",");
    const ticks = r.ticks.map(t => `<span style="left:${t / r.max * 100}%">${t}</span>`).join("");
    $("legend").innerHTML = `<div class="legendTitle">${r.label}</div>` +
        `<div class="legendBar" style="background:linear-gradient(to right,${bar})"></div>` +
        `<div class="legendTicks">${ticks}</div>`;
}

// Called by app.js when the tab or day changes. Redraws right away from the cache, then calls
// ensureData(), which fetches nothing unless something is missing (for example, the first time
// the Wave Height tab is opened) and redraws again when it finishes.
function updateMap() { updateLegend(); draw(); ensureData(); }

// Runs 500 ms after the map stops moving: loads any lattice points in view that we haven't
// fetched yet. Panning no longer loads a forecast; only picking a place does (see pick()).
function settle() {
    ensureData();
}

// Drops the pin on a spot, redraws so it shows up right away, and asks app.js to load that
// spot's forecast. Used by map clicks, by goTo(), and by the saved place on startup.
function pick(lat, lng) {
    pinned = { lat, lng };
    draw();
    onPick(lat, lng);
}

// Moves the map to a spot and picks it. app.js calls this for the "My location" button. Zoom 7 is
// a regional view. animate: false makes the move instant, so the redraw inside pick() already
// sees the new view. Moving also triggers settle(), which loads data for the new area.
function goTo(lat, lng, zoom = 7) {
    map.setView([lat, lng], zoom, { animate: false });
    pick(lat, lng);
}

// The current zoom level, so app.js can save it together with the last picked place.
function mapZoom() { return map.getZoom(); }

// Sets up the map. Called once by app.js, which passes:
//   pickCallback: called with (lat, lon) whenever a place is picked
//   startView:    the saved { lat, lon, zoom } from the last visit, or null on a first visit
function initMap(pickCallback, startView) {
    onPick = pickCallback;
    // minZoom 4 shows about 84 degrees of longitude when fully zoomed out, which keeps the number
    // of lattice points (and API calls) per view in check, so zooming out further is not allowed.
    // maxBoundsViscosity 1 makes the world edges a hard stop instead of a springy one.
    map = L.map("map", { minZoom: 4, maxZoom: 9, maxBounds: WORLD, maxBoundsViscosity: 1 });
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=" + CARTO_KEY, {
        subdomains: "abcd",
        maxZoom: 9,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, &copy; <a href="https://carto.com/attribution/">CARTO</a>'
    }).addTo(map);
    // First visit: open on the greater Gulf of Mexico, with no location prompt.
    map.fitBounds([[17, -98], [31.5, -79]]);
    canvas = $("overlay");
    ctx = canvas.getContext("2d");
    // Return visit: jump to the saved place and zoom, drop the pin and load its forecast. This
    // runs before the move listeners below are attached, so it doesn't cause an extra data fetch.
    if (startView) goTo(startView.lat, startView.lon, startView.zoom || 7);
    // Redraw while the map moves or zooms (at most once per frame, from the cache only), but wait
    // for movement to stop for 500 ms before fetching any new data.
    map.on("move zoom", scheduleDraw);
    let timer;
    map.on("moveend", () => { clearTimeout(timer); timer = setTimeout(settle, 500); });
    // Clicking the map picks that spot. (Dragging doesn't fire a click, so panning is safe.)
    map.on("click", e => pick(e.latlng.lat, e.latlng.lng));
    updateLegend();
    settle();
}