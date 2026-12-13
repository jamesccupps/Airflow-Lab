# Airflow Lab: notes for working on it

A building-physics sandbox that runs in the browser: draw a building, put equipment in it, pick the weather, watch
the air, heat, moisture, sun and snow. Plain JavaScript loaded by `index.html`, no build step, no packages. The
README says what it does and how far to trust it; `ROADMAP.md` is the list of what is built, what is next and every
known limit. This file is what to keep in mind when changing or publishing it.

## The rules that come first

- **Real equations, real units, and a check before it counts as done.** Every piece of physics gets a check against
  a known answer (a hand sum, a textbook case, a balance of joules or grams) in `test/`. A feature without one is
  not finished. Keep all five Node files passing after any change to a solver.
- **Nothing the user makes leaves the browser.** No web fonts, no CDN scripts, no requests beyond the page's own
  files, with one exception James chose (2026-12-01): the Cloudflare Web Analytics beacon at the end of the app and
  the project page, which counts visits and load times and sends nothing of the building or the blueprint.
  three.js is a copy in `lib/three`.
- **One building, three views.** Floor plan, Side view and 3D show the same thing from the same numbers. A feature
  that shows in one view shows in all three, and things look like what they are.
- **Read `ROADMAP.md` first**, add new work to it, and move items to "Built and checked" as they are finished,
  with the limits that remain.

## Commands

- Run: `node serve.mjs` (http://localhost:5180/), or `Start Airflow Lab.cmd` on Windows (port 5190). The page needs
  an http address: opened from disk, the browser will not load the three.js module.
- Checks: `npm test`, or one file at a time: `node test/devices.test.js`, `node test/roof.test.js`,
  `node test/loads.test.js`, `node test/physics.test.js`, `node test/physics3d.test.js`. They take minutes and use a whole core: run them in
  the background, at low priority, never two at once.
- The graphics-card solver cannot run in Node. Check it in the page: load `test/gpu.browser.js` with a script tag
  from the console, then `await gpuCheck.all()`.
- Pictures: `npm run shots` retakes `docs/*.png` and `site/images/social-preview.png` from the real page in a
  browser without a window (`tools/shots.mjs`, `tools/social-card.html`).

## How it is built

- **Inside, everything is SI** (metres, seconds, kilograms, watts, degrees C). On screen, US units are the default
  (°F, feet and inches, CFM, BTU/h) with a metric switch. A layout lives on the grid that matches its units: 4 in
  cells in feet, 10 cm cells in metric, the same 128 × 80 cells, so switching units rescales it cell for cell.
  Keep designed sizes whole grid units and defaults round US numbers.
- `js/sim.js`: the flat solver. Staggered grid, semi-Lagrangian advection with a MacCormack correction,
  Smagorinsky viscosity, MIC(0) conjugate gradients for pressure, conservative van Leer transport of heat,
  moisture, smoke and CO2, conduction with film coefficients. No DOM: it runs in Node.
- `js/sim3.js` + `js/scene3.js`: 3D air for a floor plan, on cells twice the flat size. Walls have no thickness:
  a wall is a set of cell faces air cannot cross, each with the wall's resistance and a lump of its heat capacity.
  The flat solver object stays alongside as the "slice": one height of the 3D air is copied into it every frame,
  so the flat picture, the sensors and the panels keep working.
- `js/gpu3.js`: the per-cell work of a 3D step as WebGL2 passes (advection, red-black SOR pressure, scalar
  transport). `Sim3` stays the master and everything that touches a few cells stays in JavaScript. Single precision
  puts a floor under the divergence: do not tighten its tolerance.
- `js/scene.js`: the layout (walls, openings, devices, ducts, roof, weather), materials with R-values, thermostat
  control, room readings and the example layouts. `rasterize` turns a layout into a grid.
- Everyday things (a bath fan, a range hood, a radiator, a shower) are `NAMED` in `scene.js`: each is one of
  the plain kinds with its own size, settings and name. A placed one keeps the plain kind in `kind` (the physics
  goes by that) and its name in `as`; `S.lookOf(d)` / `S.defOf(d)` give the name and its definition, and the
  label, the 3D shape (`models3d.js`), the Side view drawing (`elevation.js`), the floor-plan picture
  (`render.js`), the height (`deviceSpanOf`) and the wall magnet (`MOUNT`) all go by the name, falling back to
  the plain kind. A new everyday thing is an entry in `NAMED`, a height, an icon and a place in `THINGS`
  (`app.js`), and a shape in each of the three drawing files.
- What the picture does not draw is a setting under Conditions: the ceiling (`CEILINGS`), air leaks (`LEAKS`,
  sized by a blower-door number; `leakFlow` is the LBL model) and what is under the floor (`FLOORS`).
  `shellLosses` in `scene.js` and its twin in `rasterize3` find the cells along the outside walls and the floor
  cells; the solvers carry `vent` (air traded with outdoors, 1/s per cell) and `botH` / `botG` (floor), in the
  plain step and in both `assemble`s for fast-forward; `updateLeak`, called from `control`, sets the leak for the
  weather of the moment. A new loss of this kind needs all of those, a room readout, and a hand-sum check.
- What is in a room and not drawn (floor, ceiling, wall linings, furnishings) is a store tied to the room's air
  cells, with the room's own surface: floor and furnishings, ceiling, and its walls as drawn (`sim.roomSurface`):
  heat (`MASS`, `STORE_AREA`; `massH`, `massC`, `Tm`) and water vapour (`SOAK`; `soakH`, `soakC`, `soak`,
  the relative humidity the materials are in balance with). Flat air: every room cell. 3D air: the floor and
  furnishings at the floor level, the ceiling under the ceiling, the wall linings at every level. Each store is
  in the plain step and is solved together with its cell in `assemble` for fast-forward; `totalWater().held` is
  the water in them. Checks: group 37 (flat), 38 (3D).
- **A fan moves what the building lets through, never made-up air.** Every body of air shut off from outdoors (a
  region: `sim.comp`, `closedComps`) settles at a pressure where its fans, registers and cracks add up to nothing
  (`airNetwork`, `settleAir` in `scene.js`, run at the end of both rasterizers): a fan's flow falls in a straight
  line with the pressure against it down to nothing at its limit (`PMAX`), and the cracks pass the blower-door
  law's flow (`leakEla`, shared out by `ventW`). The answer is put back into the solver: each fan's sources or
  held faces are scaled (`sim.flowFac`, `sim.starved`), the air through the cracks becomes sources in the cells
  along the outside walls (`sim.mk`, `sim.crk`), and `sim.compP` is the room pressure. `updateLeak` adds the
  fan-driven and the weather-driven leak air by squares. The solver's own spreading of a leftover imbalance
  (`leak` in `project`) should now only ever see a duct register in a shut airtight room. A new thing that adds or
  takes air must go through `airFlows` (or hold faces through `blow` / `holdThrough`), with a limit in `PMAX`.
- In 3D air a fan or outlet holds faces at a set speed (`blow` in `scene3.js`); a boxed-in group of cells gets a
  face back to draw through. Flat air holds one row of faces across the hole of a fan set through a wall square to
  the grid (`holdThrough`, `sim.heldU` / `heldV`); every other fan there only pulls the air toward its speed.
- The air the leaks bring in has its own temperature and moisture (`sim.tLeak`, `sim.humLeak`, set in `updateLeak`):
  over a crawl space or basement half of it comes up through the floor, at that space's temperature.
- Simple and Advanced (`state.level`, kept in the prefs; the switch is `#levelSeg` at the top of `#side`). **Simple only
  hides controls**: what it leaves out carries the class `adv`, hidden by the style sheet while `body` has the class
  `simple`; `simple-only` is said only in Simple. Nothing in a layout or a solver may ever go by the level. Fixed parts
  of the page carry `adv` in `index.html` (the Loads button, + Storey, the Opening, Vent, Measure and Blueprint tools, two
  of the speeds, every tick box under Show, the humidity, CO2 and pressure colours); the list of things goes by `SIMPLE_TOOLS`, the examples by `SIMPLE_EXAMPLES`
  (`fillExamples`), and the panels are marked after they are drawn: `renderSel`, `renderToolOpts` and `renderEnv` are
  thin wrappers that call the real ones (`renderSel0`, ...) and then `tagLevel`, which keeps the settings whose label
  is in `KEEP_SEL` / `KEEP_ENV` and gives a line of explanation the fate of the setting above it. **A new setting is
  advanced until its label is added to one of those lists.** A first visit starts in Simple (no prefs and the Guide not
  seen); the page tests and `tools/shots.mjs` begin with the Guide seen, so they run in Advanced. Change it with a real
  click test in both levels (`setLevel`). **Simple is kept short on purpose** (he found the first, longer one "not
  actually that simple"): add to it only when asked. Its colours and chart readings are `SIMPLE_LAYERS`; going to
  Simple puts a colour or a chart reading it has no button for back on temperature, which is the one thing the switch
  changes. Its list of things is flat under one heading (the group headings carry `adv`), and Conditions is headed
  Weather there.
- The Guide (`#guide`) is topics, one shown at a time: each is a `section` in `#guidePages` with `data-topic` and
  `data-title` (the name in the list on the left, built by `app.js`), and `adv` on the ones Simple leaves out.
  `showTopic`, `stepTopic`, `guideTopics`; it opens where it was left (`guide.topic`). **Keep every point to a sentence
  or two**: a new feature gets a point in the topic it belongs to, or a new topic, never a long paragraph. The first
  topic's five things to try go with the first example: change them together. Text that names the panel says
  Weather in Simple and Conditions in Advanced (two spans, `simple-only` and `adv`).
- The top bar fits itself: `fitTop` (called from `refreshTop`, from the clock's update and when the bar's width
  changes) adds the classes `t1` to `t5` to `#topbar` one at a time until nothing is cut off; each class is a step
  in the style sheet. **A new button in the top bar needs no breakpoint, but check the bar at 1,366 and 1,100 px in
  Advanced** (a two-storey layout has the longest bar). There are no width media queries for it any more.
- Picking: `state.sel` is the one thing picked (or a room, or the roof); with two or more, `state.multi` lists them all
  and `state.sel` is the last. Use `app.picked()` and `app.isPicked(type, id)` for anything that should work on
  several; `select()` ends a pick of several. Copy and paste are `grab` / `dropCopy` in `app.js`; a new kind of
  thing that should copy needs its fields carried there. Test changes with a real mouse and keyboard (Shift and
  Ctrl held) in all three views.
- An opening in a wall is a window, a door, a vent or a `gap` (a way through with no door: always open; `addOpening`
  and `normalize` force that, and the double-click and the O key leave it alone). A new kind of opening needs its
  label (`OPENING_LABEL`), size and heights (`openingDefault`, `openingSpan`), the tool lists in `editor.js` and
  `view3d.js`, a button in `index.html`, `HINTS` and `TOOL_HELP`, and its drawing in `render.js`, `cutview.js` and
  `view3d.js`. Check group 40 in both physics files.
- Damp ground under a crawl space or basement (`GROUNDS`, `env.ground`, `env.tground`): the air the leaks bring in
  then holds `S.leakHumidity(...)`, not the outdoor air's moisture. `updateLeak` sets `sim.humLeak`; `ventStep` and
  the leak term in both `assemble`s use it for humidity only (heat still goes by the outdoor temperature). Check
  group 39 in both physics files.
- A heat pump's electricity is `S.heatPumpDraw(unit, tin, tout)` (or `S.heatPumpPower` with the unit's `hp` as its
  last argument), not `heatPumpCop` alone. A unit carries `u.hp = S.heatPumpSpec(device)`: its size, how it runs
  (`d.run === 'cycle'`: on and off at `d.onShare` of its most) and its data sheet (`d.sheet`, compiled by
  `sheetSide`; `sheetMost`, `sheetLeast`, `sheetCop` read it). `control` sets what it can give from the weather every
  call (`u.capH`, `u.capC`, `u.mostH`), follows an on-and-off unit start by start at normal speed (`u.run`,
  `u.level`, `u.lag`; `HP_CPH`, `HP_REST`, `HP_START`) and leaves fast-forward to the averaged sum in `heatPumpPower`
  (`cycleShare`): both are the same two rules, turns and starts, so keep them in step. The thermostat's reading is
  the sensed air smoothed twice (`u.lag1`, then `u.lag`, each over 3600 / N seconds): once is not enough where a
  big unit lifts its room's air by degrees at every start (the turns came out a third short). Both are carried
  across a rebuild (`scene.js` and `scene3.js` copy them from the old unit) and dropped by a long step.
- The sensor chart's record (`rec` in `app.js`) keeps, for each sensor and quantity, the average over each stretch
  of time and the lowest and highest in it (`e.temp`, `e.tempLo`, `e.tempHi`, ...): `recGather` runs every step,
  `recSample` closes a stretch, and thinning joins two neighbours (mean, min, max). Do not go back to keeping
  instants: a heat pump turning on and off then shows as whichever moments were caught. A sensor's temperature is
  the air where it sits, or with `d.reads === 'room'` what a real room sensor shows: half air, half the room's
  surfaces (`S.roomSurfaceT`: the mean of the room's heat store), following over `S.SENSOR_ROOM.tau` seconds
  (`S.sensorFollow`; the running value is `rec.slow`, moved on in `recGather`). `sensorRead` gives what the sensor
  shows, `sensorNow` the air. Thermostats and the solver never use the slow reading.
  How a sheet's points are joined is written above `sheetSide`; a new rule there needs a hand sum in check group D11.
- Fast-forward's `sweep` settles neighbours fast and a whole room's drift slowly: both solvers shift each room
  as a block every few sweeps (`blockCorrect`). Keep it when changing the long step.
- `js/loads.js`: the loads report (the Loads button): hand sums from the drawing, no DOM. `takeoff` walks along every
  wall and looks at what is on each side (`sim.roomOf`), which gives each room's outside walls, glass and doors by
  the way they face; `report` turns that into winter and summer loads with the simulation's own figures
  (`wallRsi`, `GLAZING`, `CEILINGS`, `floorU`, `leakArea` / `leakFlow`, the films). When a loss in the model changes,
  change it here too: check group L6 sets the report against the running model, part by part. The design days live
  in `scene.design`, room names in `scene.roomTags` (a point with a name: `S.roomName`, `S.nameRoom`).
- `js/report.js`: what goes on paper (Report to print, in the Loads window). No DOM. `drawing` is the layout as a
  line drawing in SVG, in millimetres of paper, at the biggest standard scale that fits the sheet (`fit`,
  `SCALES`, `SHEETS`); `tagged` gives each piece of equipment its tag, `equipment` the schedule by those tags (its
  heating and cooling are `Loads.unitMost`, so they add up to the loads report's), `gains` the people and heat
  sources by room, `constructions` the walls, openings and settings. The drawing shows what was drawn (a wall on its
  own line at its own thickness), not the grid; the areas beside the room names are the model's. Every name that
  goes into the SVG is escaped there (`esc`): the page puts it in with `innerHTML`. The page part is `renderReport`
  in `app.js`: the sheet on screen is `#rpPaper` (class `paper`: `sheet` is the heat pump's data sheet), the page
  size for the printer is written into `#rpPage`, and the loads are the Loads window's own parts (`loadsInto`)
  turned into plain words (`plainReport`). A sentence in the Loads window that only makes sense on screen goes in
  a `span.screen`, which the report drops. A new kind of thing needs its letters in `PREFIX` and, if it is not a
  plain box from above, its sign in `drawing`. Checks: group L14; look at the pages too (print to a PDF).
- Ventilation air in the report is `scene.design.vent`: `kind` (a key of `Loads.VENT`), `people` (null: the usual
  number for that use), `flow` (for an amount that is set), `via` (a key of `Loads.VENT_VIA`) and `keep` (the share
  of the heat a recovery ventilator hands over). `Loads.ventilation` gives the flow; it is shared to the rooms by
  floor area and added on top of the leaks. The rates are kept in the standards' own units (CFM a person, CFM per
  sq ft). `normalize` in `scene.js` keeps `design.vent` and `design.place`; `Loads.cleanDesign` checks the names.
- People, lights and plugs by the floor area, and the hours of the building, are `scene.design.use` (`Loads.cleanDesign`):
  `kind` (a key of `Loads.USE`; `drawn` is what the layout has, as before), `people` for each 1000 sq ft and `lights` and
  `plugs` in W per sq ft (null: the usual figure of that use; kept in the units they are published in), `drawn` (`add` or
  `skip`: the people and equipment drawn are counted too, or left out), `hours` (a key of `Loads.HOURS`; `from`, `to`,
  `days` for hours that are set), `idle`, `back` with `backHeat` and `backCool`, `air`. `Loads.inside` gives the watts;
  the report shares them out by floor area into `people`, `lights` (a column of its own) and `equipment`, summer only.
  The year (`season.js`) runs them by `Loads.occupied(use, day, hour)` (the year starts on a Monday) and holds each
  hour at `Loads.settings(...)`: the setback temperatures while it is empty, the two settings from `Loads.LEAD` hours
  before people come (those hours are not counted as hours it falls short). `Loads.shell` keeps what is by the floor
  area apart (`byArea`) from what is drawn, because the drawn equipment runs all year. `normalize` in `scene.js` must
  carry every key of `design` (it once dropped the gas price): a new setting there goes into `normalize`, `cleanDesign`,
  `differences` in `compare.js`, and a check that it survives saving. These settings are in the loads and the year
  only: the moving air knows nothing of them. Checks: group L17.
- A room can have a use of its own. It is kept on the room's tag in `scene.roomTags`, beside its name: `{ x, y, name, use }`
  with `use = { kind, people, lights, plugs }` (`S.roomUse`, `S.setRoomUse`; a tag may have a use and no name, and
  `nameRoom` keeps the use). `kind` is a key of `Loads.USE` (`drawn`: only what is drawn in the room); the figures are
  null for the usual ones. `Loads.inside` puts the rooms into groups: `base` (the rooms that go by the building's
  `design.use`) and one for each use of their own with the same kind and figures (`groups`), each with one whole-people
  count for its floor; `rooms[i]` is room i's share. Its top-level `count`, `people`, `lights`, `plugs` are all of the
  groups together, while `kind`, `density`, `lightsBy`, `plugsBy`, `own` describe the building's setting. What is drawn
  is left out (`drawn: 'skip'`) only in rooms counted by the floor area (`over`, `kept`). `Loads.ventilation` gives a
  room with such a use the ventilation figures of that use (`USE[kind].vent`, a key of `VENT`; `uses`, `rooms[i]`), but
  only while the building's ventilation is by people and floor; its `area`, `people`, `baseFlow` are then for the rest
  of the floor and `flow` is all of it. The hours are the building's. Page: the table `#useRooms` in `loadsInto`
  (`data-k` `roomuse`, `roompeople`, `roomlights`, `roomplugs`, each with `data-room`) and "Used as" in the room's
  panel; `roomUseOptions`. Checks: group L18.
- Constructions typed in. A wall may carry `r` (its R-value, m2.K/W: the whole wall without its air films), a window
  `u` and `shgc` (the U-factor and solar heat gain of its label; `u` in W/m2.K with the rating's films, `S.LABEL_FILMS`),
  and `env.ceilingR` goes with `env.ceiling === 'set'`. Each is there only when it was typed; the lists (`MATERIALS`,
  `GLAZING`, `CEILINGS`) give the rest, and a wall's material still gives its heat capacity and its look. Never read
  `MATERIALS[..].rsi`, `GLAZING[..].c` or `.sun`, or `CEILINGS[..].rsi` for a thing in a layout: use `S.wallR(w)`,
  `S.glassOf(o)` (`{ c, sun }`) and `S.ceilingRsi(env)`, which the flat air, the 3D air, the loads, the year and the
  report all go by (`S.labelU(c)` turns a conductance back into a label's U-factor; `S.TYPED` holds the ranges and
  `S.typed(k, v)` brings a figure into its range). `addWall(.., r)` and `addOpening(.., glazing, { u, shgc })` take them;
  in `Loads.takeoff` a piece has `r`, and its `windows` are keyed by the kind of glass with typed figures apart, with
  `glass[key] = { c, sun }`. Page: picking from a list clears what was typed (the list brings its own figures), and
  typing the usual figure back removes the typed one (`typedOr`); the boxes are in the wall's and the window's panel,
  in the tool options of new walls and new windows (`toolOpts.wallR`, `winU`, `winShgc`) and under the ceiling choice
  (`labelFields`, `CONV.rvalue`, `CONV.uvalue`). Checks: group L19.
- A room can have a ceiling and a floor of its own. They are kept on the room's tag, beside its name and its use:
  `{ x, y, name, use, ceiling, ceilingR, floor }` (`ceiling` a key of `CEILINGS`, with `'set'` and `ceilingR` for a typed
  R-value; `floor` a key of `FLOORS`; a missing one is the building's, `env.ceiling` / `env.floor`). `S.roomShell(scene,
  sim, r)` gives a room's own (or null), `S.setRoomShell` sets them (`tagRoom` keeps the name, the use and these
  together), and **`S.roomShells(scene, sim)` is what everything asks**: `ceil[r]` (the R-value over room r) and
  `floor[r]` (an entry of `FLOORS`), each the room's own or the building's. Never read `env.ceiling` or `env.floor` for
  a room's loss. The roof model takes `opts.roomCeil`; `shellLosses` and its twin in `rasterize3` go through the rooms
  one kind of floor at a time (with one kind the sums are the same as they were, to the last bit); `Loads.takeoff`
  gives each room `ceilR`, `floor` and `own`. The leak air that comes up through the floor is one figure for the
  building, `S.floorAir(floors, areas)`: each room by its floor area (`sim.leakAir`, the report's `viaFloor`). Page:
  the room's panel (`data-k` `roomceiling`, `roomfloor`), a line under the two Conditions settings when rooms have
  their own (`ownShells`), and the Side view draws each room's insulation as thick as its own R-value. Checks: group L20.
- A room can have a ceiling height of its own: `height` (m) on the same tag, `S.roomShells(..).high[r]` (the room's own
  or `scene.depth`), set through `S.setRoomShell`. **The roof follows the rooms**: a flat roof lies on each room's own
  ceiling; a roof with an attic has its eaves at the tallest ceiling and its attic reaches down to each room's
  (`R.eave`, `R.drop`, `R.base` in `roof.js`, from `opts.roomHigh`). The part of a wall that stands above the lower of
  two rooms is an outside wall of the taller one, taken as built like that room's other outside walls (`S.upperR`,
  `sim.shellR`). Never use `scene.depth` for a height where a room is: ask `S.heightAt(scene, sim, x, y)` (the room's
  ceiling there), `S.topHeight` (the tallest), `S.wallProfile(scene, sim, w)` (stretches of a wall: `top`, how high it
  stands, the taller room's; `low`, what its windows and doors go by, the lower room's), `S.ductOver`, `S.deviceTop`,
  `S.airVolume(sim, cells)`. `sim.tall` says that rooms differ; `sim.roomHigh` is each room's height.
  - Flat air: `sim.wz` is how tall each cell is as a share of `scene.depth` (`setHeights` in `scene.js`: a room's
    cells, the outdoor air as tall as the tallest room, a wall or doorway as tall as the lower room beside it), and
    `sim.aU` / `aV` the height of each face heat is conducted through. **The flow stays the air crossing a face for
    each metre of `depth`, and every per-m3 array stays per m3 of a cell `depth` tall** (so nothing in the layout
    code that makes a source or a loss changes); the solver divides what changes a cell by its `wz` and multiplies
    what crosses a solid face by its `aU` / `aV`. A new term in the flat solver must do the same, in the plain step
    and in `assemble`: the check is CO2 through a doorway between a tall and a low room adding up. With every `wz`
    1 all results are the same to the last bit. `sim.sideH` / `sideCells` is the loss through the wall above a lower
    room (to the outdoor air; `sim.sideHeat`). In a room taller than the building's ceiling a window or door is no
    taller than that ceiling, with wall above it.
  - 3D air: the grid reaches the tallest ceiling; `s3.roomLevels[r]` and `s3.colLevels[q]` are the levels a room and
    a column have (`s3.stepped`: they differ). Above a lower room's ceiling (a blocked face) the column is outdoor
    air, or attic where an attic is part of the air (it begins at the column's own ceiling). Walls are faces up to
    the taller room's ceiling; anything by height in `rasterize3` goes by the room's own (`depthOf`, `depthAt`).
  - Loads: a room has `height` and `outsideArea`; the wall above a lower room is a piece with `above: true` (counted
    once where two rooms each bring a wall on the same line); the leak air is shared out by outside wall area where
    heights differ. Views: `view3d.js` (`hAt`, `openH`, the wall's stretches), `cutview.js` (`g.hAt`, `profile`,
    `openH`), page: the room's panel (`data-k` `roomheight`). Checks: group L21.
- A wall or a ceiling can be built up from layers: `layers` on a wall, `ceilingLayers` beside `ceiling: 'layers'` (the
  building's `env` or a room's tag): a list of `{ m, t, fr }` from the outside in (a ceiling: top down), `m` a key of
  `S.LAYER_MATS`, `t` metres, `fr` a key of `S.FRAMING` on a layer that can lie between framing (`fill`).
  `S.layersR(layers)` gives `{ r, cap, t, parts }`: wood framing by the parallel-path sum (every way through the
  framed layers, each through all the layers and the label's air films), steel studs as the filling beside a fixed
  path (ASHRAE 90.1's effective values, within 3%), and with no wood framing the layers add up exactly (so one layer of
  brick as thick as the wall is the brick wall of the list, to the last bit). **Ask `S.wallR(w)` and `S.wallCap(w)`
  for a wall's R-value and stored heat, `S.ceilingRsi(o)` for a ceiling's: never the material's figures directly.**
  A wall with layers has no typed `r`; its `mat` follows its outermost layer (`S.layersLook`) and still says how it is
  drawn and how much sun it takes. `S.cleanLayers` cleans a list (eight layers at most).
- A floor over a crawl space or a basement can have its R-value typed: `floorR` beside `floor` (`env` or a room's
  tag). **Ask `S.floorOf({ floor, floorR })` for the entry the sums use, never `S.FLOORS[key]`**: it gives the list's
  entry, or one made for that R-value (the same object each time, since floors are told apart by identity), whose
  `share` goes by the square root of what the floor passes. A slab takes no R-value.
- A door has a kind: `door` on the opening, a key of `S.DOORS` (the hinged ones and, with `over`, the ones for a dock
  door; the two sorts do not mix; without one it is solid wood or insulated sections, as before, and the usual kind is
  not written down). **Ask `S.doorOf(o)`, or `S.shutOf(o)` for what any shut opening passes (`c`, `sun`, `rhoCp`),
  never `S.DOOR` or `S.DOCK` for a conductance.** A glass door lets the sun in (`sun`): the flat air's `trans`, the 3D
  air's `sunWin`, the report's `sunGlass`. In the loads takeoff a piece of wall has `doors` by kind.
- Words for constructions are shared: `S.layersText`, `S.ceilingText`, `S.floorText`, `S.thinLen` (the page, the
  report to print and two versions side by side). Page: `layersEditor` and `floorRField` in `app.js` (`data-k`
  `wallbuilt`, `layerN`, `layertN`, `layerfrN`, `layeradd`, `floorr`, `doorkind`). Checks: group L22.
- More than one storey. `scene.storeys` is the list of plans from the bottom up and `scene.storey` the one shown.
  **The plan of the storey shown is the scene's own** (`walls`, `openings`, `devices`, `ducts`, `roomTags`, `depth`,
  `seq`: `S.PLAN_KEYS`), and its place in the list holds only `{ name }`; the others keep their plan there. The weather,
  the conditions, the roof, the design days, the cut and the blueprint are the building's. **A layout of one storey has
  no list, and gives every result as before, to the last bit.**
  - `S.showStorey` swaps plans; `S.addStorey(scene, walls)`, `S.removeStorey`, `S.nameStorey`; `S.storeyCount`,
    `S.storeyNow`, `S.storeyName`, `S.storeyPlan(scene, k)`, `S.storeyBase` (the height of a storey's floor: the ceiling
    heights and `S.FLOOR_T` under it). `S.storeyScene(scene, k)` is a scene object for another storey, for reading: a
    list that is replaced on it must be put back on the stored plan by hand (`setUse` in `loadsInto` does).
  - **`S.storeySims(scene, sim)` gives a solver object for every storey** (`{ k, live, scene, sim, foot, base, name }`).
    The others live in a fleet on the one given (`sim.fleet`: `{ plan, json, sig, sim }`), found again by their plan
    object, then by what the plan says, then by their place; when a plan, a setting of the building or the footprint
    above or below has changed, the layout is put into the same solver object again, so its air stays. Anything that
    sums over the building walks that list: `Loads.takeoff` gives the rooms of every storey (`storey`, `index` on its own storey, `ceilArea`,
    `floorArea`; the list carries `levels`), and the report, the year's shell, sizing, the report to print and two
    versions follow from it. The leaks are worked out storey by storey (`levelsOf` in `loads.js`).
  - What stands over and under a storey: `rasterize` sets `sim.storeys`, `sim.storey`, `sim.over`, `sim.under`
    (`S.storeyMasks`: the cells with a storey right above and right below, from `S.planFoot`, a plan's rooms and walls).
    The roof model takes `opts.covered` (no roof, no eaves and no ceiling loss there); `shellLosses` and its twin in
    `rasterize3` leave out the floor over a storey below and give the rest `S.FLOOR_OVER`; `roomShells` gives an upper
    storey `FLOORS.none`; `leakFlow(area, dT, wind, storeys)` has the leak model's figures by the number of storeys.
  - `convertGrid`, `setField` and `normalize` go through every plan (`everyPlan`; `freshPlans` after stored plans were
    changed in place, so nothing remembered about them is used). A new thing kept on a plan goes into `PLAN_KEYS`.
  - Page: `#storeyBox` (`storeySel`, `btnStorey`), `storeyFields` under Conditions (`data-k` `storeynameK`,
    `storeyshowK`, `storeydelK`), `showStorey` / `addStorey` / `removeStorey` / `storeyChanged` in `app.js`. Picking a
    storey is not an undo step. A report room
    has `label` (its name with its storey). Views: `drawStoreyUnder` (`render.js`), `buildStoreys` and
    `buildRoof(R, other)` (`view3d.js`: the storey shown keeps its floor at height 0, the others are groups set below
    and above it, and a click goes through them), `drawStoreys` (`cutview.js`). Checks: group L23.
- **Every storey's air runs.** The storey shown is stepped by the page's own solver (flat or 3D); the others are flat
  air stepped beside it: `S.stepStoreys(scene, sim, dt, opts)` after each step of the one shown, `S.ffStoreys`
  (`begin`, `spin`, `end`) inside a fast-forward cycle, `S.resetStoreys` on Restart. Showing another storey swaps the
  solver objects and keeps the air of both: `S.switchStorey(scene, sim, k)` returns the one to use next (the fleet goes
  with it), and `S.adoptScene(prev, sim, next)` does the same when the layout was replaced by another state of itself
  (undo, redo). In the page that is `liveSim(sim)` in `app.js`, used by `showStorey`, `addStorey`, `removeStorey` and
  `restore`. **Anything in the page that holds on to `state.sim` across a storey switch is holding the wrong storey.**
  A building of one storey has no fleet and nothing here touches it.
- Air between storeys. A `well` (stairs or an open well; `DEVICES.well`, passive, sized, `on` = open) is a hole in the
  floor of the storey it is drawn on; `rasterize` lists them in `sim.wells` (room cells). **`S.joinStoreys(scene, sim,
  opts)`** runs before every step (`stepStoreys` and `ffStoreys.begin` call it): the members are the shut bodies of air
  of each storey (`comp`) and one open member for a storey with a window open; wells join members into columns;
  `S.stackNetwork(members, links, tout)` finds one pressure for each column (cracks `leak4 x (P/4)^0.65`, open windows
  `0.6 A sqrt(2P/rho)`, each at its storey's mid-height against the weight of the air between). The building's total
  stays the leak model's: a storey with N of net air in takes in `natural + N/2`; `sim.stackOne` (the one-way part)
  comes off the two-way trade in `updateLeak`, and N is scaled down so no storey's one-way air passes twice its natural
  trade (not where a window is open). `S.wellTrade` is Cooper's two-way trade through a hole in a floor when the air
  above is colder. What it adds to the solvers' sources is remembered (`o.join`: cells and what they held) and taken
  out first every time; both rasterizers drop it with the sources (`sim.join = null`). 3D air of the storey shown comes
  in through `opts.view` (`S3.view3(s3)`: the well's cells at the floor or under the ceiling), and `srcDirty` tells the
  graphics card to take the sources again (`gpu3.sendSources`). The report: `S.stackShift` (`rep.stack`), the year:
  `levels[].stack` and `stackAt` in `Loads.shell`, carried to another temperature difference by `(dT/stackAt)^0.65` in
  `shellLoss`. Page: the tool `well` under "Between storeys" in `THINGS`, its panel in `renderSel`, `ART.well` and the
  wells of the storey above in `drawStoreyUnder` (`render.js`), `BUILD.well` with `c.drop` (`models3d.js`), holes in
  the floor plates (`view3d.js`), `drawWells` (`cutview.js`). Checks: group L24.
  - **Fans and ducts pass through the wells too.** Each storey's layout settles for itself what its fans and duct
    registers push through its cracks (`settleAir`: `sim.compForced`, `sim.compCrack`, `sim.mechLeak`, `sim.compP`).
    `joinStoreys` does the column's sum once more with that given to each body of air (`stackNetwork(..., forced)`); the
    difference from the sum without is the fans' part. For the storeys a well joins it replaces what each had settled:
    in the sources at the cracks, in `sim.crk`, `sim.mechLeak` and `sim.compP` (`unjoin` puts all of it back), and it
    passes through the wells on top of the rest. The loads report asks `S.fanLeak(scene, sim)` for the same thing
    without touching the solvers. **Read `mechLeak` and `compP` knowing whether the storeys are joined at that moment.**
- Ducts between storeys. A `riser` (`DEVICES.riser`, passive, `size` and `ins`, `on` = open) stands on the storey whose
  floor the duct passes through. **`S.ductsOf(scene, sim)` is what both rasterizers call instead of `Ducts.build`**: with
  a riser anywhere it hands `Ducts.build(scene, tall)` every storey's ducts, and nodes, runs, registers and boxes then
  know their storey (`st`) and whether it is this one (`here`); a system is `home` (its unit is here), `tall` (it reaches
  another storey) or `away` (left out). The riser's run belongs to the upper storey; the node at its foot is where two
  storeys' shares meet. `byDev` and `byDuct` hold this storey's things only (ids are per storey).
  - **Every storey's solver solves the same whole system** and keeps its own share in `sim.ducts`: its runs and registers,
    the unit where it stands; elsewhere a share with no unit (`far`, made by `S.farShare`). `S.tallPart` lists where a
    share's air comes in or goes on (`tall.supIn`, `supOut`, `retIn`, `retOut`, `mix`): small objects that both shares
    hold, kept in `tallPubs` on the solver object that keeps the fleet (it moves with it in `switchStorey` and
    `adoptScene`). `sim.updateDucts` writes and reads them, so the flat solver, 3D air and the graphics card all work
    unchanged; a share reads what the other wrote at its last step.
  - **The same answer everywhere**: each solver object tells the others which of its registers have air to work on and
    what its VAV boxes ask for (`S.tallTell`: `sim.tallOpen`, `tallOpenAt`; box `q`), and notes what it had seen
    (`sim.tallIn`). `storeySims` puts a storey's layout in again when that is out of date and sets `sim.redo` for the
    storey shown (the page's loop and the checks put it in again). **In a check, after `createSim` on a building with a
    riser: `storeySims`, then `rasterize` while `sim.redo`.** With 3D air the flat solver object of the storey shown is
    still the one the others ask.
  - A unit whose return air all comes from other storeys reads it as it arrives (`u.viaReturn`, in `control`). A VAV box
    is its own storey's unit (`boxUnits` skips boxes that are not here; `boxTargets` asks the box's own storey).
  - Page: the tool `riser` under "Between storeys", its panel in `renderSel`, `ART.riser` and the foot of the risers of
    the storey above in `drawStoreyUnder`, `S.risersHere` for the duct tool's magnets (`editor.js`), `BUILD.riser`.
    Checks: group L25.
  - The example `twostorey` ("A house on two storeys") is one small house with stairs, a riser and one air handler.
    **What its note tells the reader to expect is held by check group L26** (the air down the stairs, the bedrooms about
    2 F warmer, the damper at 65%, the stairs shut): change the example, its note and those checks together.
- Heat through the floor between two storeys. The floor is `env.between` (a key of `S.BETWEENS`; `'set'` with
  `env.betweenR`; not written down when it is the usual one, and `normalize` keeps both): **ask `S.betweenRsi(env)` and
  `S.betweenU(env)`** (air to air, a still film on each face). Each solver has the term for itself: the flat one
  `upH` / `upT` / `upJ` / `upCells` (through its ceiling to the storey above) and `dnH` / `dnT` / `dnJ` / `dnCells`
  (through its floor), in the plain step, in `assemble` and in the joules after a long step; 3D air `upG` / `upT` /
  `upJ` / `upCell` / `upCols` and `dnG` / `dnT` / `dnJ` / `dnCols`, column by column, in `heatStep`, its `assemble` and
  its long step. **`S.slabHeat(scene, sts, views)`, called at the end of `joinStoreys` (so before every step), sets
  them up, makes the books balance and hands the temperatures over**: for each pair of storeys a link kept on both
  solver objects (`slabUp`, `slabDn`), made of the cells that are room on both less the cells of an open well; both
  rasterizers drop it (`S.dropSlabs`) and it is made again at the next call. What the two sides counted (`upJ`, `dnJ`)
  and do not agree on is handed back as the same change of air temperature on both sides (never by halves: a 3D cell
  holds a tenth of what the flat cells over it hold, and long steps then blow up). With 3D air the view
  (`S3.view3`) gives `col` and `top`. A room reads it as `storeyUp` / `storeyDown` (`roomStats`, `roomStats3`), the
  page adds them to the room's ceiling and floor lines and to `rdStorey`. The loads report and the year know nothing
  of it (every storey at one temperature). Page: `betweenFields` (`data-k` `between`, `betweenr`). Checks: group L27.
- A basement. `scene.basement = { out, floorR }` says the lowest storey is in the ground (only with more than one
  storey; `normalize` keeps it, `removeStorey` drops it with its storey, `S.addBasement` and `S.setBasement` make it):
  **ask `S.basementOf(scene)`** (`depth`, `out`, `zf`: how deep its floor lies, `rf`), `S.hasBasement`,
  `S.isBasement(sc)` (this scene object's own plan is the basement), `S.groundStorey`, `S.storeysAbove` (what the
  leak model counts: `sim.above`), `S.groundLevel` (the views). The sums are `S.wallBelowU(r, z1, z2)`,
  `S.floorBelowU(r, zf, x)` and `S.groundNear(env)` (ASHRAE's below-grade sums; soil `S.SOIL_K`).
  - In the basement's solver objects `tgnd` is the ground's temperature: **`tFar` (both solvers) is what the cells
    outside the walls are held at and what the floor loses to** (`botH`, `tBelow`), while `tout` stays the outdoor
    air (leaks, heat pumps, the foot of wall above the ground). `applyEnv` / `applyWeather` set `tgnd`, no wind over
    the field (`sim.fieldWind`; `sim.windSpeed` stays the weather's, for the leaks) and no sun.
  - `rasterize` leaves the openings in a basement's outside walls as wall and hands them to `S.basementShell`, which
    gives the outside walls' cells the conductivity that makes them pass the handbook's sum (`sim.below.mark`), puts
    the part above the ground and the openings on `sideH` (to the outdoor air), and the floor on `botH` cell by cell
    (`sim.below.floorU`, by the distance from the outside walls). `rasterize3` does the walls level by level in
    `addFaces` (the faces above the ground have `b = -1`: the outdoor air beyond them) and takes the floor from
    `sim2.below.floorU`. `roomShells` gives a basement `FLOORS.none` (its floor is `basementShell`'s), and so a room
    of the ground storey that stands mostly over the basement.
  - Loads: a piece of a basement's wall has `below` and `buried` (m of it under the ground; its `wallArea` is the
    part above), a room has `ground` (`ua`, `zf`); the report counts the ground in winter only. `Loads.shell` has
    `earth` (W/K to the ground) and `tDeep`; `Loads.groundLoss(sh, tin, tout, tDeep)`; the year adds `earth` to the
    hour's loss and the ground's temperature as a gain, with the year's own average for the deep ground.
  - Page: `basementFields`, `addBasement` in `app.js` (`data-k` `basementadd`, `basementis`, `basementout`,
    `basementfloor`, `tground`); the ground in the plan (`render.js`), the Side view (`cutview.js`) and 3D
    (`buildStoreys` in `view3d.js`). A new window on a basement storey is a low one (`editor.js`). Checks: group L28.
  - A wall of the basement can have its own height out of the ground: `w.out` (m; `S.BASEMENT.all`: all of it, a
    walk-out side; kept by `normalize`, not copied to a new storey). **Ask `S.wallOut(B, w)`, `S.wallZf(B, w)` (how
    deep the floor lies under the ground at that wall) and `S.isWalkout(B, w)`, never `B.zf` for a wall.** With any
    such wall (`sim.below.varied`) `basementShell` seeds the floor's distances with each wall's `zf / 2`
    (`S.gridSpread`, `S.floorBelowCell`: the sum across a cell), works the leaks out again by what stands out
    (`sim.below.tight`, which `rasterize3` and `levelsOf` in `loads.js` read) and keeps `sim.below.gz`, the height of
    the ground at each cell by its nearest outside wall, for the views (grass in `drawField`, the ground's profile in
    `cutview.js`, the ground as a surface in `buildStoreys`). With no such wall everything is as it was, to the last
    bit. In the loads a piece has `zf` and `walkout`; the sun counts on a walk-out piece (report and `shell`), never
    in the moving air. `rasterize3` has its own floor sum, column by column from its `below` faces (`fc.zf`). Page:
    the wall's panel (`data-k` `wallwalkout`, `wallout`). Checks: group L29.
- A crawl space as a space of its own. `scene.crawl = { height, out, wallR, vents }` (`S.setCrawl`, `normalize` keeps
  it): **ask `S.crawlOf(scene)`** (`height`, `out`, `zb`, `rw`, `vents`, `per`; under a building with a basement `out`
  follows the basement). The floors that are a crawl space's are the `FLOORS` marked `crawl` (ask `f.crawl`, a typed
  one too). `shellLosses` leaves those floors out of `botH` and out of `sim.leakAir` (`sim.crawlAir` is the share of
  the leak air that comes up through them) and calls `S.crawlShell`, which keeps `sim.crawl`: its parts (`uaFloor`,
  `per`, `uaBuried`, `uaGround`, `vent`, `volume`, `cap`, `rim`: where the views draw vents) and `state`
  (`{ T, w, last }`), the one object the flat picture and 3D air both move on (`rasterize3` makes `s3.crawl` with
  `cols`, `g`, `over`).
  - **The solvers know nothing new**: the cells (columns) over it lose down through the term for the floor between
    storeys (`dnH` / `dnG`, `dnT`, `dnJ`), which `S.crawlWire` keeps together with `slabHeat`'s own cells (a basement
    under part of the building). `S.crawlStep(sim)`, called first in `control`, moves the crawl space on to the
    solver's time from the joules counted (`dnJ`), its walls, the ground (`S.groundNear`), its vents
    (`S.crawlVentFlow`) and the leak air that went up (`S.leakInflow`), then hands `dnT` its new temperature.
    `updateLeak` gives `tLeak` and `humLeak` the crawl space's share. `S.crawlBalance(cr, o)` is where it rests (the
    start state, the report, the year); `S.crawlNow(sim)` its readings. `roomStats` / `roomStats3` put that heat in
    `floorLoss` (`crawlLoss`), not in `storeyDown`.
  - Loads: `levelsOf` gives a level `crawl` and `crawlAir`; the report's floor and leaks go by `S.crawlBalance` on each
    design day (`rep.crawl`); `Loads.shell` has `crawl` (`parts`, `air`, `level`), `shellLoss` returns `flows`, and
    **`Loads.crawlTerms(sh, tin, tout, wind, tDeep, flow, wOut)`** is its loss as `k (tin - tout) - gain`, which the
    year adds hour by hour (`year.crawl`: its low, high and the hours at 80% humidity or more) and `Sizing` to the
    load line. A loss added to the crawl space goes into `crawlStep` and `crawlBalance` both.
  - `S.groundLevel` is negative with a crawl space of its own (the floor stands above the ground). Page:
    `crawlFields`, `crawlSim` in `app.js` (`data-k` `crawlown`, `crawlheight`, `crawlout`, `crawlwall`, `crawlvents`,
    `crawlday`; the reading `rdCrawl`), `drawCrawl` in `cutview.js`, `buildCrawl` in `view3d.js`, the corner label in
    `drawWind`. Checks: group L30.
- The start state (`resetState`): rooms at the start temperature, outdoors at the outdoor temperature. The air in an
  open opening with indoor air on every side (a doorway between two rooms) is indoor air too; with every opening shut
  its cells are the shut door and in no room, so they are found again after the layout is put in with its openings as
  they are.
- `js/weatherfile.js` reads an EPW weather file (`parseEpw`) and works the two design days out of its hours
  (`designDays`; `sunPlace` is where the sun stands). No DOM. The page hands it a file the user chose or dropped
  (`designFromFile` in `app.js`); nothing is fetched, and no real weather file is in the repo: check group L11 builds
  a made-up year in the same layout. L10 is ventilation air.
- `js/season.js` is the year's energy and cost (`season`): the weather file's hours, one at a time, through the
  building's shell as a few sums (`Loads.shell`, `shellLoss`, `shellSun`: the same parts and figures as `report`,
  and check group L12 holds them to it, so a loss added to the report goes into `shell` too). Indoors is one
  temperature with the rooms' heat stores (`sim.massC`), solved exactly for each hour by `hourStep` (drifting,
  held at a setting, or flat out and slipping); two passes run side by side, one with all the heating and cooling it
  could want (what is needed) and one with what the layout has. Electricity is `S.heatPumpPower` for what each pump
  is asked to give that hour: change that rule and the year follows. `design.price` and `design.mild` ('open':
  windows opened on mild days, no cooling counted) live with the design days. The year's hours are not in the scene:
  `weather` in `app.js` holds them, the browser's storage keeps them (`WX_KEY`) and a saved file carries them as
  `weatherYear` (`Wx.packYear` / `unpackYear`); they count for a layout while `design.place` names the same place.
  The window's section is `renderYear`; `seasonNow` works the sums out again only when the layout or the year changes.
- Outdoor air through an air handler is part of the duct sum (`updateDucts` in `sim.js`, which 3D air shares): `d.oa`
  percent of the unit's air is let out at the unit and outdoor air taken in its place (so no pressure changes), and
  the mix goes to the coil. `d.econ` is an economizer: while the unit cools and outdoors passes `AirSim.ECON`, it
  opens further, the outdoor air does `s.free` watts of the cooling, and `S.heatPumpDraw` spares the compressor
  that much (`u.free`). The supply air comes out the same either way. Only a unit with a duct has this: a bare
  unit just heats and cools the air it stands in. The loads report's ventilation kind `units` is the sum of
  `oa x Q` over `sim.ducts`. Checks: group D14 in `test/devices.test.js`.
- The commercial things (`rtu`, `makeupair`, `unitheater`, `roofexhaust`, `bigfan` in `NAMED`) carry `big: true`:
  their sliders reach `bigMax` in `DEVICE_FIELDS` (`app.js`); `hard` there is the most anyone can type. A rooftop
  unit is drawn on the roof (`S.seenSpan`, used by the 3D and Side views) and meets the room's air under the
  ceiling (`S.deviceSpan`, which the solvers use): keep the two apart. A make-up air unit hands in outdoor air
  warmed to its setting; its cells are in `sim.warmed`, set again by `updateLeak` as the weather changes. A unit
  heater is a `rack` on a thermostat: the loads report and the year count it as heating, not as a heat gain.
- The industrial things. `process` (a `smoke`), `processcool` (a `cooler`), `fumehood` and `dustcollector` (each an
  `exhaust`) and `aircurtain` (an `appliance`) are in `NAMED`. A fume hood's air is the speed at its open front x
  `S.hoodArea(d)` (the page's `facev` and `sash` fields keep `d.flow` in step). A dust collector with `d.back`
  moves no air in or out of the building: both rasterizers give it a portal from its back half to its front half
  with `keep`, the share of the smoke its filters let through (`updatePortals`, which 3D air now runs too).
- Gas: `S.burnsGas(d)` (a thing with `fuels` in its definition burns gas unless `d.fuel === 'elec'`; an air handler
  does when `d.heatBy === 'gas'`), `S.gasUse(d, unit, sim)` in W of gas, `S.GAS` (0.8 of the gas reaches the air
  from a vented burner, 0.92 direct-fired). A unit with `u.gas` gives its size in any weather (`S.heatMost`) and
  draws no compressor electricity while heating (`heatPumpDraw`). A direct-fired make-up air unit adds the flame's
  steam and CO2 to the air it hands in (`updateLeak`, `sim.warmed[].gas`). The year's sum counts gas heat after the
  heat pumps and before electric heat (`Season.plant().gas`, `design.gasPrice` for a therm).
- A dock door is an opening of kind `door` with `dock: true` (`S.DOCK`, `S.openingLabel`, the tool `dock` through
  `S.OPENING_TOOLS`): anything that asks a door's heat loss or height must look at `o.dock`. An air curtain over an
  open doorway narrows it: `S.openShare(scene, o)` is the share of the doorway that still passes air, and both
  rasterizers open only that much of its middle (the rest is the door shut). It goes on by `MOUNT` `'over'`, which
  clicks to a door and gives the thing the door's width and a height just above it.
- The economizer is `d.econ` (`true`: by temperature, `'enthalpy'`: also by `AirSim.enthalpy`), outdoor air by CO2 is
  `d.dcv` (ppm; `AirSim.DCV`): both in `sim.updateDucts`, as `s.econ` and `s.dcv`.
- VAV. A `vav` is a plain kind with no cells of its own: `Ducts.build` puts each on the supply run nearest to it
  (`sys.boxes`), and `Ducts.solve` throttles that run until it passes the box's `target` (`e.Rbox`) and slows the
  blower until the neediest box has just enough (never under 30%). In `scene.js`, `boxTargets` and `boxUnits`
  (shared with `scene3.js`) make each box a unit for `S.control` with `u.box`: its output above nothing is reheat,
  below nothing the extra cooling of more air than its least (`boxLimits`, `boxFlow`). When the air a box asks for
  has moved by a twentieth of its range it sets `sim.redo`, and the layout is rasterized again with everything
  else as it is: `S.redo(scene, sim)` after `S.control` in any loop that steps the solver (the page does it through
  `state.dirty`; `ffBegin` and `ffBegin3` do it themselves). An air handler with boxes holds its supply air
  (`u.sat`, `d.sat`, 55 F): its coil is set in `updateDucts`, and `control` leaves it alone. A box's reheat warms
  the air of the terminals behind it there (`t.box`). Checks: groups D15 and D16.
- `js/sizing.js` is the Loads window's "Choosing the equipment" (`renderChoose` in `app.js`): `pickSize`, the
  heating load line (`loadLine`: `Loads.shell` and `shellLoss` at each outdoor temperature, so it is the report's
  winter loss there), `heatPlant` (what the heat pumps give by temperature, from `Season.plant`), `balancePoint`,
  and for each room the air its load needs against what its registers move (found by where each register is on
  the plan, not by its cells: with 3D air those are the 3D grid's). No DOM. Checks: group L15.
- `js/compare.js` is the Loads window's "Two versions side by side" (`renderCompare` in `app.js`): a version's
  figures (`sheet` of a loads report and a year's sum; `figures` from a layout and a solver object made for it),
  the two set against each other (`rows`, `change`, `verdict` with simple payback) and what differs between two
  layouts in words (`differences`: only what the sums go by, on the same grid, and nothing that reads the same in
  the units on screen). No DOM. The kept version is not in the scene (undo would copy it): it is `kept` in
  `app.js` (`keptNow`, `storeKept`, `keepVersion`, `swapVersions`), in the browser's storage under its own key and
  in a saved file as `keptVersion` beside the layout, with the year of weather that counted for it, so each
  version is worked out with its own design days, prices and year. Its figures are worked out once (its own
  `S.createSim`) and held until it changes (`kept.rev`). Switching the two clears Undo, as opening a file does.
  A new figure the report or the year gains that should be compared goes into `sheet` and `rows`; a new setting
  the sums go by goes into `differences`. Checks: group L16.
- A blueprint is a picture under the drawing (the Blueprint tool). `scene.blueprint` holds only where it lies: its
  middle, metres per pixel, pixel size, quarter turns, strength and look (`S.placeBlueprint`, `S.scaleBlueprint`,
  `S.inBlueprint`); it is undone, saved and converted with the layout (`convertGrid`, `setField`, `normalize` each
  carry it). The picture itself is `app.blueprint` in `app.js` (a canvas, at most 2600 pixels): never put it in the
  scene, or every undo step would copy it. It goes into the saved file as `blueprintImage` beside the scene and into
  the browser's storage under its own key. It changes nothing in the simulation. Drawn by `drawBlueprint` in
  `render.js` and as a sheet on the floor in `view3d.js`. A PDF is turned down in words: there is no PDF reader here,
  and none may be loaded from elsewhere.
- Lengths people type go through `S.parseLen(text, us)` (feet and inches, or metres; a written unit wins). The box
  on the drawing is `askLength` in `app.js` (a digit typed while a wall is being drawn opens it: `editor.wallTyped`);
  panel boxes are `lenField`. `S.setWallLength` changes a drawn wall's length: at a corner everything beyond moves
  with it, and openings stay where they are in the room. Check groups L8 (typed sizes) and L9 (blueprint).
- The field is 128 by 80 units, or large: 256 by 160 units on the same cells (`S.FIELD`, `S.isLarge`, `S.setField`).
  "Fine" is half-size cells on the normal field (`S.isFine` goes by the cell size, not the cell count). Nothing may
  assume 128 by 80: use `S.sceneW` / `S.sceneH`.
- The big cells (`S.FIELDS`: `x2`, `x3`, `x6`; `S.isCoarse`, `S.fieldOf`): 256 by 160 cells of 2, 3 or 6 drawing
  units (8 in, 1 ft, 2 ft), floor plans only. **A size is a real length, never a count of cells.** The layout
  keeps what was drawn; the grid takes each thing as the whole cells nearest to it and never as none:
  `S.rasterHalf` (a wall is one cell there), `S.rasterLine` (a wall square to the grid is put where its cells sit
  evenly about it; the plan, the 3D view and the Side view draw it there), `S.openingCells` (an opening takes the
  cells nearest its width, and shut it passes the heat and sun of its real width: `share`), and in `rasterize` a
  thing smaller than a cell has the cell it stands in. Anything that asks "which cell is this wall or opening"
  must go through those, not through its drawn line. In the editor a size or a place goes by `S.editStep` (4 in
  or 10 cm at most), not by `scene.dx`; only wall ends snap to cell middles (`S.snapSteps().off`, `editor.snapAt`).
  3D air there runs on cells twice the size (`grid3`), with the same rule for openings (`pick` in `rasterize3`).
  A room comes out narrower than drawn by a cell less the wall's thickness; that is the known limit. Checks: L13.
- `js/ducts.js`: the duct network, built and solved inside `rasterize`. `js/roof.js`: the roof, attic, snow, ice
  and meltwater of a building drawn from above. The air solvers hand the roof joules and get temperatures back, so
  the books balance.
- With 3D air and a roof, the attic is part of the air: the grid goes on above the ceiling (`nzR` levels to the
  ceiling, more above). Attics are numbered after the real rooms: anything that loops over `s3.rooms` and means
  rooms people live in must stop at `s3.atticBase`.
- Drawing: `js/render.js` (floor plan), `js/cutview.js` + `js/elevation.js` (Side view), `js/view3d.js` +
  `js/models3d.js` + `js/cloud3d.js` (3D: the building, the equipment, the air through the rooms). Nothing in
  these changes the simulation.
- `js/editor.js` (tools), `js/app.js` (panels, the main loop, saving), `js/chart.js` (sensor chart).
- The tools are one piece of code for every view. `editor.js` works on points of the floor plan; the floor
  plan's canvas gives them straight from the mouse, and `view3d.js` hands in the point where the pointer meets
  the floor or a wall, with the pixels a metre is there (`scaleOverride`). What a tool is about to do is in
  `editor.ghost`, which each view draws its own way. A new tool or magnet goes in `editor.js` and then works in
  both; give its preview a look in `view3d.js` (`updateEdit`) and `render.js` (`drawGhost`). Where things like
  to sit is `MOUNT` / `mountAt` in `scene.js`. What each tool's card says is `TOOL_HELP` in `app.js`.
- Traps met so far: a sloped roof is stair-steps on the grid, so anything lying on it must cover the upright step
  faces too; heat absorbed at a surface is split between the solid and the air at its face, never put at the
  centre of an insulating cell; a wall test must classify cell centres by side of the wall line, or slanted walls
  leak; never add non-object keys to `renderer.range`.

## Looking at changes

- Judge the page from full-size pictures of real states (`npm run shots`, or the same helpers pointed at the state
  in question), in all three views, with flat air and 3D air.
- Test the path a click takes: load examples through the Examples list, change settings through their controls,
  and let the page's own loop run (the thermostats run there, not in `sim.step`). `window.Lab` is the app;
  `Lab.frame(t)` is one turn of the main loop for a page whose own loop is not running.
- After interface changes, load every example in every view and colour layer once and read the console.
- Try a change to a tool with a real mouse in all three views: move, press, drag, release, double-click. A
  browser without a window can be driven over its DevTools port with `Input.dispatchMouseEvent` (the same
  way `tools/shots.mjs` opens the page).

## Publishing

- The site is `https://jamesccupps.github.io/Airflow-Lab/`: the project page from `site/`, the pictures from
  `docs/`, and the app itself under `app/`, put together by `.github/workflows/pages.yml` on every push to main
  that touches them. There is nothing to build.
- The version is in two places: `package.json` and the Guide's last line in `index.html` (`#appVersion`). Bump
  both, update the README and the roadmap, retake the pictures when the screens changed, commit, push, and wait
  for the Tests workflow: fifteen jobs, one per check file and machine, the slowest about half an hour. (A push
  that changes only writing, the page or the pictures does not start it.)
- A release is an annotated tag `vX.Y.Z` and a GitHub release titled `Airflow Lab X.Y.Z` with
  `Airflow-Lab.zip` attached under exactly that name (`git archive --format=zip --prefix=Airflow-Lab/ -o
  Airflow-Lab.zip vX.Y.Z`): the README and the page link to `releases/latest/download/Airflow-Lab.zip`.
- Keep the project page's SEO tags when editing it (title up to 60 characters, description up to 160, canonical,
  `og:*`, theme-color, image sizes) and its "More tools" section.
- three.js is updated by hand: replace the files in `lib/three` (with its LICENSE) from the same release, then
  look at every example in 3D.

## Style

Plain words in the page, the README and messages: short sentences, say what a control does and what a number
means, no jargon where a plain word will do. Commits are made as
`James <148652101+jamesccupps@users.noreply.github.com>`.
