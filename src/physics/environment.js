// Port of Physics/Environment.cpp: wind and the discrete-gust schedule.

import { mat3, quat } from './math.js';
import { Units } from './vehicle.js';

export const defaultWind = () => ({
  speedMph: 10.0,
  directionDeg: 0.0, // in the pad (Y, Z) plane, from +Y (north) toward +Z (west)
  elevationDeg: 0.0, // from the horizontal plane toward up (+X)
  noiseStdMph: 1.5, // per-axis white noise added each evaluation
});

/** Wind velocity in the pad frame [m/s]; noise holds three N(0,1) samples. */
export function windVelocity(wind, noise) {
  const dir = wind.directionDeg * Units.DEG;
  const el = wind.elevationDeg * Units.DEG;
  const mean = [Math.sin(el), Math.cos(el) * Math.cos(dir), Math.cos(el) * Math.sin(dir)];
  return mean.map((m, i) => Units.MPH * (wind.speedMph * m + wind.noiseStdMph * noise[i]));
}

/** Aero correction from wind: the CFD derivatives applied to -C^T v_wind. */
export function windWrench(x, vehicle, windPad) {
  const dv = mat3.mulTV(quat.dcm(x.q), windPad).map((v) => -v);
  return { force: mat3.mulV(vehicle.params.aeroForce, dv), moment: mat3.mulV(vehicle.params.aeroMoment, dv) };
}

/** The piecewise gust schedule from disturbance_profile.m (body frame). */
export function defaultGusts() {
  return [
    { startSec: 3.5, endSec: 5.0, force: [1.2, -0.8, 0.0], moment: [0.3, -0.24, 0.2] },
    { startSec: 7.0, endSec: 8.4, force: [-1.0, 0.9, 0.0], moment: [-0.26, 0.22, -0.18] },
    { startSec: 10.5, endSec: 12.0, force: [0.8, 0.6, 0.0], moment: [0.2, 0.16, -0.14] },
  ];
}

/** Sum of the gusts active at time t. */
export function gustWrench(gusts, t) {
  const out = { force: [0, 0, 0], moment: [0, 0, 0] };
  for (const g of gusts) {
    if (t >= g.startSec && t < g.endSec) {
      for (let i = 0; i < 3; i++) {
        out.force[i] += g.force[i];
        out.moment[i] += g.moment[i];
      }
    }
  }
  return out;
}

/** Seeded standard-normal generator (mulberry32 and Box-Muller). */
export function makeNormalRng(seed = 42) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const r = Math.sqrt(-2 * Math.log(Math.max(uniform(), 1e-300)));
    const theta = 2 * Math.PI * uniform();
    spare = r * Math.sin(theta);
    return r * Math.cos(theta);
  };
}
