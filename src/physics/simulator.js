// Port of Physics/Integrator.cpp and Physics/Simulator.cpp: the truth plant.
// Holds a normalized throttle command and steps the physics at a fixed tick.
//
// Additions for the flight simulator, all off or neutral by default so the
// plant matches the flight-software model exactly (see tools/reference):
//   config.propellantLimits  cut the engine / RCS when ox+fuel / GN2 run out
//                            (the FSW plant only floors total mass)
//   config.disturbanceScale  multiplier on the wind + gust wrench
//   gustEpoch                gust schedule time origin (startGustClock)

import { mat3, quat } from './math.js';
import { rk4Step, makeState, zeroWrench } from './dynamics.js';
import { makeContactState, resolveContact } from './contact.js';
import { defaultGusts, defaultWind, gustWrench, makeNormalRng, windVelocity, windWrench } from './environment.js';
import { ServoActuator } from './servo.js';
import { position, thrustAtAngle } from './valve.js';
import { MAIN, NUM_ACTUATORS, NUM_FEET, Vehicle, defaultVehicleParams } from './vehicle.js';

export const defaultSimulatorConfig = () => ({
  tickSec: 0.002, // 500 Hz, as in run_sim
  substeps: 1,
  windEnabled: true,
  wind: defaultWind(),
  gustsEnabled: true,
  gusts: defaultGusts(),
  seed: 42,
  propellantLimits: false,
  disturbanceScale: 1,
});

/** Port of integrate.m: RK4 + contact + renormalization + guards. */
export function integrate(x, cs, uCmd, dt, substeps, vehicle, external) {
  const n = Math.max(substeps, 1);
  const h = dt / n;
  let normal = new Array(NUM_FEET).fill(0);
  let s = x;
  for (let j = 0; j < n; j++) {
    s = rk4Step(s, uCmd, h, vehicle, external);
    normal = resolveContact(s, cs, h, vehicle);
    s.q = quat.normalize(s.q);
    s.m = Math.max(vehicle.minMass, s.m);
    s.T = s.T.map((t, k) => Math.min(Math.max(t, 0), vehicle.maxThrust[k]));
  }
  return { state: s, normal };
}

const padVelocity = (x) => mat3.mulV(quat.dcm(x.q), x.v);

export class Simulator {
  constructor(params = defaultVehicleParams(), config = defaultSimulatorConfig()) {
    this.vehicle = new Vehicle(params);
    this.config = config;
    this.servos = Array.from({ length: 4 }, () => new ServoActuator(params.rcsServo));
    this.reset();
  }

  /** Upright on the legs, wet, at rest, actuators off, t = 0, RNG reseeded. */
  reset() {
    const v = this.vehicle;
    this.normal = makeNormalRng(this.config.seed);
    this.state = makeState();
    this.state.m = v.wetMass;
    const mp = v.massProperties(this.state.m);
    this.state.r = [mp.cg[0] - v.params.footHeight, 0, 0];
    this.contact = makeContactState();
    this.contact.active.fill(true);
    this.footLoads = new Array(NUM_FEET).fill(0);
    this.command = new Array(NUM_ACTUATORS).fill(0); // thrust command [N]
    this.throttle = new Array(NUM_ACTUATORS).fill(0); // normalized, as held
    this.valves = [0, 81.36, 81.36, 81.36, 81.36];
    for (const s of this.servos) s.reset(position(0) * 0.24);
    this.specificForce = [v.params.gravity, 0, 0];
    this.disturbance = zeroWrench();
    this.time = 0;
    this.ticks = 0;
    this.gustEpoch = 0;
    this.mainPropUsed = 0; // ox + fuel [kg]
    this.gn2Used = 0; // RCS pressurant [kg]
  }

  /** Start the gust schedule now (it is relative to this time). */
  startGustClock() {
    this.gustEpoch = this.time;
  }

  get mainPropRemaining() {
    return Math.max(0, 1 - this.mainPropUsed / this.vehicle.burnableMass);
  }
  get gn2Remaining() {
    return Math.max(0, 1 - this.gn2Used / this.vehicle.pressurantMass);
  }

  /** Hold normalized throttles [0, 1] (actuator order) until changed. */
  setThrottle(throttle) {
    for (let k = 0; k < NUM_ACTUATORS; k++) {
      let t = Number.isFinite(throttle[k]) ? Math.min(Math.max(throttle[k], 0), 1) : 0;
      if (this.config.propellantLimits) {
        if (k === MAIN && this.mainPropRemaining <= 0) t = 0;
        if (k !== MAIN && this.gn2Remaining <= 0) t = 0;
      }
      this.throttle[k] = t;
      this.command[k] = t * this.vehicle.maxThrust[k];
    }
  }

  /** Advance one tick. */
  tick() {
    const v = this.vehicle;
    const cfg = this.config;
    const dt = cfg.tickSec;

    let dist = zeroWrench();
    if (cfg.gustsEnabled) dist = gustWrench(cfg.gusts, this.time - this.gustEpoch);
    if (cfg.windEnabled) {
      const noise = [this.normal(), this.normal(), this.normal()];
      const w = windWrench(this.state, v, windVelocity(cfg.wind, noise));
      for (let i = 0; i < 3; i++) {
        dist.force[i] += w.force[i];
        dist.moment[i] += w.moment[i];
      }
    }
    if (cfg.disturbanceScale !== 1) {
      dist = { force: dist.force.map((f) => f * cfg.disturbanceScale), moment: dist.moment.map((m) => m * cfg.disturbanceScale) };
    }
    this.disturbance = dist;

    if (cfg.propellantLimits) {
      // Running out mid-hold cuts the held command too.
      if (this.mainPropRemaining <= 0) this.command[MAIN] = this.throttle[MAIN] = 0;
      if (this.gn2Remaining <= 0) for (let k = 1; k < NUM_ACTUATORS; k++) this.command[k] = this.throttle[k] = 0;
    }

    const vBefore = padVelocity(this.state);
    const applied = [...this.command];
    const nextThrust = [...this.state.T];
    if (v.params.nonlinearRcs) {
      for (let j = 0; j < 4; j++) {
        const k = j + 1;
        // Hardware 0.24-degree setpoint quantization; physical thrust is continuous.
        const target = position(this.command[k] / v.maxThrust[k]) * 0.24;
        const angle = this.servos[j].step(target, dt);
        this.valves[k] = angle;
        nextThrust[k] = thrustAtAngle(angle) * v.maxThrust[k];
        // Hold midpoint thrust through this tick, bypassing the legacy RCS lag.
        applied[k] = this.state.T[k] = 0.5 * (this.state.T[k] + nextThrust[k]);
      }
    }
    // Consumables over this tick, from the thrust held through it.
    const T0 = this.state.T;
    this.mainPropUsed += v.massFlowPerNewton[MAIN] * T0[MAIN] * dt;
    for (let k = 1; k < NUM_ACTUATORS; k++) this.gn2Used += v.massFlowPerNewton[k] * T0[k] * dt;

    const { state, normal } = integrate(this.state, this.contact, applied, dt, cfg.substeps, v, dist);
    this.state = state;
    this.footLoads = normal;
    if (v.params.nonlinearRcs) for (let k = 1; k < NUM_ACTUATORS; k++) this.state.T[k] = nextThrust[k];

    const vAfter = padVelocity(this.state);
    const acc = vAfter.map((a, i) => (a - vBefore[i]) / dt);
    acc[0] += v.params.gravity;
    this.specificForce = mat3.mulTV(quat.dcm(this.state.q), acc);

    this.ticks++;
    this.time = this.ticks * dt;
  }

  /** Advance by whole ticks covering `seconds`. */
  advance(seconds) {
    const n = Math.round(seconds / this.config.tickSec);
    for (let i = 0; i < n; i++) this.tick();
  }
}
