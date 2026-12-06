// Flies the race course headless in Assist mode with a simple waypoint
// follower, through the full stack (plant, flight computer, collisions, race
// timing). Checks the course is flyable on the propellant and reports the
// time.  `npm run race [maxTiltDeg] [vmax]`
import { Simulator, defaultSimulatorConfig, defaultVehicleParams, lowestFootHeight, mat3, quat } from '../src/physics/index.js';
import { FlightComputer } from '../src/sim/flightComputer.js';
import { Mission } from '../src/sim/mission.js';
import { Race, formatTime } from '../src/sim/race.js';
import { RACE_COURSE, RACE_LANDING } from '../src/maps/raceLayout.js';

const maxTilt = Number(process.argv[2] ?? 15);
const vmax = Number(process.argv[3] ?? 5);
const quiet = process.argv.includes('--quiet');

const cfg = defaultSimulatorConfig();
cfg.propellantLimits = true;
cfg.windEnabled = true;
cfg.wind.speedMph = 10;
const sim = new Simulator(defaultVehicleParams(), cfg);
const fc = new FlightComputer(sim);
fc.cfg.maxTiltDeg = maxTilt;
const mission = new Mission(sim, RACE_LANDING, RACE_COURSE.obstacles);
const race = new Race(RACE_COURSE);
const byId = new Map(RACE_COURSE.elements.map((e) => [e.id, e]));

// Waypoints [up (CG), north, west] from the checkpoints.
const wps = [];
let cruise = 2.5;
for (const cp of RACE_COURSE.checkpoints) {
  const e = byId.get(cp.element);
  const at = (s, lat = 0, alt = cruise) => [alt, cp.c[0] + cp.dir[0] * s - cp.dir[1] * lat, cp.c[1] + cp.dir[1] * s + cp.dir[0] * lat];
  if (e.kind === 'flag') {
    const d = [Math.cos(e.psi), Math.sin(e.psi)];
    const left = [-d[1], d[0]];
    const t = cp.turn;
    const pole = e.at;
    const pt = (fwd, lat) => [cruise, pole[0] + d[0] * fwd + left[0] * lat * t, pole[1] + d[1] * fwd + left[1] * lat * t];
    wps.push(pt(-2, -5), pt(6, -2), pt(6, 5), pt(-2, 6));
  } else {
    cruise = (cp.lo + cp.hi) / 2;
    wps.push(at(-7), at(0), at(5));
  }
}
wps.push([3, RACE_LANDING[0], RACE_LANDING[1]], [0, RACE_LANDING[0], RACE_LANDING[1]]);

let wp = 0;
const g = 9.80665;
fc.ignite();
race.arm(sim.time - 3); // skip the countdown: GO now
let input = { mode: 'assist', tilt: [0, 0], roll: 0, climb: 0 };
let finished = null;
const log = (...a) => quiet || console.log(...a);
for (let i = 0; i < 120 / cfg.tickSec; i++) {
  if (i % 5 === 0) {
    const s = sim.state;
    const c = quat.dcm(s.q);
    const v = mat3.mulV(c, s.v);
    const target = wps[Math.min(wp, wps.length - 1)];
    const dn = target[1] - s.r[1];
    const dw = target[2] - s.r[2];
    const dist = Math.hypot(dn, dw);
    const landing = wp >= wps.length - 1;
    const speed = Math.min(vmax, Math.sqrt(2 * 1.2 * Math.max(dist - 0.5, 0)), landing ? 2 : vmax);
    const vd = dist > 1e-6 ? [(dn / dist) * speed, (dw / dist) * speed] : [0, 0];
    const k = 0.9 / (g * Math.tan((maxTilt * Math.PI) / 180));
    let tilt = [(vd[0] - v[1]) * k * g * 0.6, (vd[1] - v[2]) * k * g * 0.6];
    const m = Math.hypot(...tilt);
    if (m > 1) tilt = tilt.map((x) => x / m);
    const climb = landing && dist < 1 ? -0.25 : Math.max(-1, Math.min(1, (target[0] - s.r[0]) * 0.8 / (target[0] > s.r[0] ? fc.cfg.maxClimb : fc.cfg.maxDescent)));
    input = { mode: 'assist', tilt, roll: 0, climb };
    sim.setThrottle(fc.update(input, 0.01));
    if (fc.event) { log(`t=${sim.time.toFixed(2)} FC: ${fc.event}`); fc.event = null; }
    if (!landing && Math.hypot(dn, dw, target[0] - s.r[0]) < 2.2) wp++;
    else if (landing && wp === wps.length - 2 && dist < 1) wp++;
  }
  sim.tick();
  for (const e of race.update(sim.time, sim.state.r)) {
    log(`t=${sim.time.toFixed(2)} RACE ${e.type} ${e.label ?? ''} ${e.split !== undefined ? formatTime(e.split) : ''}${e.time !== undefined ? formatTime(e.time) : ''}`);
    if (e.type === 'finish') finished = e.time;
  }
  if (mission.update()) { log(`t=${sim.time.toFixed(2)} CRASH ${mission.result.reason}`); break; }
  if (mission.message) { log(`t=${sim.time.toFixed(2)} MISSION ${mission.message.text}`); mission.message = null; }
  if (mission.state === 'LANDED' && finished !== null) break;
}
const s = sim.state;
console.log(`RESULT race=${race.state} time=${formatTime(finished)} gates=${race.next}/${RACE_COURSE.checkpoints.length} mission=${mission.state} prop=${(100 * sim.mainPropRemaining).toFixed(0)}% gn2=${(100 * sim.gn2Remaining).toFixed(0)}% at (${s.r[1].toFixed(1)}, ${s.r[2].toFixed(1)}) h=${lowestFootHeight(s, sim.vehicle).toFixed(2)} wp=${wp}/${wps.length}`);
process.exitCode = race.state === 'FINISHED' && mission.state === 'LANDED' ? 0 : 1;
