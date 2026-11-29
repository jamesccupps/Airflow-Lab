# Airflow Lab: the roadmap

The goal is one complete building simulation: air, heat, weather, water, electricity, and the equipment that ties them together, with a clear interface and things that look like what they are. And, from there, a tool people plan real buildings with, not only a lab to try things in (see "From a lab to a tool").

Every piece gets the same treatment as what is built so far: real equations, real units, and a check against a known answer before it counts as done.

## Built and checked

- Drawing: walls, rooms, windows, doors; select, move, turn, duplicate, undo; feet and inches or metres
- Air and heat: wind, buoyancy, fans, vents, conduction through walls and glass, turbulence model
- Construction: twelve wall types and four glass types with real R-values
- Equipment: heater, cooler, fan, supply, exhaust, heat pump, air handler (single unit), thermostats
- Measuring: sensors with a live chart, room square feet and cubic feet, CFM, air changes, heat loss
- Electricity: estimated watts, amps and kWh per device and in total (estimates only, no circuits)
- Two views: floor plan and side view
- Fast-forward: hours of building time in seconds (air run briefly, then heat and moisture jump ahead with that air flow held)
- Humidity: moisture carried by the air, relative humidity and dew point, condensation and frost on cold surfaces, moisture from people and cooking, supply-air humidity
- Exhaust set in an outside wall pulls from the room and blows outdoors; a sealed room that is exhausted draws outdoor air in through its shell
- Sizes on the picture (every wall's length) and a measure tool
- Attic and roof weather (side view): snow that lies on the roof and insulates it, snowfall and rain, melting from underneath where the roof is warm, meltwater running down the true roof slope, refreezing into ice at cold eaves, water pooling behind the ice, runoff
- Vents (soffit, ridge, attic) as their own kind of opening
- Moving effects: warm and cool air leaving units, smoke, meltwater beads, drips, falling snow, rain with splashes
- Sun: rays traced across the picture; walls and roofs absorb it, glass passes its share to the floor inside, snow reflects most of it; roofs can lose heat to a clear night sky
- Weather that changes: a day-and-night cycle (temperature swing, sun crossing the sky) and recorded readings followed point by point
- Heat stored by floors, ceilings and furnishings (light, medium, heavy), so rooms warm and cool at a realistic pace
- Outdoor air that stays at the weather's temperature and humidity
- Ducts: runs drawn point to point from an air handler's supply side and return side, tees, registers and return grilles; round sizes picked by the program (0.08 in. of water per 100 ft) or set by hand; sheet metal or flex; dampers; filter; blower speed
- Duct air flow from a pressure balance: Darcy-Weisbach friction with the Colebrook factor, fitting losses, and the blower's curve; CFM, speed and pressure drop for every run, static pressure for the system
- Duct heat: return air mixed by flow, coil and blower heat, heat lost through the duct skin by insulation level, into the air the duct passes through or to the outdoors; moisture, smoke and CO2 ride along
- A return-side register placed outdoors works as a fresh-air intake; supply air sent to a room with no way back is pushed out through the walls and shown
- Thermostats in fast-forward allow for the heat floors and furnishings are still soaking up, so rooms settle on the set point without overshooting; a ducted unit can read any sensor
- A 3D view (the 3D button): a floor plan shown as rooms with standing walls, windows and doors cut in, equipment at its real height and ducts above the ceiling; a side view shown as the slice pushed back into the picture, with snow, ice and meltwater on the roof. Turn, slide and zoom it; click a thing for its settings. Drawn with three.js (in `lib/three`, MIT licence)
- 3D air for floor plans (Conditions, "Air moves: In 3D"): air that also moves up and down, on cells twice the flat size (8 in), floor to ceiling. Walls are faces that stop air and pass heat at their R-value, with their heat capacity; windows, doors and vents sit at their own heights; devices, thermostats, ducts with ceiling registers, wind, smoke and CO2 carry over; the ceiling loses heat by its insulation. The flat picture, the sensors and the floor of the 3D view show a slice at a chosen height; rooms report floor and ceiling temperatures
- One building, three views (layouts drawn from above): Floor plan, Side view and 3D show the same thing. The Side view is an upright cut along a dashed line in the floor plan (drag the line, or set it under Show); it shows the walls it crosses with their windows and doors at their heights, the far wall of each room, equipment, ducts above the ceiling, and the air in that plane (layered, with 3D air). Things can be picked there and dragged up and down
- Heights: every window, door, vent and device has a bottom (and top) above the floor that can be typed in or dragged in the Side view; the 3D view and 3D air use the same numbers. Registers can be set in the ceiling or the floor
- Sensors read the air where they are drawn: at their own height in 3D air, and from the cells they touch (not a wall beside them) in flat air
- Controls: dragging empty space moves the view; a device picked on the left can be placed in the floor plan, the Side view (at the height clicked) or 3D (on the floor); Erase works in all three; keys 1, 2, 3 switch views
- More things to place: baseboard heater, heated floor (its heat goes into the floor's store), wood stove (heat, and room air up the chimney that outdoor air replaces), ceiling fan (3D air and side view), dehumidifier and humidifier (on a humidity setting, with the water and its latent heat accounted for), and a general appliance
- Review of 2026-11-26: every example run in every view and colour layer with flat and 3D air; Save, Open and CSV tested; a still room's heat loss checked against a hand sum (the flat model lost 20% too little and now comes within 5%, by giving still air the mixing real room air has); the colour scale is set by the rooms' air so differences between rooms show
- Ceilings: every room of a floor plan loses heat up through its ceiling by its insulation (R-38, R-19, none, or a heated room above), with flat air as well as 3D air. With no roof drawn it goes to the outdoor temperature
- Roofs and attics on the building drawn from above (Conditions, "Roof"): gable, hip, shed or flat, with pitch, ridge direction and eaves. The roof follows the outline of the rooms. Each closed-in part has an attic with its own air temperature: heat in through the ceiling and from ducts, out through the roof deck, the end walls and the vents (flow from wind and from the attic being warmer than outdoors). A flat roof sits on the ceiling's insulation with no attic
- Weather on that roof: snow lying on it and insulating it, snowfall and rain, melting from underneath where the deck is warm and from above in sun or thaw, meltwater running down the slope, refreezing into ice over the cold eaves, pooling behind the ice, run-off; sun on each slope by how squarely it faces the sun; loss to a clear sky; a sun-baked bare roof sheds heat faster than the still-air film (more radiation, rising air)
- The roof in every view: in 3D as a roof with snow and ice on it (see-through, shown or hidden, under Show); in the Side view as the roof line, the attic in the colour of its temperature, the ceiling insulation to scale and the snow, ice and water to scale; in the floor plan as a dashed outline with what lies on the eaves. Click it for attic temperature, vent flow, heat flows, snow, ice and meltwater
- A sensor dragged above the ceiling in the Side view reads the attic; a duct can be set to run through the attic, which then gets the heat it loses
- 3D air, second round: humidity carried by the air, condensation and frost on cold glass and walls (shown on the floor plan), humidifier and dehumidifier; sun through glass onto the floor where the sun's height throws it, and onto the outside walls that face it; fast-forward (the air run briefly, then one long step of heat, moisture and tracers with that flow held, walls and floor stores solved along with the air)
- 3D air on the graphics card (`js/gpu3.js`, WebGL2): the work done on every cell (moving the velocity, the pressure solve, moving temperature, humidity, smoke and CO2) runs as shader passes; walls, stores, devices, ducts, condensation and the roof stay in JavaScript. Same equations as the processor solver, checked against it side by side: the same doorway flow, the same room temperature, flow within half a percent. About 4 times faster on the 8 in grid (6 ms a step against 25 to 45), and it makes a fine grid usable: 4 in cells, 246,000 of them, at about 32 ms a step. Chosen under Conditions ("Air moves: In 3D, fine" and "3D air runs on"); falls back to the processor where the browser cannot do it
- Looks in 3D (`js/models3d.js`, 2026-11-27): every kind of equipment is drawn as what it is, filling the same box the simulation gives it: a finned radiator, an air conditioner on a stand, a pedestal fan and a ceiling fan with blades that turn, supply and exhaust grilles with their duct stubs, a range with burners that glow (the smoke source), a server cabinet, a heat pump head, an air handler cabinet, a slatted register, a baseboard heater, heated-floor tubing, a wood stove with a flue to the ceiling, a dehumidifier, a humidifier with mist while it works, a refrigerator; people are figures. Things glow while they heat or cool and are greyed when switched off. Walls show what they are made of (siding or stucco outdoors and paint indoors for framed walls; brick, block, concrete and timber on both faces), windows have frames, roofs have shingles. Shadows are thrown by a key light that stands where the sun is while the sun is out; "Shadows (3D)" under Show turns them off
- Air in real 3D in the 3D view (`js/cloud3d.js`, 2026-11-27): with 3D air on, the air is drawn through the rooms as a see-through cloud, in the colours of the scale. It is clear where the air is like the rest of its room and shows where it is warmer or colder, smokier, damper, higher in CO2 or faster, so a plume over a radiator is a plume and the warm layer under a ceiling is a layer. "Air through the room" under Show turns it off. Seen from the side, the walls between the eye and the rooms turn to glass and clicks pass through them ("See through the near walls"). The 3D view says on screen when the air is flat (a slice layout, or "Air moves: Flat") and how to get 3D air. The radiator example is now a real room with 3D air and opens in the 3D view. With 3D air the floor of the 3D view shows the air at the floor (before, it was the air at the floor plan's slice height, painted on the ground)
- The attic as part of the 3D air (2026-11-27): with 3D air on, a roof's attic is no longer one temperature. The grid goes on above the ceiling, up to the ridge and two levels of outdoor air over it; the cells under the roof are attic air, a room of its own, and the wind blows over the roof. The ceiling is a real layer between room and attic (its insulation, with its own heat store), the highest attic cell of each column trades heat with the roof deck over it (the deck, snow, ice, melt and sun stay in the roof model, fed with the joules the air gives it), the upright ends of the attic are end walls, and the vents are real openings: low ones at the eaves and high ones at the ridge, their free area rounded to whole cell faces. Ducts that run through the attic give their heat to its air, a sensor above the ceiling reads the air where it sits, and the Side view and the 3D view show the attic air. Checked in Node: the joules handed to the decks arrive, a sealed attic settles within about half a degree of the one-temperature model, and vents carry air and cool it. "Attic air" under the roof's settings puts it back to one temperature (fewer cells)
- All the examples but one empty side view are now real buildings: the kitchen (smoke through a low and a high opening), sun through a window, the snow house and the bare attic duct all run with 3D air and open in the 3D view. The old slice ice dam is kept only for the physics checks
- The Side view draws the same things standing up (`js/elevation.js`, 2026-11-27): each kind from the front, the back or side on, by which way it is turned to the cut, with blades that turn, fire that flickers, mist, the colour of heating or cooling, and flues, duct stubs, fan rods and stands reaching the ceiling or the floor. The floor plan already drew each kind from above
- Working in every view (2026-11-27): the 3D view is a place to build, like the floor plan. With a tool picked, a see-through preview shows what a click will make; walls, rooms, windows, doors, vents, ducts and the tape measure work on the floor and walls of the 3D picture, by the same code as the floor plan (`js/editor.js`, handed the point where the pointer meets the floor or a wall). With Select, a thing slides over the floor as it is dragged, a window or door along its wall; the white ball turns it and the blue arrow (or Alt-drag) raises and lowers it; a wall or a duct moves once it is picked; dragging anything else turns the view. The Side view shows a preview while placing and outlines what the pointer is on. Things that belong on a wall click onto the wall they are pointed at, facing the room, in all three views and while they are dragged (`MOUNT` and `mountAt` in `js/scene.js`): a heat pump head and a baseboard flat against it, a supply or exhaust grille set into it, a radiator or a range when one is near. A card at the top right of the picture says what the picked tool makes and how to use it, and an air handler or a lone register has a button that starts its duct
- Ducts where ducts go (2026-11-27): a new duct runs in the ceiling over the rooms, or in the attic when the building has one; "in the open" hangs it in the room, as in a warehouse (the heat it loses goes to the rooms either way; the picture differs). Without a roof drawn, the 3D view shows the ceiling as a clear sheet, with the ducts above it
- Everyday things by name (2026-11-27): the list on the left is what a home or a shop has, by the names people use, in groups that fold: radiator, space heater, electric and hot-water baseboard, heated floor, wood stove, fireplace; heat pump, window and portable air conditioner; air handler, duct, register; ceiling fan, fan, bath fan, range hood, wall exhaust, supply; shower, humidifier, dehumidifier; person, range, refrigerator, dryer, television, computer, ceiling light, water heater, server rack. Each named thing is one of the plain kinds with its own size, settings, height and looks (`NAMED` in `js/scene.js`; the device keeps the plain kind and carries its name in `as`): a bath fan is an exhaust in the ceiling, a range hood an exhaust on the wall over the range, a shower a source of steam, a dryer a heat source that sends room air outdoors. Each has its shape in 3D, its drawing in the Side view and its picture in the floor plan, goes where a real one goes (on its wall, in the ceiling), and comes with real numbers (80 CFM, 300 CFM, 8,000 BTU/h, 550 BTU/h per foot). Example "A small home with the everyday things"
- Fans set through a wall (2026-11-27): a window fan (600 CFM, in a window or an outside wall) and a through-wall fan between two rooms (150 CFM). Each has its own hole through the wall it sits in, at its own height, and moves its rated air through it in flat air and in 3D air alike (`throughOpenings` in `js/scene.js`); switched off, the hole stays a hole. Also by name: a whole-house fan, a washing machine, a dishwasher
- A heat pump head hung flat on a wall (2026-11-28, fixed in 0.2.1): in 3D air its cells had the wall behind them and set air speeds in front and below, so they sent out air they never got; that air, with its heat and moisture, came from nowhere, the room dried out and the unit ran flat out. Cells boxed in like that now get a face back to draw through (above, as a head draws in at its top, or at the side). Found by the first check against a real home; check group D9
- Air leaks and the floor (2026-11-28): **Air leaks** under Conditions, from airtight to very leaky, sized the way a blower-door test sizes a building (3, 7, 12 or 20 air changes an hour at 50 Pa). The outdoor air that really passes follows from the weather (the LBL model: more when it is colder or windier outdoors, about a twentieth of the blower-door number on a winter day), and it is traded with the room air in the cells along the outside walls, carrying heat, moisture, CO2 and smoke. **Under the floor**: a heated room (nothing lost, as before), a crawl space with or without floor insulation, an unheated basement, or a slab on the ground, which loses its heat around its edge (so much per foot of outside wall, from the floor within a metre of those walls). In flat air and 3D air, at any speed; a room's panel and the totals show what goes each way. Both off by default, so older layouts run as they did (`LEAKS`, `FLOORS`, `shellLosses` in `js/scene.js`; check groups 35 and 36). The same round gave fast-forward in flat air the per-room correction the 3D solver had: without it a whole room drifting together (drying out through its leaks, cooling back down) lagged far behind in long steps: the dehumidifier check's room read 22.4 C six hours on with 120 s steps and 20.8 C with 20 s steps, where it now reads 20.6 C with either
- What is in the rooms, and heat pumps at part load (2026-11-28, from the second check against a real home): three things the hour-by-hour comparison showed were wrong.
  - **Rooms held their air far too loosely.** The heat stored by a room was tied to its air through one floor's worth of surface (3D air) or two (flat air), so when the heating stopped the air fell 8 °F in five minutes. A room now shows its air 5.5 m2 of surface for every m2 of floor: the floor and the furnishings on it, the ceiling, and the wall linings (ISO 13790 takes 4.5 for the room's own surfaces; furnishings add about one), each through a still-air film. In 3D air the floor and furnishings sit in the air at the floor, the ceiling in the air under it, and the wall linings at every level (`STORE_AREA` in `js/scene.js`). A 1000 W heater stopping in a 22 m2 room now costs the air 1 K
  - **Humidity moved in minutes.** Wood, plaster, fabric and paper take up water vapour when the air turns damp and give it back when it dries. Each room now has that store: 6 g of water for every m2 of floor and 1 %RH (about fifteen times what the room's air holds), traded at a rate that fills half of it in eight hours, in balance with the relative humidity at the materials' own temperature, with the heat of taking vapour up going into the heat store. In the plain step and in fast-forward, flat air and 3D air; the totals show "Water held by furnishings" (`SOAK`, `soakStep`, `soakLong`). The setting is now "Rooms hold heat and moisture like"; "Nothing" gives bare air as before
  - **A heat pump got more and more efficient as its load fell.** Asked for less than 30% of its size a unit now runs on and off and uses more electricity for the same heat: a quarter off its efficiency as the load nears nothing, the rating standards' rule (AHRI 210/240, `S.heatPumpPower`). Its "Doing" line says "on and off"
  - Check groups 37 (flat), 38 (3D) and D10. Limits: the store is one lump per cell (no slow deep layer behind a quick surface layer, so a room with heavy walls answers the same in the first minutes as a light one); the moisture figure is one number for every building; the on-and-off rule is the standard one, and field studies of ductless units find them doing worse than it says in mild weather
- Twenty-seven groups of physics checks for the flat model (`node test/physics.test.js`), eleven for 3D air and heights (`node test/physics3d.test.js`), ten for the things you can place (`node test/devices.test.js`) and ten for ceilings, roofs and attics (`node test/roof.test.js`): energy, heat through a wall, airtight slanted walls, the textbook two-way flow through an open doorway, an attic's temperature against a hand balance, the roof's heat and water books. The graphics-card solver is checked in the page, against the processor solver (`test/gpu.browser.js`, run from the browser console: it cannot run in Node)

## To build

### 0. Views and controls: what is left
Done on 11-26 (see "Built and checked"): Floor plan, Side view and 3D are three views of one building for layouts drawn from above; heights can be set; sensors read where they are drawn; dragging empty space moves the view; devices can be placed in any view; roofs, attics, snow and sun are in the building drawn from above, so a house with a roof is an ordinary layout with all three views (examples "House under snow" and "Summer sun on the roof").
- **Layouts drawn as a side-view slice** can still be drawn (the empty "Side view" example) and still have no floor plan; in 3D their air is one flat sheet. No example uses one any more (2026-11-27). With flat air they show air moving inside an attic, which the building drawn from above shows only with 3D air.
- **Side view:** let window and door tops and bottoms be dragged separately.
- **Controls:** walls, windows and ducts cannot be drawn in the Side view (they can in the floor plan and in 3D); a wall's ends and a duct's ends can be dragged only in the floor plan; a window's top and bottom cannot be dragged apart.
- **Sensors:** more than eight on the chart; a clearer mark of which sensor is which across the views.

### 1. Engine work the rest depends on
- **Sun, the rest:** shade from the eaves on the windows below them, one part of a roof shading another, trees and neighbours, sun position from date and latitude, cloud cover
- **Loading recorded weather from a file** in the app (today it is read from the layout file)
- **Cooling coils that dry the air:** air conditioners and heat pumps removing moisture; humidifier and dehumidifier

### 1b. Check it against a real home
- Draw a real home (rooms, walls, windows, equipment)
- Feed it outdoor readings recorded there
- Compare what it predicts for each room with what the room sensors recorded
- Use the differences to find what is really going on (leaks, weak insulation, sun, equipment) and what the model is missing
- First try (2026-11-28): a six-room home with one heat pump head and a sensor in every room, on a steady night. The model puts the rooms in the right order (the room with the head warmest, the room two openings away coldest) and within 2 to 3 °F of most sensors. It needs far less heat than the real heat pump gave, because two things the real building has are missing here: **air leaking in and out** (the home's own CO2 and humidity readings say about 0.5 to 0.9 air changes an hour) and **heat lost through the floor**. Those two come first now
- Built the same day: air leaks and what is under the floor (see "Built and checked"). With leaks, a crawl space and its bath fan running, the same home needs about what its heat pump is estimated to have given (its power is not metered by itself)
- Second try the same day, hour by hour over a recorded day and night by night over nine days (26 to 61 °F outdoors): CO2 in the bedroom fits a very leaky building on all nights; the heat pump's electricity fits the cold nights and is too low on mild ones; rooms off by 1.4 to 2.4 °F (one room 5 °F). It called for the three fixes above (what is in the rooms; heat pumps at part load). Still open from it: the indoor air there holds 8 to 9 g of water per kg whatever the outdoor air holds, which at the measured leak rate takes far more water than people give off (humidifiers, or incoming air that is not straight outdoor air); and the recordings hold no clear case of the heating stopping, so the new tie between air and room is checked against hand sums, not yet against a real room
- What the app still lacks for such a check: a ceiling under an unheated room, windows open part-way, a field that grows with the building (the wind squeezes past a big building in today's field), people asleep (less heat and CO2)
- Air leaks, further: in at the bottom and out at the top in winter (the stack effect as moving air, with the cold draught along the floor), the windward side leaking in and the lee side out, leaks into the attic, and a blower-door number typed in
- Recorded room readings beside the model's on the sensor chart (a CSV of time and temperature for each sensor), and the difference as a number

### 2. Roof, attic and weather: what is left
- The attic's air, further (it moves and is part of the 3D air since 2026-11-27): air leaks from the house into the attic and frost on the underside of the deck; vents of their true free area (today whole cell faces, so a small attic is vented a little too well); the roof's slope as a real slanted surface (today steps, with the deck's heat through the top of each column); with flat air the attic is still one temperature
- Roofs drawn by hand: dormers, valleys between wings at different heights, a different roof on each part of a building, cathedral ceilings (insulation along the roof line), more than one storey
- Roofing other than dark shingles (metal, light colours), and snow sliding off steep or metal roofs
- Wind moving snow around: drifts, bare patches
- Gutters and downspouts: where the meltwater goes, and ice in them; icicles
- Water that gets under the shingles behind an ice dam and into the ceiling
- What is under the floor, drawn as what it is (asked 2026-11-28: "slab on grade, basements, crawl spaces, all that"): a basement or a crawl space as a space of its own with its walls in the ground, its vents, its own temperature and humidity, and the ground around and under it holding heat through the seasons; a slab with its edge and under-slab insulation chosen; today each is one setting that takes the space below to sit part of the way to the outdoor temperature

### 3. Ducts and air systems: what is left
- Duct leakage (supply leaks lost to the attic, return leaks drawing attic air in; ducts can already run through the attic and lose heat to it)
- Shut doors that still pass some air (door undercuts), and room pressure pushing back on the registers
- Zones: dampers that open and close on their own thermostats
- Energy recovery ventilator; an outdoor intake hood drawn as one
- Rectangular ducts; a blower that cycles on and off, or changes speed by itself
- A bath fan, range hood or dryer with a duct that is drawn (today each sends its air straight outdoors)

### 4. More things to place: what is left
- A whole-house fan, an energy recovery ventilator, a gas furnace with its flue, a boiler (with item 5); a washer, a dishwasher, a bathtub; a thermostat on the wall as its own thing
- A household fan in flat air is counted over the whole room height (a pedestal fan reads about 9,600 CFM); with 3D air it is its own size
- Furniture, counters and beds that block air and hold heat
- A ceiling fan's stirring in the flat model
- A layout drawn as a side-view slice still draws its things with the floor plan's top-down icons (the Side view of a building and 3D draw them as the real objects since 2026-11-27)

### 4b. Air quality (asked 2026-11-27: "everything you would need to simulate indoor and outdoor air conditions")
- Particles (PM2.5 and PM10) as their own thing in the air, apart from the smoke shown today: sources (cooking, candles, a fire, smoking, dust), settling and sticking to surfaces, and outdoor particles coming in with outdoor air
- Air purifiers by their clean-air delivery rate (CADR), and the air handler's filter by its MERV rating taking particles out of the air that passes it; a range hood's capture of what the range gives off
- Gases: CO2 is there; add VOCs (paint, cleaning, new furniture), carbon monoxide from a flue that spills, radon from the ground
- Outdoor air quality as part of the weather (a smoky day, pollen, ozone), and what gets indoors through leaks, windows and fans
- An air-quality reading per room and on sensors, on the usual scale (AQI), next to temperature and humidity
- Mould risk from the humidity and surface temperatures already worked out

### 4c. Weather physics (asked 2026-11-27)
- The sun's place from the date, the time and the latitude; clouds; the sun's heat split into direct and scattered
- Wind that shifts and gusts, and its push on each face of the building by which way it blows (pressure coefficients), so leaks and vents follow the wind
- The stack effect up the height of a building; outdoor temperature and humidity through a day and a season
- Rain wetting walls and roofs and drying off again; frost and dew outdoors; fog
- Weather read from recorded files (TMY, EPW) and from live observations for a place
- Air pressure and altitude

### 5. Water
- Weather water on the building (part of item 2)
- Hydronic heating and plumbing: pipes, pumps, radiators, flow and pressure
- Free water: tanks, leaks, flooding

### 6. Electrical simulation
- Panel, circuits and breakers
- Wire sizes, voltage drop, loads and overloads
- Tied to the equipment already in the layout

### 7. 3D: what is left
- More than one storey; walls, windows and ducts drawn in the 3D view itself
- In 3D air: condensation on the ceiling and floor (today walls, windows and doors), cooling coils that dry the air, shut-door undercuts, wind that changes direction during a run
- The graphics-card solver, further: the long steps of fast-forward still run on the processor (about half a second each on the fine grid); cells of 2 in; a bigger field than 128 by 80 units; the flat model on the graphics card; a pressure solve that needs fewer sweeps (multigrid)
- The pressure solve on the graphics card works harder for an attic that is vented through a few small openings (it reaches its sweep limit in the first seconds of a run, then settles): another reason for a multigrid solve
- The cloud, further: its sheets can show as faint layers at glancing angles (a ray-marched volume would not); it does not show for flat air; a control for how thick it is
- Better looks, further: furniture (it does not exist as a thing to place yet); floor and ceiling finishes; finer models made in Blender and loaded; an appliance that can be a television, a computer or lights and not only a refrigerator; equipment in a slice layout that knows which way is up when it is turned; a cut-away slice you can drag through the building; snow with thickness at the eaves, icicles; shade from the eaves and the real ceiling in the shadows (today the rooms are lit as if the roof were glass)

### 8. Game
- Challenges with a goal and a budget, scored on comfort, energy and cost
- Built from the same pieces as the sandbox

### 9. From a lab to a tool (asked 2026-11-28)
The same engine, used to plan a real building instead of to try things out.
- **Start from a blueprint:** put a floor plan (a picture or a PDF page) under the grid, set its scale by clicking two points a known distance apart, and trace walls, windows and doors over it; later, find the walls in the picture by itself. Read plans drawn elsewhere (DXF, SVG, Sweet Home 3D) straight in
- **Draw a blueprint here:** type a wall's length and a room's size, name the rooms, dimension lines that stay with the walls, wall and window schedules, more than one storey, a field as large as the building needs (today 42 ft 8 in by 26 ft 8 in on the 4 in grid), and print or save the drawing to scale
- **Use it for planning:** a heat-loss and heat-gain report room by room for a design day (what a Manual J gives), equipment sized from it, two versions of a building side by side (before and after insulation, this heat pump or that one, here or there), a year or a season from recorded weather with energy and cost, and a report to print or hand to someone
- **Check a real building:** recorded room readings beside the model's on the sensor chart, and the settings that make the two agree found by the program (how leaky, how well insulated)
- **Industrial and commercial buildings:** warehouses and shops with high ceilings, dock doors and big doors that open, unit heaters, make-up air units, destratification fans, dust collection and fume hoods, process heat and cooling loads, kitchens, server rooms with hot and cold aisles, clean rooms held at a pressure, rooftop units and VAV boxes with their controls
- **A cleaner, quicker interface:** fewer panels at once, a start screen (new from a size, from a blueprint, from an example), settings where the thing is, undo for everything, touch and small screens
- Projects saved with a name, notes and versions; files others can open

### Ongoing
- More realistic graphics and a cleaner interface with every round
- Known limits to keep in view: the flat model's fine grid (5 cm cells) can only use a quarter of the still-air mixing, so it under-counts heat loss from still rooms by about 12%; in 3D air a room comes out 8 to 24% larger than drawn because its walls have no thickness; tooltips and the guide have not been re-read line by line since 3D arrived; with flat air a building's attic is one temperature (no air moving inside it); eaves do not shade the windows; the graphics-card solver works in single precision, so its flow adds up to about 6e-5 m/s on a face and no better (the processor solver: 4e-5); in 3D air, fast-forward mixes the air a little more than ordinary steps (during a fast warm-up the room reads about 1 C cooler) and a thermostat's reading wobbles by about 0.3 C from one long step to the next; flat-air rooms lost nothing through their ceilings before 2026-11-26 and now do, so older layouts need a little more heat than they did

## Suggested order

0. Done 2026-11-28: the first check against a real home (item 1b), and what it called for: air leaks and the floor; then a second, hour by hour, and what that called for: what is in the rooms (heat and moisture) and heat pumps at part load
1. Done: fast-forward, humidity, attic, snow and ice dams, sun, changing weather, heat storage, ducts, the 3D view, 3D air (with humidity, sun and fast-forward), one building in three views, roofs and attics on it, 3D air on the graphics card with a fine grid
2. More things to place, and the rest of the duct list (items 4 and 3)
3. Hydronic water, then electrical (items 5 and 6)
4. The rest of the roof and 3D lists (items 2 and 7)
5. Challenges (item 8)
6. From a lab to a tool (item 9), starting with a blueprint under the grid and typed sizes, then the room-by-room report
