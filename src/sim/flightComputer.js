// Pilot-assist flight computer.  Not the Hadron FSW GNC: a small stand-in
// that turns stick inputs into the plant's normalized throttle command.
//
//   ASSIST  stick = tilt (attitude hold), climb input = vertical-speed command
//           with altitude hold on release, landing flare and auto engine cut
//   ANGLE   stick = tilt (attitude hold), throttle set directly
//   ACRO    stick = angular rate (rate hold, like an FPV drone's acro mode):
//           centred sticks hold the current attitude, not upright
//   DIRECT  no stabilization: stick = RCS torque, throttle set directly
//
// The main engine is fixed (no gimbal), so all attitude control is the four
// RCS thrusters; desired torque is allocated to them with a box-constrained
// least-squares solve that uses the live CG and thruster geometry.

import { cross, lowestFootHeight, mat3, quat, sub, MAIN } from '../physics/index.js';

export const MODES = ['assist', 'angle', 'acro', 'direct'];
export const MODE_LABELS = { assist: 'Assist', angle: 'Angle', acro: 'Acro', direct: 'Direct' };

export const defaultFcConfig = () => ({
  maxTiltDeg: 15,
  maxClimb: 3.0, // [m/s]
  maxDescent: 2.0, // [m/s]
  maxRollRateDeg: 30,
  acroRateDeg: 60, // full-stick tilt rate in Acro [deg/s]
  acroRollRateDeg: 30, // full-stick roll rate in Acro [deg/s]; roll authority is ~6 N*m
  kRate: [4, 5, 5], // Acro rate loop [1/s], body roll / y / z
  kiRate: 60, // Acro integral on y/z [N*m/rad], airborne only
  acroTrimBand: 0.1, // integrate only below this rate error [rad/s]
  autoCut: true, // cut the engine on touchdown (tips the vehicle otherwise)
  kp: [4, 9, 9], // attitude stiffness [1/s^2], body roll / y / z
  kd: [3.2, 4.8, 4.8], // attitude damping [1/s]
  ki: 25, // integral on y/z torque [N*m/(rad*s)], airborne only
  integralLimit: 8, // [N*m]
  kv: 2.0, // vertical-speed loop [1/s]
  kAlt: 1.0, // altitude hold [1/s]
  idleThrottle: 0.25,
});

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

export class FlightComputer {
  constructor(sim, config = defaultFcConfig()) {
    this.sim = sim;
    this.cfg = config;
    this.reset();
  }

  reset() {
    this.engineOn = false;
    this.throttle = 0; // main, as last commanded
    this.manualThrottle = 0;
    this.headingSet = null;
    this.altHold = null;
    this.integral = [0, 0, 0];
    this.u = [0, 0, 0, 0];
    this.airborne = false;
    this.airborneTime = 0;
    this.event = null; // one-shot message for the UI
    this.torqueCmd = [0, 0, 0];
    this.vzCmd = 0;
    this.attitudeError = [0, 0, 0];
    this.rateCmd = [0, 0, 0];
    this.lastMode = null;
  }

  ignite() {
    if (this.sim.config.propellantLimits && this.sim.mainPropRemaining <= 0) {
      this.event = 'NO PROPELLANT';
      return;
    }
    this.engineOn = true;
    this.altHold = null;
    if (this.sim.gustEpoch === 0 && this.sim.time > 0) this.sim.startGustClock();
  }

  cut(reason = 'ENGINE CUT') {
    if (this.engineOn) this.event = reason;
    this.engineOn = false;
    this.manualThrottle = 0;
  }

  /** Heading of the body +y axis, from north toward west [rad]. */
  static heading(c) {
    return Math.atan2(c[7], c[4]); // body y in pad is column 1: (c[1], c[4], c[7])
  }

  /**
   * One control step.
   * input: { mode, tilt: [north, west] (|tilt| <= 1), roll (-1..1, CCW from above),
   *          climb (-1..1) or vzCmd [m/s] (scripted, tools/autopilot.mjs), throttleRate (-1..1),
   *          throttleSet (0..1, angle/acro/direct),
   *          bodyTorque ([x,y,z] -1..1 on the body axes: torque in Direct, rate in Acro) }
   */
  update(input, dt) {
    const sim = this.sim;
    const cfg = this.cfg;
    const v = sim.vehicle;
    const s = sim.state;
    const mp = v.massProperties(s.m);
    const c = quat.dcm(s.q);
    const g = v.params.gravity;
    const height = lowestFootHeight(s, v); // feet above ground
    const vz = mat3.mulV(c, s.v)[0];
    const loaded = sim.footLoads.filter((f) => f > 20).length;
    const onGround = loaded > 0 || height < 0.02;

    // Airborne once clear of the ground for a moment; touchdown after that.
    if (!onGround) {
      this.airborneTime += dt;
      if (this.airborneTime > 0.4 && height > 0.1) this.airborne = true;
    } else {
      this.airborneTime = 0;
    }
    let touchdown = false;
    if (this.airborne && onGround) {
      this.airborne = false;
      touchdown = true;
    }

    // ---------------- Main engine ----------------
    let main = 0;
    const mode = input.mode;
    if (mode === 'assist') {
      let vzCmd;
      if (input.vzCmd !== undefined) {
        vzCmd = input.vzCmd;
        this.altHold = null;
      } else if (Math.abs(input.climb) > 0.02) {
        vzCmd = input.climb > 0 ? input.climb * cfg.maxClimb : input.climb * cfg.maxDescent;
        this.altHold = null;
      } else {
        if (this.altHold === null && !onGround) this.altHold = height;
        vzCmd = this.altHold === null ? 0 : clamp(cfg.kAlt * (this.altHold - height), -1, 1);
      }
      // Flare: limit sink rate near the ground.
      if (vzCmd < 0) vzCmd = Math.max(vzCmd, -(0.4 + 0.6 * Math.max(height, 0)));
      this.vzCmd = vzCmd;

      if (this.engineOn) {
        if (onGround && vzCmd <= 0.05 && !this.airborne) {
          main = cfg.idleThrottle; // spooled, waiting for a climb command
          this.altHold = null;
        } else {
          const cosTilt = Math.max(c[0], 0.7);
          const accel = clamp(g + cfg.kv * (vzCmd - vz), 0, 2 * g);
          main = (s.m * accel) / cosTilt / v.maxThrust[MAIN];
        }
      }
    } else {
      this.manualThrottle = clamp(this.manualThrottle + (input.throttleRate || 0) * 0.6 * dt, 0, 1);
      if (input.throttleSet !== undefined) this.manualThrottle = input.throttleSet;
      main = this.engineOn ? this.manualThrottle : 0;
      this.vzCmd = 0;
    }
    if (touchdown && this.engineOn && cfg.autoCut && (mode !== 'assist' || this.vzCmd <= 0.05)) {
      this.cut('TOUCHDOWN — ENGINE CUT');
      main = 0;
    }
    if (sim.config.propellantLimits && this.engineOn && sim.mainPropRemaining <= 0) {
      this.cut('BURNOUT');
      main = 0;
    }
    this.throttle = clamp(main, 0, 1);

    // ---------------- Attitude ----------------
    if (mode !== this.lastMode) {
      // The angle loop restarts from the current heading. The trim integral
      // carries over between the stabilized modes (same CG offset in all).
      this.headingSet = null;
      this.lastMode = mode;
    }
    let tau;
    const omegaDesired = [0, 0, 0];
    const gyro = cross(s.w, mat3.mulV(mp.inertia, s.w));
    this.rateCmd = [0, 0, 0];
    if (mode === 'direct') {
      tau = directTorque(c, input.tilt, input.roll || 0, input.bodyTorque);
      this.headingSet = null;
      this.integral = [0, 0, 0];
      this.attitudeError = [0, 0, 0];
    } else if (mode === 'acro') {
      const axes = stickAxes(c, input.tilt, input.roll || 0, input.bodyTorque);
      const d2r = Math.PI / 180;
      const wd = [axes[0] * cfg.acroRollRateDeg * d2r, axes[1] * cfg.acroRateDeg * d2r, axes[2] * cfg.acroRateDeg * d2r];
      this.rateCmd = wd;
      const err = [0, 1, 2].map((i) => wd[i] - s.w[i]);
      if (!onGround) {
        // Trim only: integrate near steady rate, not through a stick step
        // (the thrusters saturate there and the integral would wind up).
        for (const i of [1, 2]) {
          if (Math.abs(err[i]) < cfg.acroTrimBand) this.integral[i] = clamp(this.integral[i] + cfg.kiRate * err[i] * dt, -cfg.integralLimit, cfg.integralLimit);
        }
      } else {
        this.integral = [0, 0, 0];
      }
      const alpha = err.map((e, i) => cfg.kRate[i] * e);
      tau = mat3.mulV(mp.inertia, alpha).map((t, i) => t + gyro[i] + this.integral[i]);
      this.headingSet = null;
      this.attitudeError = [0, 0, 0];
    } else {
      const tanMax = Math.tan((cfg.maxTiltDeg * Math.PI) / 180);
      const b = normalize3([1, tanMax * input.tilt[0], tanMax * input.tilt[1]]);
      const psi = FlightComputer.heading(c);
      if (this.headingSet === null) this.headingSet = psi;
      const rollRate = ((input.roll || 0) * cfg.maxRollRateDeg * Math.PI) / 180;
      this.headingSet = wrapPi(this.headingSet + rollRate * dt);
      // Keep the setpoint from running away if roll authority saturates.
      const lag = wrapPi(this.headingSet - psi);
      if (Math.abs(lag) > 0.5) this.headingSet = wrapPi(psi + Math.sign(lag) * 0.5);
      omegaDesired[0] = rollRate;

      const h = [0, Math.cos(this.headingSet), Math.sin(this.headingSet)];
      const hb = h[0] * b[0] + h[1] * b[1] + h[2] * b[2];
      const y = normalize3(sub(h, b.map((bi) => bi * hb)));
      const z = cross(b, y);
      const cd = [b[0], y[0], z[0], b[1], y[1], z[1], b[2], y[2], z[2]];
      const qd = quat.fromDcm(cd);
      const qe = quat.mult(quat.conj(s.q), qd);
      const e = quat.toDelta(qe); // body-frame rotation from current to desired
      this.attitudeError = e;

      if (!onGround) {
        for (const i of [1, 2]) {
          this.integral[i] = clamp(this.integral[i] + cfg.ki * e[i] * dt, -cfg.integralLimit, cfg.integralLimit);
        }
      } else {
        this.integral = [0, 0, 0];
      }
      const alpha = [0, 1, 2].map((i) => cfg.kp[i] * e[i] + cfg.kd[i] * (omegaDesired[i] - s.w[i]));
      tau = mat3.mulV(mp.inertia, alpha).map((t, i) => t + gyro[i] + this.integral[i]);
    }
    this.torqueCmd = tau;

    // Sitting on the pad with the engine off there is nothing to control.
    const idle = onGround && !this.engineOn && mode !== 'direct';
    const rcs = idle ? [0, 0, 0, 0] : this.allocate(tau, mp);
    return [this.throttle, ...rcs];
  }

  /** Torque (body, about CG) -> RCS throttles in [0, 1], least squares. */
  allocate(tau, mp) {
    this.u = allocateRcs(this.sim.vehicle, mp, tau, this.u);
    return this.u;
  }
}

// Direct-mode torque authority [N*m] about body x (roll) and y/z (tilt).
export const DIRECT_ROLL_TORQUE = 6;
export const DIRECT_TILT_TORQUE = 30;

/**
 * Stick -> rotation request on the body axes, each about -1..1 (Direct uses
 * it as torque, Acro as rate).
 *   tilt        pad (north, west): rotation about up x d, i.e. lean toward d
 *   roll        about body +x (counter-clockwise seen from above), -1..1
 *   bodyTorque  optional [x, y, z] in -1..1 straight onto the body axes
 */
export function stickAxes(c, tilt, roll, bodyTorque = [0, 0, 0]) {
  const axisPad = cross([1, 0, 0], [0, tilt[0], tilt[1]]);
  const axisBody = mat3.mulTV(c, axisPad);
  return [roll + bodyTorque[0], axisBody[1] + bodyTorque[1], axisBody[2] + bodyTorque[2]];
}

/** Direct-mode torque request [N*m], body axes. */
export function directTorque(c, tilt, roll, bodyTorque) {
  const a = stickAxes(c, tilt, roll, bodyTorque);
  return [a[0] * DIRECT_ROLL_TORQUE, a[1] * DIRECT_TILT_TORQUE, a[2] * DIRECT_TILT_TORQUE];
}

/**
 * Box-constrained least squares: RCS throttles u in [0, 1] (order +Y, -Y,
 * +Z, -Z) minimizing |B u - tau|^2 + |u|^2, where column k of B is thruster
 * k's moment about the CG at full thrust.  Projected Gauss-Seidel.
 */
export function allocateRcs(vehicle, mp, tau, warm = [0, 0, 0, 0]) {
  const B = [];
  for (let k = 1; k <= 4; k++) {
    const arm = sub(vehicle.unitMoments[k], cross(mp.cg, vehicle.dirs[k]));
    B.push(arm.map((a) => a * vehicle.maxThrust[k]));
  }
  const lambda = 1.0;
  const G = [];
  const cvec = [];
  for (let i = 0; i < 4; i++) {
    G.push([]);
    for (let j = 0; j < 4; j++) G[i].push(B[i][0] * B[j][0] + B[i][1] * B[j][1] + B[i][2] * B[j][2] + (i === j ? lambda : 0));
    cvec.push(B[i][0] * tau[0] + B[i][1] * tau[1] + B[i][2] * tau[2]);
  }
  const u = [...warm];
  for (let sweep = 0; sweep < 30; sweep++) {
    for (let i = 0; i < 4; i++) {
      let r = cvec[i];
      for (let j = 0; j < 4; j++) if (j !== i) r -= G[i][j] * u[j];
      u[i] = clamp(r / G[i][i], 0, 1);
    }
  }
  return u;
}

function normalize3(a) {
  const n = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / n, a[1] / n, a[2] / n];
}

function wrapPi(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
