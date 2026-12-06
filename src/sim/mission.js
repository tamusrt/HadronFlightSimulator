// Flight bookkeeping: liftoff, touchdown evaluation, crash detection.
// The plant's contact model is only the four feet, so anything else on the
// vehicle reaching the ground, or any part of it hitting a map obstacle
// (gate, flag, container), is treated as a crash here.

import { lowestFootHeight, mat3, quat } from '../physics/index.js';
import { hitObstacle, prepareObstacles } from './obstacles.js';

// Points on the vehicle (body frame, metres) that must stay above ground:
// top of the tanks, a ring at the brackets and the RCS nozzles.
export const HULL = (() => {
  const pts = [[1.05, 0, 0]];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    pts.push([1.0, 0.42 * Math.cos(a), 0.42 * Math.sin(a)]);
    pts.push([0.45, 0.88 * Math.cos(a), 0.88 * Math.sin(a)]);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    pts.push([-0.42, 0.86 * Math.cos(a), 0.86 * Math.sin(a)]);
  }
  return pts;
})();

export const LIMITS = {
  crashSink: 4.0, // [m/s] legs fail
  hardSink: 2.0,
  hardDrift: 1.0, // [m/s]
  hardTiltDeg: 10,
  tipTiltDeg: 50,
  padRadius: 2.0, // landing pad, for "on target"
};

export class Mission {
  constructor(sim, target = [15, 0], obstacles = []) {
    this.sim = sim;
    this.target = target;
    this.obstacles = obstacles.grid ? obstacles : prepareObstacles(obstacles); // maps may index theirs once
    // Hull plus feet: everything that can touch scenery.
    this.points = [...HULL, ...sim.vehicle.feet];
    this.padPoints = this.points.map(() => [0, 0, 0]);
    this.reset();
  }

  reset() {
    this.state = 'PAD'; // PAD, FLIGHT, LANDED, CRASHED
    this.liftoffTime = null;
    this.maxAltitude = 0;
    this.result = null;
    this.message = null;
    this.prev = null;
  }

  /** Call every tick (cheap). Returns true when the sim should freeze. */
  update() {
    const sim = this.sim;
    const s = sim.state;
    const c = quat.dcm(s.q);
    const mp = sim.vehicle.massProperties(s.m);
    const h = lowestFootHeight(s, sim.vehicle);
    const vPad = mat3.mulV(c, s.v);
    const tilt = (Math.acos(Math.min(1, Math.max(-1, c[0]))) * 180) / Math.PI;

    if (this.state === 'CRASHED') return true;

    // Hull strike: any non-foot point under the ground.
    for (const p of HULL) {
      const x = s.r[0] + mat3.row(c, 0).reduce((acc, ci, i) => acc + ci * (p[i] - mp.cg[i]), 0);
      if (x < -0.01) return this.crash('HULL STRIKE', vPad, tilt);
    }
    if (this.obstacles.length) {
      this.points.forEach((p, k) => {
        const out = this.padPoints[k];
        const lever = [p[0] - mp.cg[0], p[1] - mp.cg[1], p[2] - mp.cg[2]];
        for (let i = 0; i < 3; i++) out[i] = s.r[i] + c[3 * i] * lever[0] + c[3 * i + 1] * lever[1] + c[3 * i + 2] * lever[2];
      });
      const hit = hitObstacle(this.obstacles, this.padPoints, s.r, 1.6);
      if (hit) return this.crash(`HIT ${hit.name ?? 'OBSTACLE'}`, vPad, tilt);
    }
    if (tilt > LIMITS.tipTiltDeg && sim.footLoads.some((f) => f > 0)) return this.crash('TIPPED OVER', vPad, tilt);

    if (this.state === 'PAD' || this.state === 'LANDED') {
      if (h > 0.15) {
        this.state = 'FLIGHT';
        this.liftoffTime ??= sim.time;
        this.maxAltitude = Math.max(this.maxAltitude, h);
        this.result = null;
        this.message = { text: 'LIFTOFF', kind: 'info' };
      }
    } else if (this.state === 'FLIGHT') {
      this.maxAltitude = Math.max(this.maxAltitude, h);
      if (sim.footLoads.some((f) => f > 1)) {
        // First contact: grade on the velocity just before the impulse.
        const vel = this.prev ?? vPad;
        const sink = Math.max(0, -vel[0]);
        const drift = Math.hypot(vel[1], vel[2]);
        if (sink > LIMITS.crashSink) return this.crash(`LEGS FAILED — ${sink.toFixed(1)} m/s`, vel, tilt);
        const miss = Math.hypot(s.r[1] - this.target[0], s.r[2] - this.target[1]);
        let grade = 'GOOD LANDING';
        if (sink > LIMITS.hardSink || drift > LIMITS.hardDrift || tilt > LIMITS.hardTiltDeg) grade = 'HARD LANDING';
        else if (sink < 0.8 && drift < 0.3 && tilt < 3 && miss < LIMITS.padRadius) grade = 'PERFECT LANDING';
        this.state = 'LANDED';
        this.result = { grade, sink, drift, tilt, miss, onTarget: miss < LIMITS.padRadius, time: sim.time - (this.liftoffTime ?? 0) };
        this.message = { text: grade, kind: grade === 'HARD LANDING' ? 'warn' : 'good' };
      }
    }
    this.prev = vPad;
    return false;
  }

  crash(reason, vel, tilt) {
    this.state = 'CRASHED';
    this.result = { grade: 'CRASH', reason, sink: Math.max(0, -vel[0]), drift: Math.hypot(vel[1], vel[2]), tilt };
    this.message = { text: `CRASH — ${reason}`, kind: 'bad' };
    return true;
  }
}

