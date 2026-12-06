// Port of Physics/Contact.cpp: rigid point-foot contact on the ground plane
// X = 0, projected Gauss-Seidel on impulses, Coulomb stick/slip with anchors.

import { add, cross, mat3, quat, scale, sub } from './math.js';
import { NUM_FEET } from './vehicle.js';

const CONVERGED_IMPULSE = 1e-12;
const STOPPED_SPEED = 1e-3;

export function makeContactState() {
  return {
    sliding: new Array(NUM_FEET).fill(false),
    active: new Array(NUM_FEET).fill(false),
    anchor: Array.from({ length: NUM_FEET }, () => [0, 0]),
    anchored: new Array(NUM_FEET).fill(false),
  };
}

/** Lowest foot height above the ground [m] (negative = below). */
export function lowestFootHeight(x, vehicle) {
  const mp = vehicle.massProperties(x.m);
  const c0 = mat3.row(quat.dcm(x.q), 0);
  let lowest = Infinity;
  for (const foot of vehicle.feet) {
    const lever = sub(foot, mp.cg);
    lowest = Math.min(lowest, x.r[0] + c0[0] * lever[0] + c0[1] * lever[1] + c0[2] * lever[2]);
  }
  return lowest;
}

const inv2 = (a, b, c, d) => {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det];
};

/** Resolve contact over a step of length dt.  Modifies x.v and x.w; returns per-foot normal forces. */
export function resolveContact(x, cs, dt, vehicle) {
  const p = vehicle.params;
  const normal = new Array(NUM_FEET).fill(0);
  const mp = vehicle.massProperties(x.m);
  const c = quat.dcm(x.q);

  const lever = [];
  const penetration = [];
  let any = false;
  for (let f = 0; f < NUM_FEET; f++) {
    lever[f] = mat3.mulV(c, sub(vehicle.feet[f], mp.cg)); // world axes
    penetration[f] = -(x.r[0] + lever[f][0]);
    cs.active[f] = penetration[f] > -p.contactTolerance;
    any = any || cs.active[f];
  }
  if (!any) {
    cs.sliding.fill(false);
    cs.anchored.fill(false);
    return normal;
  }

  const m = x.m;
  const iInvWorld = mat3.mul(mat3.mul(c, mp.inertiaInv), mat3.transpose(c));
  let vw = mat3.mulV(c, x.v);
  let ww = mat3.mulV(c, x.w);

  const k = [];
  const kTanInv = [];
  for (let f = 0; f < NUM_FEET; f++) {
    if (!cs.active[f]) continue;
    const rx = mat3.skew(lever[f]);
    k[f] = mat3.sub(mat3.scale(mat3.identity(), 1 / m), mat3.mul(mat3.mul(rx, iInvWorld), rx));
    kTanInv[f] = inv2(k[f][4], k[f][5], k[f][7], k[f][8]);
  }

  const impulse = Array.from({ length: NUM_FEET }, () => [0, 0, 0]);
  const mu = new Array(NUM_FEET).fill(0);
  const saturated = new Array(NUM_FEET).fill(false);
  const tangentTarget = Array.from({ length: NUM_FEET }, () => [0, 0]);

  for (let f = 0; f < NUM_FEET; f++) {
    if (!cs.active[f]) continue;
    const foot = [x.r[1] + lever[f][1], x.r[2] + lever[f][2]];
    if (!cs.anchored[f]) {
      cs.anchor[f] = foot;
      cs.anchored[f] = true;
    } else if (cs.sliding[f]) {
      const moved = Math.hypot(foot[0] - cs.anchor[f][0], foot[1] - cs.anchor[f][1]);
      cs.anchor[f] = foot;
      if (moved < STOPPED_SPEED * dt) cs.sliding[f] = false;
    }
    mu[f] = cs.sliding[f] ? p.footKineticFriction : p.footStaticFriction;
    tangentTarget[f] = [
      (-p.contactBaumgarte * (foot[0] - cs.anchor[f][0])) / dt,
      (-p.contactBaumgarte * (foot[1] - cs.anchor[f][1])) / dt,
    ];
  }

  for (let it = 0; it < p.contactIterations; it++) {
    let largest = 0;
    for (let f = 0; f < NUM_FEET; f++) {
      if (!cs.active[f]) continue;
      const ri = lever[f];
      const j = impulse[f];

      // Normal: no motion into the ground; ease out of penetration.
      let vi = add(vw, cross(ww, ri));
      const target = (p.contactBaumgarte * Math.max(penetration[f], 0)) / dt;
      const jn = Math.max(0, j[0] + (target - vi[0]) / k[f][0]);
      const dJn = [jn - j[0], 0, 0];
      vw = add(vw, scale(dJn, 1 / m));
      ww = add(ww, mat3.mulV(iInvWorld, cross(ri, dJn)));
      largest = Math.max(largest, Math.abs(dJn[0]));
      j[0] = jn;

      // Tangential: Coulomb cone around the normal impulse.
      vi = add(vw, cross(ww, ri));
      const ki = kTanInv[f];
      const ey = tangentTarget[f][0] - vi[1];
      const ez = tangentTarget[f][1] - vi[2];
      let jt = [j[1] + ki[0] * ey + ki[1] * ez, j[2] + ki[2] * ey + ki[3] * ez];
      const limit = mu[f] * jn;
      const mag = Math.hypot(jt[0], jt[1]);
      saturated[f] = mag > limit;
      if (saturated[f]) {
        const s = limit / Math.max(mag, Number.EPSILON);
        jt = [jt[0] * s, jt[1] * s];
      }
      const dJt = [0, jt[0] - j[1], jt[1] - j[2]];
      vw = add(vw, scale(dJt, 1 / m));
      ww = add(ww, mat3.mulV(iInvWorld, cross(ri, dJt)));
      largest = Math.max(largest, Math.abs(dJt[1]), Math.abs(dJt[2]));
      j[1] = jt[0];
      j[2] = jt[1];
    }
    if (largest < CONVERGED_IMPULSE) break;
  }

  x.v = mat3.mulTV(c, vw);
  x.w = mat3.mulTV(c, ww);
  for (let f = 0; f < NUM_FEET; f++) {
    if (cs.active[f]) {
      normal[f] = impulse[f][0] / dt;
      if (cs.sliding[f]) {
        cs.sliding[f] = saturated[f];
      } else {
        const slip = Math.hypot(x.r[1] + lever[f][1] - cs.anchor[f][0], x.r[2] + lever[f][2] - cs.anchor[f][1]);
        cs.sliding[f] = saturated[f] && slip > p.contactSlipTolerance;
      }
    } else {
      cs.sliding[f] = false;
      cs.anchored[f] = false;
    }
  }
  return normal;
}
