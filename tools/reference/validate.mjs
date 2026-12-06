// Compares the JS plant port against the flight-software C++ plant.
//   tools/reference/build.sh            (once; needs Eigen and Hadron-FSW)
//   npm run validate
// Runs the same closed-loop profile as harness.cpp through both and reports
// the largest difference in each state channel, for the nonlinear (servo)
// RCS model and the legacy first-order RCS model.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAIN, RCS_NY, RCS_NZ, RCS_PY, RCS_PZ, Simulator, defaultSimulatorConfig, defaultVehicleParams, mat3, quat, sub, scale } from '../../src/physics/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const harness = join(here, 'harness');
if (!existsSync(harness)) {
  console.error('Build the reference first: tools/reference/build.sh');
  process.exit(2);
}

// Keep in sync with profile() in harness.cpp.
function profile(t, s) {
  const u = [0, 0, 0, 0, 0];
  const up = mat3.mulV(quat.dcm(s.q), s.v)[0];
  let climb = 0;
  if (t < 4) climb = 2;
  else if (t < 7) climb = 0;
  else climb = s.r[0] > 2.5 ? -1.5 : -0.6;
  const touchdown = t > 10 && s.r[0] < 1.0;
  if (t >= 0.5 && !touchdown) u[MAIN] = (s.m * (9.81 + 1.5 * (climb - up))) / 2224.7;
  let ref = [0, 0, 0];
  if (t >= 2 && t < 4) ref = [0, 0.08, -0.05];
  else if (t >= 5 && t < 7) ref = [0, -0.08, 0.05];
  else if (t >= 7) {
    const vPad = mat3.mulV(quat.dcm(s.q), s.v);
    const lim = (x) => Math.min(Math.max(x, -0.1), 0.1);
    ref = [0, lim((0.6 * vPad[2]) / 9.81), lim((-0.6 * vPad[1]) / 9.81)];
  }
  const theta = quat.toDelta(s.q);
  const tau = sub(scale(sub(ref, theta), 80), scale(s.w, 50));
  const pos = (x) => (x > 0 ? x / 25 : 0);
  u[RCS_PY] = pos(-tau[2]) + pos(tau[0]) * 0.5;
  u[RCS_NY] = pos(tau[2]) + pos(tau[0]) * 0.5;
  u[RCS_PZ] = pos(tau[1]) + pos(-tau[0]) * 0.5;
  u[RCS_NZ] = pos(-tau[1]) + pos(-tau[0]) * 0.5;
  return u;
}

function runJs(nonlinear) {
  const p = defaultVehicleParams();
  p.nonlinearRcs = nonlinear;
  const c = defaultSimulatorConfig();
  c.wind.speedMph = 10;
  c.wind.directionDeg = 30;
  c.wind.elevationDeg = 5;
  c.wind.noiseStdMph = 0;
  const sim = new Simulator(p, c);
  const rows = [];
  const n = Math.round(24 / c.tickSec);
  for (let i = 0; i <= n; i++) {
    if (i % 25 === 0) {
      const s = sim.state;
      rows.push([sim.time, ...s.r, ...s.v, ...s.w, ...s.q, ...s.T, s.m, ...sim.footLoads, ...sim.valves.slice(1)]);
    }
    if (i % 5 === 0) sim.setThrottle(profile(sim.time, sim.state));
    sim.tick();
  }
  return rows;
}

const header = 't,rx,ry,rz,vx,vy,vz,wx,wy,wz,qw,qx,qy,qz,T0,T1,T2,T3,T4,m,f0,f1,f2,f3,a1,a2,a3,a4'.split(',');
const tolerance = { r: 1e-3, v: 1e-3, w: 1e-3, q: 1e-4, T: 0.05, m: 1e-4, f: 1.0, a: 0.01 };
let failed = false;
for (const nonlinear of [true, false]) {
  const t0 = performance.now();
  const js = runJs(nonlinear);
  const ms = performance.now() - t0;
  const ref = execFileSync(harness, [nonlinear ? '1' : '0'], { encoding: 'utf8' })
    .trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
  if (ref.length !== js.length) throw new Error(`row count ${ref.length} vs ${js.length}`);
  console.log(`\n${nonlinear ? 'Nonlinear servo RCS' : 'First-order RCS'}: ${js.length} samples over 24 s, JS ${ms.toFixed(0)} ms`);
  for (let c = 1; c < header.length; c++) {
    let worst = 0, at = 0;
    for (let i = 0; i < ref.length; i++) {
      const d = Math.abs(ref[i][c] - js[i][c]);
      if (d > worst) { worst = d; at = ref[i][0]; }
    }
    const tol = tolerance[header[c].replace(/[0-9xyzw]+$/, '')] ?? 1e-3;
    const ok = worst <= tol;
    failed ||= !ok;
    console.log(`  ${header[c].padEnd(3)} max |diff| ${worst.toExponential(2).padStart(9)} at t=${at.toFixed(2).padStart(5)}  ${ok ? 'ok' : 'FAIL (tol ' + tol + ')'}`);
  }
  const last = ref[ref.length - 1];
  console.log(`  final: r=(${last.slice(1, 4).map((v) => v.toFixed(3)).join(', ')}) m=${last[19].toFixed(3)} kg`);
}
process.exit(failed ? 1 : 0);
