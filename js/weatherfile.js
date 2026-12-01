// Airflow Lab weather files: reads a year of hourly weather for a place (an EPW file, the kind EnergyPlus uses,
// free for nearly anywhere) and works the two design days out of it. No DOM: runs in the browser and in Node.
//
// An EPW file is text. Its first line says where it is (LOCATION, name, state, country, source, station number,
// latitude, longitude, hours from Greenwich, height above the sea). A DESIGN CONDITIONS line may hold the
// published design temperatures for the station. After the DATA PERIODS line comes one line an hour: year, month,
// day, hour (1 to 24, the hour that ends then), minute, flags, then the readings; the ones used here are
// dry-bulb temperature (7th, C), dew point (8th, C), humidity (9th, %), the sun on level ground (14th, Wh/m2),
// direct sun on a face square to it (15th), the sky's own light on level ground (16th), wind direction (21st,
// degrees) and wind speed (22nd, m/s). A missing reading is written as 99.9, 999 or 9999.
//
// The design days, from the hours:
//   - Winter: the temperature that 99% of the year's hours stay above, with the mean wind of the hours colder.
//   - Summer: the temperature that only 1% of the hours go over; the humidity from the mean dew point of those
//     hours; their mean wind; the sun at three quarters of the way up their range of strength, standing where
//     it stands at their usual date and hour (worked out from the latitude).
// Where the file's own DESIGN CONDITIONS line gives the 99% and 1% temperatures and they sit within 5 K of the
// ones from the hours, the published ones are used: they come from many years, the file is one typical year.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./sim.js') : root.AirSim, node ? require('./scene.js') : root.AirScene);
  if (node) module.exports = api; else root.AirWeatherFile = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, S) {
  'use strict';
  const { psy } = AirSim;
  const RAD = Math.PI / 180;
  const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Read an EPW file. Gives { place, lat, lon, tz, elev, n, t, dew, wind, sun, level, sky, doy, hour, published }
  // or { error }. sun: direct, on a face square to it; level: all of it on level ground; sky: the sky's share of that.
  function parseEpw(text) {
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    if (!/^\s*LOCATION\s*,/i.test(lines[0] || '')) return { error: 'This is not an EPW weather file (its first line should start with LOCATION).' };
    const loc = lines[0].split(',').map((x) => x.trim());
    const fin = (v) => (Number.isFinite(+v) && v !== '' ? +v : null);
    const out = { place: [loc[1], loc[2], loc[3]].filter((x) => x && x !== '-').join(', ').slice(0, 80) || 'the place in the file', lat: fin(loc[6]), lon: fin(loc[7]), tz: fin(loc[8]), elev: fin(loc[9]), published: null };
    let start = 1;
    for (let i = 1; i < Math.min(lines.length, 40); i++) {
      const l = lines[i];
      if (/^\s*DESIGN CONDITIONS\s*,/i.test(l)) {
        // "... ,Heating, coldest month, 99.6% temp, 99% temp, ... ,Cooling, hottest month, daily range, 0.4% temp, its wet bulb, 1% temp, ..."
        const f = l.split(',').map((x) => x.trim()), h = f.findIndex((x) => /^heating$/i.test(x)), c = f.findIndex((x) => /^cooling$/i.test(x));
        const heat = h >= 0 ? fin(f[h + 3]) : null, cool = c >= 0 ? fin(f[c + 5]) : null;
        if (heat != null && cool != null && heat > -70 && heat < 35 && cool > 0 && cool < 60 && cool > heat) out.published = { heat, cool };
      }
      if (/^\s*DATA PERIODS\s*,/i.test(l)) { start = i + 1; break; }
    }
    const t = [], dew = [], wind = [], sun = [], level = [], sky = [], doy = [], hour = [];
    const light = (v) => (Number.isFinite(v) && v >= 0 && v < 2000 ? v : NaN);
    for (let i = start; i < lines.length; i++) {
      const f = lines[i].split(',');
      if (f.length < 22) continue;
      const tt = +f[6], m = +f[1], d = +f[2], h = +f[3];
      if (!Number.isFinite(tt) || tt > 70 || tt < -90 || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) continue;
      let dp = +f[7]; const rh = +f[8];
      if (!Number.isFinite(dp) || dp > 70) dp = Number.isFinite(rh) && rh > 0 && rh <= 110 ? psy.dewPoint(psy.wFromRh(tt, Math.min(1, rh / 100))) : NaN;
      const w = +f[21];
      t.push(tt); dew.push(Math.min(dp, tt)); wind.push(Number.isFinite(w) && w >= 0 && w < 100 ? w : NaN); sun.push(light(+f[14])); level.push(light(+f[13])); sky.push(light(+f[15]));
      doy.push(MONTH_START[m - 1] + d); hour.push(Number.isFinite(h) ? h - 0.5 : 12);      // (the middle of the hour that ends at h)
    }
    if (t.length < 7000) return { error: t.length ? 'This weather file holds only ' + t.length + ' hours. A whole year is needed.' : 'No hourly readings could be read from this file.' };
    return Object.assign(out, { n: t.length, t, dew, wind, sun, level, sky, doy, hour });
  }

  // A year as it is kept between visits and in a saved layout: whole numbers (tenths of a degree and of a m/s,
  // -9999 for a missing reading), about a quarter of a megabyte as text. unpackYear gives it back, or null.
  const PACKED = [['t', 10], ['dew', 10], ['wind', 10], ['sun', 1], ['level', 1], ['sky', 1], ['doy', 1], ['hour', 2]];
  function packYear(wx) {
    if (!wx || !(wx.n > 0)) return null;
    const out = { v: 1, place: wx.place, lat: wx.lat, lon: wx.lon, tz: wx.tz, n: wx.n };
    for (const [k, by] of PACKED) out[k] = Array.from(wx[k] || [], (x) => (Number.isFinite(x) ? Math.round(x * by) : -9999));
    return out;
  }
  function unpackYear(p) {
    if (!p || typeof p !== 'object' || p.v !== 1 || !(p.n >= 7000 && p.n <= 9000)) return null;
    const fin = (v) => (Number.isFinite(v) ? v : null);
    const out = { place: typeof p.place === 'string' ? p.place.slice(0, 80) : '', lat: fin(p.lat), lon: fin(p.lon), tz: fin(p.tz), n: p.n, published: null };
    for (const [k, by] of PACKED) {
      if (!Array.isArray(p[k]) || p[k].length !== p.n) return null;
      out[k] = p[k].map((x) => (Number.isFinite(x) && x > -9000 && Math.abs(x) < 1e5 ? x / by : NaN));
    }
    return out;
  }

  // Where the sun stands: latitude and longitude in degrees (east positive), tz hours from Greenwich, the day of
  // the year and the clock hour (standard time). Gives { from: degrees clockwise from north, height: degrees up }.
  function sunPlace(lat, lon, tz, day, clock) {
    const B = 360 * (day - 81) / 364 * RAD, eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);      // minutes
    const solar = clock + (4 * (lon - 15 * tz) + eot) / 60, w = 15 * (solar - 12) * RAD;                                // the hour angle
    const dec = 23.45 * Math.sin(360 * (284 + day) / 365 * RAD) * RAD, p = lat * RAD;
    const sinH = Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(w), height = Math.asin(Math.max(-1, Math.min(1, sinH)));
    // east and north parts of the direction to the sun
    const e = -Math.cos(dec) * Math.sin(w), n = Math.cos(p) * Math.sin(dec) - Math.sin(p) * Math.cos(dec) * Math.cos(w);
    return { from: (Math.atan2(e, n) / RAD + 360) % 360, height: height / RAD };
  }
  const compassOf = (deg) => { let best = 'S', gap = 1e9; for (const k of Object.keys(S.COMPASS)) { const g = Math.abs(((deg - S.COMPASS[k] + 540) % 360) - 180); if (g < gap) { gap = g; best = k; } } return best; };

  // The two design days from a file that parseEpw read. Gives what Loads.cleanDesign takes (only the outdoor
  // side: heat.tout, heat.wind, cool.tout, cool.rhOut, cool.wind and, where the file has the sun, cool.sun,
  // cool.sunFrom, cool.sunHeight), with the place and a few words on how each was found.
  function designDays(wx) {
    const n = wx.n, order = Array.from({ length: n }, (_, i) => i).sort((a, b) => wx.t[a] - wx.t[b]), k = Math.max(1, Math.round(0.01 * n));
    const cold = order.slice(0, k), hot = order.slice(n - k), own = { heat: wx.t[order[k]], cool: wx.t[order[n - 1 - k]] };
    const mean = (ix, a) => { let s = 0, c = 0; for (const i of ix) if (Number.isFinite(a[i])) { s += a[i]; c++; } return c ? s / c : null; };
    const median = (list) => { const s = list.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
    const pub = wx.published, usePub = !!pub && Math.abs(pub.heat - own.heat) <= 5 && Math.abs(pub.cool - own.cool) <= 5;
    const heat = { tout: usePub ? pub.heat : own.heat }, cool = { tout: usePub ? pub.cool : own.cool };
    const wc = mean(cold, wx.wind), wh = mean(hot, wx.wind), dp = mean(hot, wx.dew);
    if (wc != null) heat.wind = wc;
    if (wh != null) cool.wind = wh;
    if (dp != null) cool.rhOut = Math.max(1, Math.min(100, 100 * psy.pSatWater(Math.min(dp, cool.tout)) / psy.pSatWater(cool.tout)));
    const how = { hours: n, published: usePub, own, month: MONTHS[0], clock: 15 };
    const day = median(hot.map((i) => wx.doy[i])), clock = median(hot.map((i) => wx.hour[i]));
    how.month = MONTHS[MONTH_START.reduce((a, s, i) => (day > s ? i : a), 0)]; how.clock = clock;
    const bright = hot.map((i) => wx.sun[i]).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (bright.length >= 3 && wx.lat != null && wx.lon != null && wx.tz != null) {
      const at = sunPlace(wx.lat, wx.lon, wx.tz, day, clock);
      if (at.height >= 3) { cool.sun = Math.min(1200, bright[Math.min(bright.length - 1, Math.floor(0.75 * bright.length))]); cool.sunFrom = compassOf(at.from); cool.sunHeight = Math.min(87, at.height); how.sun = at; }
    }
    return { place: wx.place, heat, cool, how };
  }

  return { parseEpw, sunPlace, compassOf, designDays, packYear, unpackYear, MONTHS, MONTH_START };
});
