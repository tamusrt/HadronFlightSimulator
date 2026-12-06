// Port of Physics/Dynamics.cpp: 19-state 6DOF rigid-body model and RK4.
//   state = { v: body velocity, w: body rate, q: body->pad, r: CG pad position,
//             T: actual actuator thrusts (actuator order), m: mass }

import { add, cross, mat3, quat, scale, sub } from './math.js';
import { NUM_ACTUATORS } from './vehicle.js';

export const zeroWrench = () => ({ force: [0, 0, 0], moment: [0, 0, 0] });

export function makeState() {
  return { v: [0, 0, 0], w: [0, 0, 0], q: [1, 0, 0, 0], r: [0, 0, 0], T: [0, 0, 0, 0, 0], m: 0 };
}

export function cloneState(x) {
  return { v: [...x.v], w: [...x.w], q: [...x.q], r: [...x.r], T: [...x.T], m: x.m };
}

const axpy = (a, h, b) => a.map((v, i) => v + h * b[i]);

/** x + h * dx, field by field. */
export function addScaled(x, h, dx) {
  return {
    v: axpy(x.v, h, dx.v),
    w: axpy(x.w, h, dx.w),
    q: axpy(x.q, h, dx.q),
    r: axpy(x.r, h, dx.r),
    T: axpy(x.T, h, dx.T),
    m: x.m + h * dx.m,
  };
}

/** State derivative under commanded thrusts uCmd [N] and an external body wrench. */
export function derivative(x, uCmd, vehicle, mp = vehicle.massProperties(x.m), external = zeroWrench()) {
  const p = vehicle.params;
  const c = quat.dcm(x.q);

  // Actuator lags and mass depletion, both linear in thrust.
  const T = new Array(NUM_ACTUATORS);
  let mdot = 0;
  let fThrust = [0, 0, 0];
  let mUnit = [0, 0, 0];
  for (let k = 0; k < NUM_ACTUATORS; k++) {
    T[k] = (uCmd[k] - x.T[k]) * vehicle.inverseTau[k];
    mdot -= vehicle.massFlowPerNewton[k] * x.T[k];
    fThrust = add(fThrust, scale(vehicle.dirs[k], x.T[k]));
    mUnit = add(mUnit, scale(vehicle.unitMoments[k], x.T[k]));
  }
  // Moment about the CG: moving the reference from the origin costs -cg x F.
  const mThrust = sub(mUnit, cross(mp.cg, fThrust));

  const force = add(add(mat3.mulV(p.aeroForce, x.v), fThrust), external.force);
  const moment = add(add(mat3.mulV(p.aeroMoment, x.v), mThrust), external.moment);

  // Gravity is (-g, 0, 0) in the pad frame: -g * (first row of C) in body.
  const gBody = scale(mat3.row(c, 0), -p.gravity);
  const v = add(add(scale(cross(x.w, x.v), -1), gBody), scale(force, 1 / x.m));
  const w = mat3.mulV(mp.inertiaInv, sub(moment, cross(x.w, mat3.mulV(mp.inertia, x.w))));

  const qq = quat.mult(x.q, [0, x.w[0], x.w[1], x.w[2]]);
  const kq = p.quatNormGain * (1 - (x.q[0] ** 2 + x.q[1] ** 2 + x.q[2] ** 2 + x.q[3] ** 2));
  const q = qq.map((val, i) => 0.5 * val + kq * x.q[i]);

  const r = mat3.mulV(c, x.v);
  return { v, w, q, r, T, m: mdot };
}

/** One classical RK4 step of the free dynamics, command and wrench held. */
export function rk4Step(x, uCmd, h, vehicle, external = zeroWrench()) {
  const d = (s) => derivative(s, uCmd, vehicle, vehicle.massProperties(s.m), external);
  const k1 = d(x);
  const k2 = d(addScaled(x, 0.5 * h, k1));
  const k3 = d(addScaled(x, 0.5 * h, k2));
  const k4 = d(addScaled(x, h, k3));
  const s = h / 6;
  const comb = (a, f) => a.map((v, i) => v + s * (k1[f][i] + 2 * k2[f][i] + 2 * k3[f][i] + k4[f][i]));
  return {
    v: comb(x.v, 'v'),
    w: comb(x.w, 'w'),
    q: comb(x.q, 'q'),
    r: comb(x.r, 'r'),
    T: comb(x.T, 'T'),
    m: x.m + s * (k1.m + 2 * k2.m + 2 * k3.m + k4.m),
  };
}
