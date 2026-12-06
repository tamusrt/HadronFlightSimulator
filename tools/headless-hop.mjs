// Flies the demo-hop autopilot headless through the full stack (plant +
// flight computer + mission) and prints a trace.
//   node tools/headless-hop.mjs [disturbanceScale] [--airfield]
// --airfield flies to the airfield map's pad among its real obstacles.
import { Simulator, defaultSimulatorConfig, defaultVehicleParams, lowestFootHeight, mat3, quat } from '../src/physics/index.js';
import { FlightComputer } from '../src/sim/flightComputer.js';
import { Autopilot } from './autopilot.mjs';
import { Mission } from '../src/sim/mission.js';
import { readFileSync } from 'node:fs';
import { siteObstacles } from '../src/maps/airfieldData.js';

const cfg = defaultSimulatorConfig();
cfg.propellantLimits = true;
const airfield = process.argv.includes('--airfield');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
cfg.disturbanceScale = Number(args[0] ?? 1);
const sim = new Simulator(defaultVehicleParams(), cfg);
const fc = new FlightComputer(sim);
const target = airfield ? [20, -5] : [15, -4]; // airfield: keep in step with src/maps/airfield.js
const ap = new Autopilot(fc, target, 6);
const site = airfield ? JSON.parse(readFileSync(new URL('../src/maps/airfield/site.json', import.meta.url))) : null;
const mission = new Mission(sim, target, site ? siteObstacles(site) : []);
let input = null;
for (let i = 0; i < 60 / cfg.tickSec; i++) {
  if (i % 5 === 0) {
    input = ap.update(0.01) ?? { mode: 'assist', tilt: [0, 0], roll: 0, climb: 0 };
    sim.setThrottle(fc.update(input, 0.01));
    if (fc.event) { console.log(`t=${sim.time.toFixed(2)} FC: ${fc.event}`); fc.event = null; }
  }
  sim.tick();
  if (mission.update()) break;
  if (mission.message) { console.log(`t=${sim.time.toFixed(2)} MISSION: ${mission.message.text}`); mission.message = null; }
  if (i % 500 === 0) {
    const s = sim.state, c = quat.dcm(s.q);
    const tilt = Math.acos(Math.min(1, c[0])) * 180 / Math.PI;
    const vz = mat3.mulV(c, s.v)[0];
    console.log(`t=${sim.time.toFixed(1).padStart(4)} ${ap.phase.padEnd(9)} h=${lowestFootHeight(s, sim.vehicle).toFixed(2).padStart(6)} vz=${vz.toFixed(2).padStart(6)} N=${s.r[1].toFixed(2).padStart(6)} W=${s.r[2].toFixed(2).padStart(6)} tilt=${tilt.toFixed(1).padStart(5)} thr=${sim.throttle[0].toFixed(2)} rcs=${sim.throttle.slice(1).map(u => u.toFixed(2)).join(' ')} prop=${(100 * sim.mainPropRemaining).toFixed(0)}% gn2=${(100 * sim.gn2Remaining).toFixed(0)}%`);
  }
  if (ap.done && sim.time > 45) break;
}
console.log('RESULT', mission.state, JSON.stringify(mission.result, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v));
