// Airflow Lab, a year: what a building drawn from above needs through a year of hourly weather (a weather file),
// what its heat pumps draw to give it (from their data sheets), and what that costs. No DOM: runs in the
// browser and in Node.
//
// How it is worked out:
//   - The building is its shell, as the loads report measures it off the drawing (Loads.shell): what the walls,
//     glass, doors, ceiling and floor pass for each degree, the air leaks for the hour's wind and temperatures,
//     the ventilation air, the sun through the glass and on the walls, and the heat of the people and equipment
//     that are switched on.
//   - Indoors is one temperature that holds the heat of the rooms' air and of what is in them (the same stores
//     the moving model has). Between the heating setting and the cooling setting (the indoor temperatures of
//     the two design days) nothing runs and it drifts with the weather and the sun; at the heating setting the
//     heating gives just what holds it there, at the cooling setting the cooling takes just that away. So a sunny
//     afternoon's heat is carried into the evening, as a real building carries it.
//   - Each hour is solved exactly (hourStep): the temperature of such a body heads for where the hour's weather
//     would settle it along an exponential curve, and the stretches of the hour spent drifting, holding and
//     running flat out are found from that curve.
//   - Asked for more than it can give in that weather, the equipment runs flat out and the temperature slips:
//     those hours are counted, with how far it slipped.
//   - The heat pumps give it first, each at the same share of the most it can give at that outdoor temperature;
//     electric heat (heaters, baseboards, a heated floor) makes up the rest, one for one. The electricity is what
//     the moving model's own rule gives for a unit asked for that much over an hour (S.heatPumpPower: its data
//     sheet, its turndown, its turns on and off).
//   - Cooling also takes out moisture: what the leaks and the ventilation air bring in above the indoor setting,
//     and what the people give off, for the time the cooling runs.
//   - On a mild day (5 F or more cooler outdoors than the cooling setting) the windows are taken to be opened, or
//     an economizer to bring the outdoor air in, as far as it takes to stay at the cooling setting: no cooling is
//     counted for those hours. This can be switched off (design.mild = 'shut'), and then the cooling runs.
// What it leaves out: the lag between a room's air and its surfaces (one temperature stands for both), rooms at
// different temperatures (one for the whole building), defrosting, fans and other electricity of the equipment,
// the moisture that open windows let in, shade, the sun on the roof, snow, and people coming and going (what
// is switched on in the layout is on all year).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./sim.js') : root.AirSim, node ? require('./scene.js') : root.AirScene, node ? require('./loads.js') : root.AirLoads, node ? require('./weatherfile.js') : root.AirWeatherFile);
  if (node) module.exports = api; else root.AirSeason = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, S, Loads, Wx) {
  'use strict';
  const { AIR, psy } = AirSim;
  const GROUND_SHINE = 0.2;      // the share of the sunlight that the ground throws back up
  const AIRING = 2.7778;         // K cooler outdoors than the cooling setting (5 F) before windows are opened

  // One stretch of time (an hour) of a body at temperature T that holds C J/K and trades H W/K with outdoors at
  // tout, with G W of heat coming in, heating of at most Ph W that holds it at Th, and cooling of at most Pc W
  // that holds it at Tc. Gives the temperature at the end, the heat given and taken (J), the seconds the cooling
  // ran, and the seconds spent below Th and above Tc. airing: the windows are opened as far as it takes to stay
  // at Tc, so no cooling runs (aired: the seconds they stood open).
  function hourStep(T, tout, H, G, C, Th, Tc, Ph, Pc, span, airing) {
    span = span > 0 ? span : 3600;
    const tau = Math.max(1, C / H), eps = 1e-9, Tf = tout + G / H;      // Tf: where it would settle with nothing running
    let left = span, heat = 0, cool = 0, onC = 0, low = 0, high = 0, aired = 0;
    for (let n = 0; n < 12 && left > 1e-6; n++) {
      let P = 0, lim = null, side = 0;      // the power running; the temperature at which this stretch ends; below (-1) or above (1) the settings
      if (T < Th - eps) {
        if (!(Ph < Infinity)) { heat += C * (Th - T); T = Th; continue; }
        P = Ph; lim = Th; side = -1;
      } else if (T > Tc + eps) {
        if (airing) { T = Tc; continue; }
        if (!(Pc < Infinity)) { cool += C * (T - Tc); T = Tc; continue; }
        P = -Pc; lim = Tc; side = 1;
      } else if (T <= Th + eps && Tf < Th) {
        const need = H * (Th - Tf);
        if (need <= Ph) { heat += need * left; T = Th; left = 0; break; }      // held at the heating setting
        P = Ph; side = -1;                                                       // not enough: it slips
      } else if (T >= Tc - eps && Tf > Tc) {
        const need = H * (Tf - Tc);
        if (airing) { aired += left; T = Tc; left = 0; break; }
        if (need <= Pc) { cool += need * left; onC += left; T = Tc; left = 0; break; }
        P = -Pc; side = 1;
      } else lim = Tf < Th ? Th : Tf > Tc ? Tc : null;                           // drifting between the two
      const Te = tout + (G + P) / H;      // where this stretch is heading
      let dt = left, hit = false;
      if (lim != null && (T - lim) * (Te - lim) < 0) { const t = tau * Math.log((T - Te) / (lim - Te)); if (t < left) { dt = t; hit = true; } }
      if (P > 0) heat += P * dt; else if (P < 0) { cool -= P * dt; onC += dt; }
      if (side < 0) low += dt; else if (side > 0) high += dt;
      T = hit ? lim : Te + (T - Te) * Math.exp(-dt / tau);
      left -= dt;
    }
    return { T, heat, cool, onC, low, high, aired };
  }

  // What heats and cools the building: the heat pumps (each counts for heating and for cooling, whichever it is
  // set to at the moment), gas heat (unit heaters, the gas furnaces of air handlers and rooftop units: W of heat,
  // for S.GAS.eff of the gas burned), the electric heat (W, one for one), room air conditioners.
  function plant(units) {
    const pumps = [], out = { pumps, electric: 0, gas: 0, coolers: 0, wood: 0, sheets: 0 };
    for (const d of units) {
      if (!d.on) continue;
      const def = S.DEVICES[d.kind] || {};
      if (d.kind === 'heatpump' || d.kind === 'ahu') {
        const hp = S.heatPumpSpec(d);
        if (!hp || !(hp.size > 0)) continue;
        const gas = S.burnsGas(d);
        if (gas) out.gas += hp.size;      // (a gas furnace heats; its compressor only cools)
        pumps.push({ hp, heat: !gas, cool: true, label: S.defOf(d).label });      // (whichever it is set to now: over a year it does both)
        if (hp.heat || hp.cool) out.sheets++;
      } else if (d.kind === 'cooler') out.coolers += Math.abs(d.power || 0);
      else if (d.kind === 'stove') out.wood++;
      else if (d.kind === 'vav') out.electric += Math.max(0, d.reheat || 0);
      else if (S.burnsGas(d)) out.gas += Math.max(0, d.power || 0);
      else out.electric += def.thermostat ? d.capacity || 0 : Math.max(0, d.power || 0);
    }
    return out;
  }

  // The year. design: the loads report's design (indoor temperatures, ventilation, the price of a kWh); wx: a
  // year of hours as Wx.parseEpw or Wx.unpackYear gives it; opts.us: bands of 5 F rather than 2.5 C.
  // Energy in kWh, money in the price's own units.
  function season(scene, sim, design, wx, opts) {
    opts = opts || {};
    const sh = Loads.shell(scene, sim, design), D = sh.design, Th = D.heat.tin, Tc = Math.max(D.cool.tin, Th + 0.5), price = D.price;
    const P = plant(sh.units), n = wx.n, wIn = psy.wFromRh(Tc, D.cool.rhIn / 100), hasPlace = wx.lat != null && wx.lon != null && wx.tz != null;
    let ws = 0, wn = 0;
    for (let i = 0; i < n; i++) if (Number.isFinite(wx.wind[i])) { ws += wx.wind[i]; wn++; }
    const usualWind = wn ? ws / wn : 3;
    const mild = D.mild !== 'shut';
    const us = !!opts.us, bandOf = (t) => Math.floor(us ? (t * 1.8 + 32) / 5 : t / 2.5), bandEdge = (b) => (us ? (b * 5 - 32) / 1.8 : b * 2.5);
    const blank = () => ({ hours: 0, tout: 0, needHeat: 0, needCool: 0, heat: 0, cool: 0, elecHeat: 0, elecCool: 0, gas: 0 });
    const months = Array.from({ length: 12 }, blank), bands = new Map();
    const sum = { needHeat: 0, needCool: 0, needWet: 0, heat: 0, pumpHeat: 0, gasHeat: 0, backHeat: 0, elecPumpHeat: 0, cool: 0, wet: 0, pumpCool: 0, elecPumpCool: 0, elecRoomCool: 0, low: 0, high: 0, tout: 0, aired: 0, occupied: 0, setBack: 0, lights: 0, people: 0 };
    // the hours the building is occupied (Loads.occupied): the people are there, the lights and plugs counted by the floor area are on
    // (a share of them stays on when it is empty), the ventilation air may run only then, and the temperatures may be set back when it is empty
    const U = D.use, by = sh.byArea, ventOff = U.air === 'occupied' && U.hours !== 'always';
    const peak = { heat: 0, heatAt: null, cool: 0, coolAt: null }, far = { low: Th, high: Tc };
    let Ti = (Th + Tc) / 2, Ta = Ti;      // the indoor temperature: with all the heating and cooling it could want, and with what the layout has
    // A basement's walls under the ground and its floor trade Ke W/K with the ground near the surface (S.groundNear),
    // whose deep end is the year's own average outdoor temperature. In the hour's sum that is Ke more W/K to
    // outdoors and Ke x (ground - outdoors) W coming in.
    const Ke = sh.earth > 0 ? sh.earth : 0;
    // A crawl space of its own (sh.crawl) comes to rest every hour with that hour's weather (Loads.crawlTerms): the
    // rooms lose kc W/K more to outdoors through the floor over it, and the ground under it gives a little back.
    // The deep ground is the year's own average here too.
    const CR = sh.crawl || null, crawl = { low: Infinity, high: -Infinity, damp: 0, sum: 0, hours: 0 };
    let tDeep = sh.tDeep;
    if ((Ke > 0 || CR) && n > 0) { let s = 0, k = 0; for (let i = 0; i < n; i++) if (Number.isFinite(wx.t[i])) { s += wx.t[i]; k++; } if (k) tDeep = s / k; }

    const hour = (i, count) => {
      const tout = wx.t[i], wind = Number.isFinite(wx.wind[i]) ? wx.wind[i] : usualWind;
      // the sun: its beam where it stands this hour, and the light of the sky and the ground on an upright face
      let beam = 0, from = 0, height = 0;
      if (hasPlace && wx.sun[i] > 0) { const at = Wx.sunPlace(wx.lat, wx.lon, wx.tz, wx.doy[i], wx.hour[i]); if (at.height > 1) { beam = wx.sun[i]; from = at.from; height = at.height; } }
      const spread = (wx.sky && wx.sky[i] > 0 ? 0.5 * wx.sky[i] : 0) + (wx.level && wx.level[i] > 0 ? 0.5 * GROUND_SHINE * wx.level[i] : 0);
      const occ = Loads.occupied(U, wx.doy[i], wx.hour[i]), here = occ ? 1 : 0, lit = (by.lights + by.plugs) * (occ ? 1 : U.idle), air = ventOff && !occ ? 0 : 1;
      const set = Loads.settings(U, Th, Tc, wx.doy[i], wx.hour[i]), Thi = set.heat, Tci = set.cool;      // (this hour's two temperatures: set back while it is empty)
      const G = (sh.people + by.people) * here + lit + sh.equipment + Loads.shellSun(sh, beam, from, height, spread, wind) + (Ke > 0 ? Ke * (S.groundNear({ tground: tDeep, tout }) - tout) : 0);
      const wOut = Number.isFinite(wx.dew[i]) ? psy.wFromRh(wx.dew[i], 1) : null;
      // (ct: the crawl space this hour; the leak air that comes up through it holds its moisture)
      const wet = (L, ct) => (wOut == null ? 0 : Math.max(0, AIR.rho * (L.leakFlow * (S.leakHumidity(wOut, sh.ground) - wIn) + (ct ? L.flows[CR.level] * CR.air * (ct.w - wOut) : 0)) * psy.L_VAP) + Math.max(0, AIR.rho * sh.vent.flow * air * (wOut - wIn) * psy.L_VAP) * (1 - sh.vent.keepMoist)) + (sh.peopleWater + by.water) * here * psy.L_VAP;
      // with all it could want
      const airing = mild && !set.back && tout <= Tci - AIRING;      // (nobody opens a window in an empty building)
      const Li = Loads.shellLoss(sh, Ti - tout, wind, air), ci = CR ? Loads.crawlTerms(sh, Ti, tout, wind, tDeep, Li.flows[CR.level], wOut == null ? undefined : wOut) : null;
      const ri = hourStep(Ti, tout, Li.total + Ke + (ci ? ci.k : 0), G + (ci ? ci.gain : 0), sh.store, Thi, Tci, Infinity, Infinity, 3600, airing);
      Ti = ri.T;
      // with what the layout has
      const La = Loads.shellLoss(sh, Ta - tout, wind, air), ca = CR ? Loads.crawlTerms(sh, Ta, tout, wind, tDeep, La.flows[CR.level], wOut == null ? undefined : wOut) : null, moist = wet(La, ca);
      const most = P.pumps.map((p) => [p.heat ? S.heatPumpMost(p.hp, true, tout) : 0, p.cool ? S.heatPumpMost(p.hp, false, tout) : 0]);
      const capHp = most.reduce((a, m) => a + m[0], 0), capCp = most.reduce((a, m) => a + m[1], 0);
      const ra = hourStep(Ta, tout, La.total + Ke + (ca ? ca.k : 0), G + (ca ? ca.gain : 0), sh.store, Thi, Tci, capHp + P.gas + P.electric, Math.max(0, capCp + P.coolers - moist), 3600, airing);
      Ta = ra.T;
      if (!count) return;
      if (ca) { crawl.hours++; crawl.sum += ca.T; if (ca.T < crawl.low) crawl.low = ca.T; if (ca.T > crawl.high) crawl.high = ca.T; if (wOut != null && ca.rh >= 0.8) crawl.damp++; }
      const qh = ra.heat / 3600, fromPumps = Math.min(qh, capHp), fromGas = Math.min(qh - fromPumps, P.gas), back = qh - fromPumps - fromGas;      // W, over the hour: the heat pumps first, then gas, then electric heat
      const wetOut = moist * ra.onC / 3600, qc = ra.cool / 3600 + wetOut, coolPumps = Math.min(qc, capCp), coolRoom = qc - coolPumps;
      let eh = 0, ec = 0;
      P.pumps.forEach((p, k) => {
        if (fromPumps > 0 && most[k][0] > 0) eh += S.heatPumpPower(fromPumps * most[k][0] / capHp, p.hp.size, Thi, tout, p.hp);
        if (coolPumps > 0 && most[k][1] > 0) ec += S.heatPumpPower(-coolPumps * most[k][1] / capCp, p.hp.size, Tci, tout, p.hp);
      });
      const er = coolRoom > 0 ? coolRoom / S.heatPumpCop(false, Tci, tout) : 0;
      const needH = ri.heat / 3600, needC = ri.cool / 3600, needWet = wet(Li, ci) * ri.onC / 3600;
      sum.needHeat += needH; sum.needCool += needC; sum.needWet += needWet;
      sum.heat += qh; sum.pumpHeat += fromPumps; sum.gasHeat += fromGas; sum.backHeat += back; sum.elecPumpHeat += eh;
      sum.cool += ra.cool / 3600; sum.wet += wetOut; sum.pumpCool += coolPumps; sum.elecPumpCool += ec; sum.elecRoomCool += er;
      // (the hours before people come, while the temperatures climb back from their setback, are not hours it falls short: that is what they are for)
      const coming = U.back && !set.back && !occ;
      if (!coming) { sum.low += ra.low / 3600; sum.high += ra.high / 3600; }
      sum.tout += tout; sum.aired += ri.aired / 3600;
      sum.occupied += here; sum.setBack += set.back ? 1 : 0; sum.lights += lit; sum.people += (sh.people + by.people) * here;
      if (needH > peak.heat) { peak.heat = needH; peak.heatAt = tout; }
      if (needC > peak.cool) { peak.cool = needC; peak.coolAt = tout; }
      if (!coming && ra.low > 0 && Ta < far.low) far.low = Ta;      // (the lowest and the highest it gets while the equipment cannot keep up: a setback is not a shortfall)
      if (!coming && ra.high > 0 && Ta > far.high) far.high = Ta;
      const day = wx.doy[i], m = Wx.MONTH_START.reduce((a, s, k) => (day > s ? k : a), 0), b = bandOf(tout);
      if (!bands.has(b)) bands.set(b, Object.assign(blank(), { lo: bandEdge(b), hi: bandEdge(b + 1) }));
      for (const o of [months[m], bands.get(b)]) {
        o.hours++; o.tout += tout; o.needHeat += needH; o.needCool += needC + needWet; o.heat += qh; o.cool += qc; o.elecHeat += eh + back; o.elecCool += ec + er; o.gas += fromGas / S.GAS.eff;
      }
    };
    for (let i = Math.max(0, n - 72); i < n; i++) hour(i, false);      // three days to settle in, before the count starts
    for (let i = 0; i < n; i++) hour(i, true);

    const k = 1 / 1000, perK = (o) => { for (const key of ['needHeat', 'needCool', 'heat', 'cool', 'elecHeat', 'elecCool', 'gas']) o[key] *= k; o.tout = o.hours ? o.tout / o.hours : null; return o; };
    months.forEach(perK);
    const bandList = Array.from(bands.values()).sort((a, b) => a.lo - b.lo).map(perK);
    const elecHeat = (sum.elecPumpHeat + sum.backHeat) * k, elecCool = (sum.elecPumpCool + sum.elecRoomCool) * k, equipment = sh.equipment * n * k;
    // gas: the heat it gave, the gas burned for it (kWh of gas, and therms), and its cost at the price of a therm
    const gasHeat = sum.gasHeat * k, gasBurned = gasHeat / S.GAS.eff, therms = gasBurned * 3.6e6 / S.GAS.therm, gasPrice = D.gasPrice > 0 ? D.gasPrice : 0;
    const lossK = Loads.shellLoss(sh, Th - D.heat.tout, D.heat.wind).total + Ke;
    return {
      place: wx.place || '', hours: n, price, heatTo: Th, coolTo: Tc, meanOut: sum.tout / n, mild, aired: sum.aired, airingBelow: Tc - AIRING,
      heat: {
        need: sum.needHeat * k, given: sum.heat * k, pumps: sum.pumpHeat * k, gas: gasHeat, gasBurned, therms, backup: sum.backHeat * k, elec: elecHeat, elecPumps: sum.elecPumpHeat * k,
        cop: sum.elecPumpHeat > 0 ? sum.pumpHeat / sum.elecPumpHeat : null, short: sum.low, lowest: far.low, peak: peak.heat, peakAt: peak.heatAt,
      },
      cool: {
        need: sum.needCool * k, needWet: sum.needWet * k, given: sum.cool * k, wet: sum.wet * k, elec: elecCool,
        cop: sum.elecPumpCool > 0 ? sum.pumpCool / sum.elecPumpCool : null, short: sum.high, highest: far.high, peak: peak.cool, peakAt: peak.coolAt,
      },
      equipment, gasPrice, cost: { heat: elecHeat * price + therms * gasPrice, gas: therms * gasPrice, cool: elecCool * price, equipment: equipment * price, both: (elecHeat + elecCool) * price + therms * gasPrice },
      months, bands: bandList, store: sh.store, loss: lossK, holds: lossK > 0 ? sh.store / lossK / 3600 : null, area: sh.area,
      // the hours it is occupied and the hours its temperatures are set back; the lights and plugs counted by the floor area, kWh through the
      // year on those hours, and what they cost (not in the heating and cooling sums: their heat is)
      use: { kind: sh.inside.kind, hours: U.hours, occupied: sum.occupied, setBack: sum.setBack, back: U.back && U.hours !== 'always', backHeat: Math.min(Th, U.backHeat), backCool: Math.max(Tc, U.backCool),
        lights: sum.lights * k, costLights: sum.lights * k * price, people: sum.people * k, ventOff },
      ground: Ke > 0 ? { earth: Ke, deep: tDeep } : null,
      // (a crawl space of its own over the year: its coldest and warmest hour, its average, and the hours its air is at 80% humidity or more)
      crawl: CR && crawl.hours ? { low: crawl.low, high: crawl.high, mean: crawl.sum / crawl.hours, damp: crawl.damp, hours: crawl.hours, deep: tDeep } : null,      // (a basement: W/K to the ground, and the deep ground the year took: its own average)
      plant: { pumps: P.pumps.length, sheets: P.sheets, canHeat: P.pumps.some((p) => p.heat) || P.electric > 0 || P.gas > 0, gas: P.gas, canCool: P.pumps.some((p) => p.cool) || P.coolers > 0, electric: P.electric, coolers: P.coolers, wood: P.wood },
    };
  }

  return { hourStep, plant, season, GROUND_SHINE, AIRING };
});
