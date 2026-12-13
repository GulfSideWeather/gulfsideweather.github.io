/* spots.js
   The built-in surf spots for the "Go to a place" box. It is plain data, so adding a spot means
   adding one line. It loads before app.js, which reads SPOTS.

   Fields:
     name, region   shown in the list; the box searches both
     lat, lon       where the map jumps to and where the forecast is loaded
     zoom           (optional) map zoom on arrival, 4 to 9; defaults to 8
     buoy           (optional, planned) ID of a nearby buoy, for observed conditions
     faces          (optional, planned) the direction the beach faces in degrees (0 = north, 90 = east),
                    for working out whether wind is offshore or onshore and how directly a swell hits

   Check every coordinate before relying on it: go to the spot and make sure the pin lands where
   you expect. Wave data only exists over water. The marine API prefers sea grid cells, so a
   shoreline point normally still works, but if a spot shows no swell, move it slightly offshore.
*/
const SPOTS = [
    // These two are approximate starting points written from memory, not verified. Replace them
    // with checked coordinates, and add your local spots below.
    { name: "Lower Trestles", region: "California, USA", lat: 33.382, lon: -117.589 },
    { name: "Snapper Rocks", region: "Queensland, Australia", lat: -28.166, lon: 153.55 }
];