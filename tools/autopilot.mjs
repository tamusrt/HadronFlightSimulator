// Scripted hop for tools/headless-hop.mjs (not part of the app): generates
// Assist-mode inputs to lift off, climb, translate to a target and land.

import { lowestFootHeight, mat3, quat } from '../src/physics/index.js';

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

export class Autopilot {
  /** target: pad (Y north, Z west) [m]; altitude: cruise height of the feet [m]. */
  constructor(fc, target = [15, 0], altitude = 6) {
    this.fc = fc;
    this.target = target;
    this.altitude = altitude;
    this.phase = 'IGNITE';
    this.timer = 0;
    this.done = false;
  }

  /** Returns a flight-computer input, or null when finished. */
  update(dt) {
    const fc = this.fc;
    const sim = fc.sim;
    const s = sim.state;
    const c = quat.dcm(s.q);
    const vPad = mat3.mulV(c, s.v);
    const h = lowestFootHeight(s, sim.vehicle);
    const g = sim.vehicle.params.gravity;
    this.timer += dt;

    // Horizontal position loop -> tilt request.
    const hold = (target) => {
      const err = [target[0] - s.r[1], target[1] - s.r[2]];
      let a = [0.35 * err[0] - 0.9 * vPad[1], 0.35 * err[1] - 0.9 * vPad[2]];
      const mag = Math.hypot(a[0], a[1]);
      if (mag > 1.2) a = [(a[0] * 1.2) / mag, (a[1] * 1.2) / mag];
      const tanMax = Math.tan((fc.cfg.maxTiltDeg * Math.PI) / 180);
      return [clamp(a[0] / (g * tanMax), -1, 1), clamp(a[1] / (g * tanMax), -1, 1)];
    };
    const input = (tilt, vzCmd) => ({ mode: 'assist', tilt, roll: 0, climb: 0, vzCmd });
    const start = this.start ?? (this.start = [s.r[1], s.r[2]]);
    const dist = Math.hypot(this.target[0] - s.r[1], this.target[1] - s.r[2]);
    const speed = Math.hypot(vPad[1], vPad[2]);

    switch (this.phase) {
      case 'IGNITE':
        if (!fc.engineOn) fc.ignite();
        if (this.timer > 1.0) this.next('ASCEND');
        return input([0, 0], 0);
      case 'ASCEND':
        if (h > this.altitude - 0.3) this.next('TRANSLATE');
        return input(hold(start), clamp(1.0 * (this.altitude - h), 0.5, 2.0));
      case 'TRANSLATE':
        if (dist < 0.4 && speed < 0.3) this.next('HOVER');
        return input(hold(this.target), clamp(1.0 * (this.altitude - h), -1, 1));
      case 'HOVER':
        if (this.timer > 2.0) this.next('DESCEND');
        return input(hold(this.target), clamp(1.0 * (this.altitude - h), -1, 1));
      case 'DESCEND':
        if (!fc.engineOn) this.next('LANDED');
        return input(hold(this.target), h > 2 ? -1.2 : -0.5);
      default:
        this.done = true;
        return null;
    }
  }

  next(phase) {
    this.phase = phase;
    this.timer = 0;
  }
}
