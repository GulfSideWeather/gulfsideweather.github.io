/* app.js
   The page itself: the shared state, the 7-day forecast for one location, the summary text,
   the day buttons and the map tabs. The map is drawn by map.js (loaded first), which this file
   starts with initMap() on the last line and redraws with updateMap().

   The user picks a place by clicking the map or pressing "My location". The last picked place is
   saved in the browser, so a return visit opens where they left off. A first visit opens on the
   Gulf with no location prompt.

   The "Go to a place" box searches the built-in surf spots in spots.js, which loads before this
   file. Choosing a spot or a favorite moves the map there and shows its name in the summary.
*/

const $ = id => document.getElementById(id);

// One state object drives the summary, the map layer and the day toggle.
//   place:    label for the selected location (a string)
//   current:  current temperature in °F
//   days:     the 7 daily forecasts returned by fetchForecast, each with its swell from fetchSwell added
//   dayIndex: which day is selected (0 is today)
//   layer:    "wind", "wave" or "rain"; must match a key in RAMPS in map.js
//   pick:     the picked position { lat, lon }, or null before the first pick (what "Save" stores)
//   name:     the name of the chosen spot or favorite, or null for a plain map click
const state = { place: "", pick: null, name: null, current: null, days: [], dayIndex: 0, layer: "wind" };

// Open-Meteo reports weather as WMO codes. This turns a code into words for the written forecast.
const WMO = {
    0: "clear skies", 1: "mostly clear", 2: "partly cloudy", 3: "overcast",
    45: "fog", 48: "freezing fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
    56: "freezing drizzle", 57: "heavy freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain",
    66: "freezing rain", 67: "heavy freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
    80: "light showers", 81: "showers", 82: "heavy showers",
    85: "snow showers", 86: "heavy snow showers",
    95: "thunderstorms", 96: "thunderstorms with hail", 99: "severe thunderstorms with hail"
};

// Degrees to a 16-point compass name (e.g. 45 becomes "NE"). Each point covers 22.5 degrees.
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = deg => COMPASS[Math.round(deg / 22.5) % 16];
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// A position as text, e.g. "30.40°N, 87.20°W". Used in the summary heading and as the default
// name when a favorite is saved without one.
const coordLabel = (lat, lon) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
const dayDate = iso => new Date(iso + "T12:00:00"); // noon avoids the timezone off-by-one

// Shows a message above the summary (loading and error text). An empty message hides it.
function setStatus(msg) {
    $("status").textContent = msg;
    $("status").hidden = !msg;
}

/* ---------- remembering the last place ---------- */
// The last picked place and zoom are kept in the browser's localStorage, so a return visit opens
// where the user left off (handy on a trip). It lives in one browser on one device, and clearing
// site data erases it. Every storage call is wrapped in try/catch because browsers can block
// storage (private windows, strict settings); the app then simply works without it.
const SAVE_KEY = "gulfside.lastPlace";

// Returns { lat, lon, zoom } from the last visit, or null on a first visit or if the stored
// value is missing or damaged.
function readSavedPlace() {
    try {
        const s = JSON.parse(localStorage.getItem(SAVE_KEY));
        return s && Number.isFinite(s.lat) && Number.isFinite(s.lon) ? s : null;
    } catch { return null; }
}

// Saves a picked place together with the map's current zoom (mapZoom() is defined in map.js).
function savePlace(lat, lon) {
    try {
        localStorage.setItem(SAVE_KEY, JSON.stringify({ lat, lon, zoom: mapZoom() }));
    } catch { /* storage unavailable: skip saving */ }
}

/* ---------- favorites ---------- */
// Saved places are kept in localStorage as an array of { id, name, lat, lon, zoom }. Like the last
// place above, they live in one browser on one device and are erased by clearing site data.
// `favorites` is the working copy; every change is written back to storage. Planned: the surf
// spot list will use this same shape, so a built-in spot and a favorite can share the same code.
const FAV_KEY = "gulfside.favorites";
const FAV_MAX = 30; // keeps the list, and what we store, small

// Reads the saved list, keeping only well-formed entries in case the stored value was damaged.
function readFavorites() {
    try {
        const list = JSON.parse(localStorage.getItem(FAV_KEY));
        return Array.isArray(list)
            ? list.filter(f => f && typeof f.name === "string" && Number.isFinite(f.lat) && Number.isFinite(f.lon))
            : [];
    } catch { return []; }
}

function writeFavorites(list) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
}

let favorites = readFavorites();

// Saves the picked place under the given name (or its coordinates if the name is empty). If a
// favorite already sits at the same spot (same position to 3 decimals, about 100 m), it is
// renamed instead of duplicated. The map's current zoom is saved so it reopens at that scale.
function addFavorite(name) {
    const p = state.pick;
    if (!p) return;
    // No typed name: use the name of the spot we are on (if it was chosen by name), else coordinates.
    const label = name.trim() || state.name || coordLabel(p.lat, p.lon);
    const same = favorites.find(f => f.lat.toFixed(3) === p.lat.toFixed(3) && f.lon.toFixed(3) === p.lon.toFixed(3));
    if (same) {
        same.name = label;
        same.zoom = mapZoom();
    } else {
        if (favorites.length >= FAV_MAX) { setStatus(`You can save up to ${FAV_MAX} places. Remove one first.`); return; }
        // The id only has to be unique within this list; the clock in base 36 is short and enough.
        favorites.push({ id: Date.now().toString(36), name: label, lat: p.lat, lon: p.lon, zoom: mapZoom() });
    }
    writeFavorites(favorites);
    renderFavorites();
}

function removeFavorite(id) {
    favorites = favorites.filter(f => f.id !== id);
    writeFavorites(favorites);
    renderFavorites();
}

// The Save button only works once a place has been picked. It checks that the button exists so
// a missing button can't break loadPlace.
function updateSaveButton() {
    const btn = $("favSave");
    if (btn) btn.disabled = !state.pick;
}

// Rebuilds the list inside the Favorites box. Names are typed by the user, so they are put in
// with textContent (never innerHTML), which keeps odd characters from being read as HTML.
// Clicking a name moves the map there with openPlace (below), which also loads its forecast.
function renderFavorites() {
    const list = $("favList");
    list.textContent = "";
    $("favCount").textContent = favorites.length ? `(${favorites.length})` : "";
    if (!favorites.length) {
        const empty = document.createElement("li");
        empty.className = "favEmpty";
        empty.textContent = "No saved places yet. Pick a spot on the map and save it here.";
        list.appendChild(empty);
        return;
    }
    favorites.forEach(f => {
        const li = document.createElement("li");
        const go = document.createElement("button");
        go.type = "button";
        go.className = "favGo";
        go.textContent = f.name;
        go.addEventListener("click", () => openPlace(f));
        const del = document.createElement("button");
        del.type = "button";
        del.className = "favDel";
        del.textContent = "Remove";
        del.setAttribute("aria-label", `Remove ${f.name}`); // screen readers hear which one
        del.addEventListener("click", () => removeFavorite(f.id));
        li.append(go, del);
        list.appendChild(li);
    });
}

/* ---------- going to a place ---------- */
// SPOTS is the built-in surf spot list from spots.js. If that file isn't loaded, the box is just empty.
const spotList = typeof SPOTS === "undefined" ? [] : SPOTS;

// The name to show for the next picked place. openPlace sets it just before the map moves, and
// loadPlace takes it and clears it. Plain map clicks leave it empty, so they show coordinates.
let pendingName = null;

// Moves the map to a named place (a built-in spot or a favorite, both { name, lat, lon, zoom })
// and loads its forecast. goTo is defined in map.js.
function openPlace(place) {
    pendingName = place.name;
    goTo(place.lat, place.lon, place.zoom || 8);
}

// Spots whose name or region contains the typed text, ignoring capitals. Empty text matches all.
function matchSpots(query) {
    const q = query.trim().toLowerCase();
    return spotList.filter(s => `${s.name} ${s.region || ""}`.toLowerCase().includes(q));
}

// Picks a spot from the list: closes the box so the map is visible, then goes there.
function chooseSpot(spot) {
    const box = $("goto");
    if (box) box.open = false;
    openPlace(spot);
}

// Rebuilds the spot list for the typed text. It reuses the favorites list styling.
function renderSpots(query) {
    const list = $("gotoList");
    list.textContent = "";
    const matches = matchSpots(query);
    if (!matches.length) {
        const empty = document.createElement("li");
        empty.className = "favEmpty";
        empty.textContent = spotList.length ? "No spots match that." : "No spots yet. Add them in js/spots.js.";
        list.appendChild(empty);
        return;
    }
    matches.forEach(s => {
        const li = document.createElement("li");
        const go = document.createElement("button");
        go.type = "button";
        go.className = "favGo";
        go.textContent = s.name;
        if (s.region) {
            const region = document.createElement("span");
            region.className = "spotRegion";
            region.textContent = s.region;
            go.append(region);
        }
        go.addEventListener("click", () => chooseSpot(s));
        li.appendChild(go);
        list.appendChild(li);
    });
}

/* ---------- forecast for the picked place ---------- */
// Fetches the 7-day forecast for one location. Returns { current, days }, where each day has:
// date, code (WMO weather code), hi, lo, wind (max mph), dir (dominant wind direction), rain (% chance).
// timezone=auto makes each day's date match the location's local day.
async function fetchForecast(lat, lon) {
    const url = "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
        "&current=temperature_2m" +
        "&daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_direction_10m_dominant,precipitation_probability_max" +
        "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=7";
    const res = await fetch(url);
    if (!res.ok) throw new Error("Could not load the forecast. Try again in a moment.");
    const json = await res.json();
    const d = json.daily;
    return {
        current: json.current.temperature_2m,
        days: d.time.map((date, i) => ({
            date,
            code: d.weather_code[i],
            hi: d.temperature_2m_max[i],
            lo: d.temperature_2m_min[i],
            wind: d.wind_speed_10m_max[i],
            dir: d.wind_direction_10m_dominant[i],
            rain: d.precipitation_probability_max[i]
        }))
    };
}

// Fetches the swell forecast for one place from the marine API. For each of the 7 days it gives
// the largest swell height (m), the longest period (s) and the dominant direction the swell comes
// from. Returns null when there is no swell data (e.g. inland) or the request fails, because swell
// is a bonus: the rest of the summary should still load without it.
async function fetchSwell(lat, lon) {
    try {
        const url = "https://marine-api.open-meteo.com/v1/marine" +
            `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
            "&daily=swell_wave_height_max,swell_wave_period_max,swell_wave_direction_dominant" +
            "&timezone=auto&forecast_days=7";
        const res = await fetch(url);
        if (!res.ok) return null;
        const d = (await res.json()).daily;
        if (!d) return null;
        return d.time.map((_, i) => ({
            height: d.swell_wave_height_max[i],
            period: d.swell_wave_period_max[i],
            dir: d.swell_wave_direction_dominant[i]
        }));
    } catch { return null; }
}

// Called by map.js whenever a place is picked (map click, "My location", or the saved place on
// startup). Loads that place's forecast and fills in the summary. placeReq counts requests so a
// slow answer for an earlier pick can't overwrite a newer one. The selected day (state.dayIndex)
// is kept, so you can compare the same day across places.
let placeReq = 0;
async function loadPlace(lat, lon) {
    const req = ++placeReq; // ignore answers from older picks
    // If a spot or favorite was chosen, its name was set aside just before the map moved. Take it
    // now, and clear it, so a later map click isn't labeled with an old name.
    const name = pendingName;
    pendingName = null;
    state.pick = { lat, lon }; // set right away, so Save works even while the forecast loads
    state.name = name;
    updateSaveButton();
    setStatus("Loading forecast…");
    try {
        // The forecast and the swell load at the same time. fetchSwell never throws, but may give null.
        const [{ current, days }, swell] = await Promise.all([fetchForecast(lat, lon), fetchSwell(lat, lon)]);
        if (req !== placeReq) return;
        days.forEach((day, i) => { day.swell = swell?.[i] ?? null; }); // attach each day's swell
        state.place = name || `Forecast for ${coordLabel(lat, lon)}`;
        Object.assign(state, { current, days });
        renderDays();
        render();
        setStatus("");
        savePlace(lat, lon); // only remember a place once its forecast has loaded
    } catch (error) {
        if (req === placeReq) setStatus(error.message);
    }
}

/* ---------- written forecast ---------- */
// True if a day has usable swell numbers. They are missing for places on land or out of range.
const hasSwell = day => !!day.swell && Number.isFinite(day.swell.height)
    && Number.isFinite(day.swell.period) && Number.isFinite(day.swell.dir);

// Swell as text. Heights are in meters, as on the map legend. Directions are where the swell
// comes FROM (the API always reports it that way), so "from the SE" is correct as written.
const swellShort = s => `${s.height.toFixed(1)} m, ${Math.round(s.period)} s, ${compass(s.dir)}`; // for the stat
const swellText = day => hasSwell(day)                                                           // for the sentence
    ? ` Swell: ${day.swell.height.toFixed(1)} m every ${Math.round(day.swell.period)} seconds from the ${compass(day.swell.dir)}.`
    : "";
// Builds the sentence under the stats from one day's data. The rain wording switches at
// 50% ("likely") and 20% ("a chance of rain"); below 20% it says rain is unlikely.
function writeForecast(day) {
    const sky = cap(WMO[day.code] ?? "mixed conditions");
    let rain = "";
    if (day.rain != null) {
        rain = day.rain >= 50 ? ` Rain is likely, at ${day.rain}%.`
            : day.rain >= 20 ? ` There’s a ${day.rain}% chance of rain.`
            : " Rain is unlikely.";
    }
    return `${sky}, with a high of ${Math.round(day.hi)}° and a low of ${Math.round(day.lo)}°. ` +
        `Winds up to ${Math.round(day.wind)} mph from the ${compass(day.dir)}.${rain}${swellText(day)}`;
}

/* ---------- rendering ---------- */
// Fills the summary for the selected day. Today shows the current temperature; other days
// show that day's high. Also marks the selected day button.
function render() {
    const day = state.days[state.dayIndex];
    if (!day) return;
    const isToday = state.dayIndex === 0;

    $("summary").hidden = false;
    $("place").textContent = state.place;
    $("date").textContent = dayDate(day.date).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    $("temp").textContent = isToday ? `${Math.round(state.current)}°F` : `${Math.round(day.hi)}°F`;
    $("wind").textContent = `${Math.round(day.wind)} mph ${compass(day.dir)}`;
    $("rain").textContent = day.rain == null ? "--" : `${day.rain}%`;
    // Swell stat: only shown when this place has swell data (it is hidden for places on land).
    // The null check keeps the page working if the stat is missing from index.html.
    const swellStat = $("swellStat");
    if (swellStat) {
        swellStat.hidden = !hasSwell(day);
        if (hasSwell(day)) $("swell").textContent = swellShort(day.swell);
    }
    $("written").textContent = writeForecast(day);

    document.querySelectorAll("#days button").forEach((btn, i) => {
        btn.setAttribute("aria-pressed", String(i === state.dayIndex));
    });
}

// Rebuilds the row of day buttons whenever a new forecast loads. Clicking one changes the
// selected day, then updates the summary and the map layer to match.
function renderDays() {
    const wrap = $("days");
    wrap.textContent = "";
    state.days.forEach((day, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = i === 0 ? "Today" : dayDate(day.date).toLocaleDateString("en-US", { weekday: "short" });
        const hi = document.createElement("span");
        hi.className = "hi";
        hi.textContent = `${Math.round(day.hi)}°`;
        btn.append(name, hi);
        btn.addEventListener("click", () => {
            state.dayIndex = i;
            render();
            updateMap();
        });
        wrap.appendChild(btn);
    });
}

// Tabs (Wind / Wave Height / Rain): save the chosen layer in state, mark that tab as
// selected, and redraw the map from cached data.
document.querySelectorAll(".tabs button").forEach(tab => {
    tab.addEventListener("click", () => {
        state.layer = tab.dataset.layer;
        document.querySelectorAll(".tabs button").forEach(t => {
            t.setAttribute("aria-selected", String(t === tab));
        });
        updateMap();
    });
});

// Start everything. map.js builds the map and calls loadPlace whenever a place is picked. With a
// saved place it opens there; otherwise (a first visit) it opens on the Gulf.
initMap(loadPlace, readSavedPlace());

// "My location" button: asks the browser for the user's position, then moves the map there and
// picks it (goTo is defined in map.js). The permission prompt appears only when the button is
// pressed, never on page load. It needs HTTPS (GitHub Pages has it) or localhost. This sits
// after initMap so the map still starts even if the button is missing from the page.
$("locate").addEventListener("click", () => {
    if (!navigator.geolocation) { setStatus("This browser doesn’t support location."); return; }
    setStatus("Finding your location…");
    navigator.geolocation.getCurrentPosition(
        pos => goTo(pos.coords.latitude, pos.coords.longitude),
        () => setStatus("Couldn’t get your location. Check the browser’s location permission."),
        { timeout: 10000 }
    );
});

// Favorites: the Save form, and the first draw of the list. Placed after initMap, like the
// button above, so the map still starts if this part of the page is missing.
$("favForm").addEventListener("submit", event => {
    event.preventDefault(); // stay on the page; pressing Enter in the name box also saves
    addFavorite($("favName").value);
    $("favName").value = "";
});
renderFavorites();
updateSaveButton();

// Go to a place: the list filters as you type, and Enter goes to the first match.
$("gotoQuery").addEventListener("input", () => renderSpots($("gotoQuery").value));
$("gotoQuery").addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const first = matchSpots($("gotoQuery").value)[0];
    if (first) chooseSpot(first);
});
renderSpots("");