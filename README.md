# Hadron Flight Simulator

A browser flight simulator for the Hadron propulsive hopper. The physics is a
JavaScript port of the flight software's truth plant
(`Hadron-FSW/HadronFSW/Components/PlantModel/Physics`), checked against the C++
to about 1e-11. The vehicle is the Onshape model (`public/models/Hadron.glb`).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ (relative paths, host anywhere)
```

## Flying

Flight mode is picked in the top bar. The right-hand bar has the map, the
camera, the strip chart, the trajectory trail (off by default), Controls,
Settings, Help, About and Reset. Cameras: Chase (drag to orbit, scroll to
zoom), Ground observer, Onboard (leg camera), **Fixed FPV** (on top of the
vehicle, looking along body +Y tilted 20° down, turning with every rotation,
which pairs well with Acro), **Locked** (orbits and zooms like Chase, but the
orbit turns with the vehicle) and Overhead.

Engine and RCS sounds are synthesized in the browser (Web Audio); they start
after the first click or key press. Turn them off or set the volume in
Settings.

The keyboard only flies:

| Key | |
|---|---|
| `W` `S` | Pitch: lean toward / away from the camera |
| `A` `D` | Yaw: lean left / right of the camera |
| `Q` `E` | Roll counter-clockwise / clockwise (seen from above) |
| `Shift` `C` | Throttle up / down: climb rate in Assist, main-engine throttle in Angle, Acro and Direct |
| `Space` | Engine on / off |
| `Esc` | Pause (or close the help / settings card) |
| `Backspace` | Reset (revert the flight) |

Pitch, yaw and roll keys ramp in over about 0.15 s instead of jumping to full
deflection, and ramp back out three times faster.

**Rebinding.** In **Controls → Keyboard**, click a slot and press a key.
Every binding has two slots, and right-clicking a slot clears it. A key does
one thing only: binding it somewhere takes it off its old binding. *Cut
engine*, *Next flight mode* and *Next camera* can be bound too, but have no
key by default. Bindings use physical key positions, so they stay in place on
AZERTY and other layouts. The keymap is saved in localStorage.

## Phones and tablets

On a touch device the sim turns on touch controls (**Settings → Touch →
On-screen sticks**; you can also switch them on or off there by hand). The
HUD shrinks, and the right-hand bar moves into the **☰** menu.

- **Two floating thumbsticks.** A stick is centred wherever your thumb lands
  in its half of the screen and springs back when you let go. **Left thumb**:
  up/down is the climb rate in Assist, or the throttle rate in Angle, Acro and
  Direct; left/right is roll. **Right thumb**: tilt toward / right of the
  camera, the same as `W` `A` `S` `D`.
- **Buttons.** ENGINE (shows CUT while the engine is lit), CAM, II (pause),
  ↺ (reset), ⛶ (full screen; Android also locks landscape), ☰ (menu).
- **The middle strip** between the sticks stays with the camera: drag there to
  orbit, pinch to zoom (Chase, Locked).
- **TILT: steer with the phone.** Tilting the phone leans the vehicle, like
  the right stick: tip the top of the screen away from you to go forward, or
  drop the right edge to go right. The grip you hold when you turn it on is
  level. Tap **CENTER** to make your current grip level. It uses only the
  direction of gravity, not the compass, so it does not drift. It flies best
  in Assist or Angle. Full deflection is 25° of tilt by default; change
  *Tilt for full stick* in Settings. There are invert options if an axis
  feels backwards. The right stick still works on top of tilt.
- iOS asks for permission to use motion sensors the first time you tap TILT.
  Motion sensors need HTTPS. The GitHub Pages build is HTTPS, but a phone
  opening `npm run dev` over the LAN is not, so use `npm run build` with an
  HTTPS host, or a tunnel, to test tilt.
- On touch devices the renderer caps the pixel ratio at 1.5, because phones
  run at 3× and would otherwise draw far more pixels than they show.

## Maps

- **RELLIS** (default): the real test site, rebuilt from public data.
  Launch from the runway intersection at 30.637906, -96.481879; the landing
  target is 20 m north and 5 m east (shown on the HUD; the pad decals are off
  on this map). See [RELLIS](#rellis) below.
- **Race course**: a MultiGP-style course. Press `Space` on the pad to start
  a 3-2-1 countdown; the engine lights on GO and the race timer starts. Fly
  gate 1, gate 2, up the three-level ladder (bottom northbound, middle back
  southbound, top northbound), round the feather flag keeping it on your left,
  gate 3 and the finish gate, then land on the H pad. The next gate glows
  green, with a translucent panel in its opening, an arrow showing the pass
  direction and a beacon above it; the one after is amber and passed gates go
  grey. The race panel shows the time, the next gate and your best time
  (saved in localStorage); each gate pops a split. `Backspace` races again.

The course is MultiGP equipment scaled ×4 for Hadron: a 5" quad (~0.3 m) flies
5 ft gates, Hadron is 1.84 m across its feet, so gates are 6.1 m square, the
ladder is three of them stacked (19 m tall) and the flag is 10 m tall.
Touching a gate, the ladder or the flag (or anything solid at RELLIS) is a
crash: the hull and feet are checked against the same boxes the meshes are
built from. A pass counts when the CG goes through the opening in the right
direction, at least 0.5 m inside the frame.

`npm run race` flies the course with a waypoint bot in Assist mode (default
15° max tilt, 5 m/s) through the full stack. It finishes in about 60 s with
19 % propellant left, so a human pushing harder has room. At 25° and 8 m/s
the bot clips gate 2, so precision matters. `npm test` includes this run.

Maps live in `src/maps/`: a map is a target pad, obstacles, an optional
course and a `build()` that adds its scenery to the shared world.

### RELLIS

The site is about 2.8 km × 2.8 km (the bounding box 30.651106, -96.495100 to
30.626183, -96.466306), laid out in metres on a flat local tangent plane at
the launch point. At the edges, ~1.5 km out, positions are off by under half a metre.

- **Ground**: USDA NAIP aerial imagery (0.3–0.6 m) from the USGS ImageServer,
  in three layers: the whole site (~1.4 m/px), 1.2 km (~0.6 m/px) and 512 m
  around the launch point (~0.25 m/px). EOX Sentinel-2 cloudless was tried
  first, but at 10 m a runway is only a few pixels wide.
- **Buildings, tanks, the power line, lamp posts and ponds**: OpenStreetMap
  via Overpass. OSM rarely has heights here, so most come from
  `building:levels`, or else from the building type and footprint (a guess,
  usually within a few metres). Roof colours are sampled from the imagery.
  Power-pole height (24 m) and conductor layout are typical 138 kV values,
  not surveyed.
- **Trees**: found in the NAIP near-infrared band (vegetation index plus
  texture, which separates tree canopy from grass), then filled with trees
  on a jittered grid. Heights come from crown size, so they are estimates.
  That gives ~39,000 trees: rounded crowns with trunks and shadows within
  350 m, and simpler crowns beyond.

Buildings, tanks, the water tower, power poles and wires, lamp posts and
trees are all solid (`src/maps/airfieldData.js`). The About card
credits the data: NAIP is public domain; OSM data is © OpenStreetMap
contributors under the ODbL, so keep the credit if you share the sim.

To rebuild (for a different site, new imagery or updated OSM), edit the
bounding box and launch point at the top of `tools/site/build-airfield.py`
and run `python3 tools/site/build-airfield.py --refresh` (needs numpy and
Pillow). Downloads are cached in `tools/site/cache/`. It writes
`public/maps/airfield/*.jpg` and `src/maps/airfield/site.json`.
`node tools/headless-hop.mjs 1 --airfield` flies a hop there among the real
obstacles.

## Controllers

Open **Controls → Controllers** to set up a gamepad, flight stick, throttle quadrant
or pedals. Several devices can be used together, for example a stick plus a
separate throttle.

- **Devices.** Gamepads and most joysticks show up through the Gamepad API
  after you press a button on them. **Connect HID device…** (Chrome/Edge,
  https or localhost) adds anything else through WebHID. Axes and buttons are
  decoded from the device's HID report descriptor, so no per-device code is
  needed. Each device shows live axis bars and buttons. A device can appear
  under both APIs; bind whichever one behaves.
- **Binding.** Click **Bind** on a row, or **Bind all…** for a wizard, then
  move the control in the direction the prompt asks. The axis that moves
  furthest is bound, and it is marked inverted if it moved the other way.
  Analog triggers and buttons can also be bound to axes.
- **Tuning.** Each axis has invert, deadzone and expo. Mappings are saved in
  localStorage.
- **Defaults.** A standard-mapping gamepad gets a default layout the first
  time it connects: left stick tilts, right stick rolls and climbs, A toggles
  the engine, B cuts it, X changes mode, Y changes camera, Start pauses.
  Reset can be bound to a button too. **Defaults for device** makes a
  best guess for a flight stick: X/Y, twist and slider.

| Pilot axis | Effect |
|---|---|
| Pitch, yaw | **Camera-relative** (default): lean toward / right of the camera. **On body axes**: rotation about body +Y (pitch: the +Z/−Z thrusters) and body +Z (yaw: the −Y/+Y thrusters). In Direct mode these are torque requests, in Acro rate requests. In Assist and Angle they lean the vehicle the same way and the attitude loop holds it. |
| Roll | Twist right spins the vehicle clockwise seen from above (the ±Z pair). Twist left uses the ±Y pair. The 10° thruster skew is what makes roll possible. |
| Throttle (lever) | Main engine. In Angle, Acro and Direct it sets throttle whenever the lever moves, so the keyboard still works between moves. In Assist the lever sets the climb rate, and the centre detent holds altitude. |
| Climb / throttle rate | A spring-centred input: climb rate in Assist, throttle rate in Angle, Acro and Direct. |

The **Thruster preview** shows what the mapped stick would command in Direct
mode (allocation with the live CG and thruster geometry) and the main-engine
lever position.

- **Assist**: the stick sets tilt (attitude hold) and the climb input sets
  vertical speed. Altitude is held when you let go. Sink rate is limited near
  the ground, and the engine cuts at touchdown.
- **Angle**: the stick sets tilt with attitude hold, but the throttle is
  yours.
- **Acro**: the stick sets rotation rate, like an FPV drone's acro mode
  (60 °/s tilt and 30 °/s roll at full stick; roll is slow because only the
  10° thruster skew makes roll torque). Centred sticks hold the current
  attitude, not upright. The throttle is yours.
- **Direct**: no stabilization. The stick commands RCS torque.

The goal is to hop to the H pad (20 m north, 5 m east) and land. A landing is
graded on sink rate, drift, tilt and miss distance. Sink above 4 m/s fails
the legs, and any non-foot part touching the ground is a crash.

Two things the simulator makes obvious, because the plant models them:

- **The engine must cut at touchdown.** With thrust on and only one or two
  feet down, the thrust line sits about 0.9 m from the pivot foot. That gives
  roughly 1 kN·m of tipping moment against 25 N·m of RCS. Assist mode cuts the
  engine for you (setting: *Engine cut at touchdown*).
- **Hadron is open-loop unstable at full thrust.** The dry CG sits about 3 mm
  off the thrust line, which is about 5 N·m at full thrust. The flight
  computer's attitude loop has an integrator to trim it out.

## Layout

```
src/physics/        Port of PlantModel/Physics (no DOM, runs in Node)
  vehicle.js          VehicleParams + Vehicle (thrust maps, mass budget, mass-property table)
  dynamics.js         19-state 6DOF derivative and RK4
  contact.js          Projected Gauss-Seidel point-foot contact, Coulomb stick/slip with anchors
  servo.js, valve.js  Nonlinear RCS servo model and ActuatorManager ValveCalibration (float32 exact)
  environment.js      Wind, gust schedule, seeded RNG
  simulator.js        Integrator + Simulator tick loop (500 Hz)
src/sim/
  flightComputer.js   Pilot-assist controller and RCS allocation (100 Hz)
  mission.js          Liftoff / landing grading / crash and obstacle detection
  obstacles.js        Box / cylinder / prism / wire collision, grid-indexed (pure)
  race.js             Countdown, ordered checkpoints, splits, best time (pure)
src/render/          three.js scene, vehicle view, plumes, particles, cameras
src/maps/
  index.js            Map registry
  airfield.js         The real test airfield: imagery, buildings, trees, power line
  airfieldData.js     Airfield site.json -> trees, poles, wires, obstacles (pure)
  airfield/site.json  Generated by tools/site/build-airfield.py
  course.js           Gate / ladder / flag geometry: obstacles + checkpoints (pure)
  raceLayout.js       The race course layout (pure)
  raceCourse.js       Race course meshes and next-gate highlight
src/input/
  actions.js          Action list, keyboard axes, default keymap
  keyboard.js         Rebindable keymap: ramped axes, one-shot actions
  devices.js          Gamepad API + WebHID devices in one list
  hid.js              Generic HID joystick decoding from the report descriptor
  mapping.js          Bindings, curves, persistence, bind detection
  pilot.js            Keyboard + controller axes -> flight-computer input
  touch.js            On-screen thumbsticks and buttons (phones, tablets)
  gyro.js             Phone tilt (deviceorientation) -> pitch / yaw
src/ui/              HUD and the Controls card (controllers + keyboard)
src/audio/sound.js   Synthesized engine and RCS sounds
tools/reference/     C++ reference harness + validator
tools/headless-hop.mjs  Full-stack scripted hop in Node (npm run hop), with tools/autopilot.mjs
tools/test-input.mjs    Keyboard, controller, touch-stick and tilt tests (npm test)
tools/test-race.mjs     Race, collision and course tests (npm test)
tools/race-bot.mjs      Flies the race course headless (npm run race)
tools/test-airfield.mjs Airfield data, obstacles and clear pad tests (npm test)
tools/site/build-airfield.py  Downloads NAIP + OSM and builds the airfield map
public/maps/airfield/   Airfield ground imagery
```

## Fidelity

`src/physics` follows the C++ line for line and keeps its conventions. Body
x is the long axis with the origin at the engine mount. The pad frame is X up,
Y north, Z west. Quaternions are scalar-first, body→pad. Actuator order is
`[MAIN, +Y, -Y, +Z, -Z]`. The valve calibration runs in single precision via
`Math.fround`, so the quantized servo setpoints match bit for bit.

Validate against the flight software (this needs Eigen and a Hadron-FSW
checkout):

```bash
FSW=~/Documents/SRT/Hadron-FSW EIGEN=/usr/include/eigen3 tools/reference/build.sh
npm run validate
```

The validator flies a closed-loop hop (climb, translate, descend, land on the
legs) through both implementations, once with the servo RCS model and once
with the first-order RCS model. It reports the largest difference in every
state channel. The current result is ≤ 5e-11 in position, velocity, rate,
attitude, thrust and mass, and ≤ 4e-8 N in foot loads, which is the CSV print
precision. One exception: wind noise uses a different RNG than
`std::mt19937_64`, so the validator runs with noise off.

Additions on top of the plant. Each is off or neutral by default in
`Simulator`, and the app turns them on:

| | Why |
|---|---|
| `propellantLimits` | The FSW plant only floors total mass at 20 % of wet. The simulator cuts the engine when ox+fuel is burned and the RCS when GN2 runs out. |
| `disturbanceScale` | A multiplier on wind and gust wrenches. They are small at nominal values: about 0.3 N from a 10 mph wind. |
| `gustEpoch` | The gust schedule starts at ignition instead of t = 0. |
| Crash detection | The contact model has only the feet. `mission.js` treats hull points below ground, a tip-over or a sink above 4 m/s as a crash and freezes the sim. |

The flight computer is **not** the Hadron GNC/MPC. It is a small PD+I
attitude loop (PI rate loop in Acro) with a box-constrained least-squares RCS
allocation, using the live CG and thruster geometry. It also has a
vertical-speed loop on the main engine. It drives the plant only through `Simulator.setThrottle`, the same
interface PlantModel uses.

## Model placement

The Onshape assembly origin is 0.444 m below the GNC body origin along body
x. That offset lines the model's foot balls (x = −0.943) and RCS nozzles
(x = −0.856) up with the plant's feet (−0.499) and thrusters (−0.407). See
`MODEL_OFFSET_X` in `src/render/vehicleView.js`. The plume nozzle positions
come from the Hadron visualizer setup script. RCS plume directions are the
plant's thrust directions, reversed. The world mapping matches the
visualizer: pad (X, Y, Z) → three.js (Y, X, −Z).
