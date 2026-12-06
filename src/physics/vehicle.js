// Port of Physics/VehicleParams.hpp and Physics/Vehicle.{hpp,cpp}.
//
// Frames
//   body  CAD "GNC Coordinate System": origin at the engine mount, x the long
//         axis (up at rest), y and z lateral.
//   pad   inertial, X up, Y north, Z west.  Gravity is (-g, 0, 0).
// Actuator order everywhere is the FSW ActuatorState order [MAIN, +Y, -Y, +Z, -Z].

import { add, cross, dot, scale, sub, mat3 } from './math.js';
import { defaultServoParams } from './servo.js';

export const NUM_ACTUATORS = 5;
export const NUM_FEET = 4;
export const MAIN = 0, RCS_PY = 1, RCS_NY = 2, RCS_PZ = 3, RCS_NZ = 4;
export const ACTUATOR_NAMES = ['MAIN', '+Y', '-Y', '+Z', '-Z'];

export const Units = {
  IN: 0.0254,
  LB: 0.45359237,
  LBIN2: 0.45359237 * 0.0254 * 0.0254,
  MPH: 0.44704,
  DEG: 0.017453292519943295,
};
const { IN, LB, LBIN2, DEG } = Units;
const inch = (v) => scale(v, IN);

/** A default-constructed VehicleParams: the nominal vehicle. */
export function defaultVehicleParams() {
  const oxMass = 30.97;
  return {
    gravity: 9.81,

    // Dry vehicle: SolidWorks mass properties of the full assembly.
    dryMass: 228.57 * LB,
    dryCg: inch([15.56, 0.1, 0.11]),
    dryInertia: mat3.scale([23816.92, 179.08, -112.25, 179.08, 45483.64, 564.38, -112.25, 564.38, 45387.22], LBIN2),

    // Oxidizer (N2O): two COPVs on the y = -z diagonal; drains from the top.
    oxTanks: [
      { cm: inch([22.54, 11.35, -11.44]), mass: oxMass, diameter: 8.5 * IN, length: 37.0 * IN },
      { cm: inch([22.54, -11.35, 11.44]), mass: oxMass, diameter: 8.5 * IN, length: 37.0 * IN },
    ],
    oxShare: [0.5, 0.5],
    ofRatio: 4.5,
    // Fuel grain: regresses radially, so CM and length are fixed.
    fuelGrain: { cm: inch([18.0, 0, 0]), mass: (oxMass + oxMass) / 4.5, diameter: 6.5 * IN, length: 18.0 * IN },
    // Pressurant (GN2): four SCBA bottles on the y = +z diagonal, held at fill mass.
    pressurant: [
      { cm: inch([22.1, 8.0, 13.0]), mass: 1.494, diameter: 6.2 * IN, length: 27.0 * IN },
      { cm: inch([22.1, 13.0, 8.0]), mass: 1.494, diameter: 6.2 * IN, length: 27.0 * IN },
      { cm: inch([22.1, -8.0, -13.0]), mass: 1.494, diameter: 6.2 * IN, length: 27.0 * IN },
      { cm: inch([22.1, -13.0, -8.0]), mass: 1.494, diameter: 6.2 * IN, length: 27.0 * IN },
    ],

    // Aero: linear CFD derivatives on body velocity [U V W].
    aeroForce: [0.063421, 0.0074391, 0.0040483, 0.073789, 0.089184, 0.0003239, -0.053824, 0.01583, 0.051956],
    aeroMoment: [0.008593, -0.0020016, -8.47e-7, 0.025797, 0.00076571, -3.34e-5, -0.003412, -0.0072147, -0.000824],

    // Propulsion
    engineMaxThrust: 2224.7, // [N] Gluon peak thrust
    rcsMaxThrust: 22.2411, // [N] Quark peak thrust (5 lbf)
    engineMassFlowMax: 1.38, // [kg/s]
    rcsMassFlowMax: 0.0378, // [kg/s] per Quark
    actuatorTau: [0.25 / 3, 0.25 / 3, 0.25 / 3, 0.25 / 3, 0.25 / 3],
    nonlinearRcs: true,
    rcsServo: defaultServoParams(),

    enginePosition: inch([-1.62, 0, 0]),
    engineDirection: [1, 0, 0],
    rcsRadius: 32.71 * IN,
    rcsHeight: -16.02 * IN,
    rcsAzimuth: [0, 0, 180 * DEG, 90 * DEG, 270 * DEG],
    rcsElevation: 45 * DEG,
    rcsSkew: [0, 10 * DEG, 10 * DEG, -10 * DEG, -10 * DEG],

    // Landing legs: point feet on level concrete.
    footRadius: 35.64 * IN,
    footHeight: -19.66 * IN,
    footAzimuth: [0, 90 * DEG, 180 * DEG, 270 * DEG],
    footStaticFriction: 0.8,
    footKineticFriction: 0.6,

    // Numerics
    quatNormGain: 1.0,
    minMassFraction: 0.2,
    contactIterations: 20,
    contactTolerance: 1e-4,
    contactBaumgarte: 0.2,
    contactSlipTolerance: 1e-3,
    massTableSize: 257,
  };
}

/** Solid cylinder about its own CM, axis along body x. */
function cylinderInertia(mass, diameter, length) {
  const r2 = 0.25 * diameter * diameter;
  const lateral = (mass * (3 * r2 + length * length)) / 12;
  return mat3.diag([0.5 * mass * r2, lateral, lateral]);
}

/** Inertia of a point mass at offset d (parallel-axis term). */
function parallelAxis(mass, d) {
  return mat3.scale(mat3.sub(mat3.scale(mat3.identity(), dot(d, d)), mat3.outer(d, d)), mass);
}

export class Vehicle {
  constructor(params = defaultVehicleParams()) {
    const p = (this.params = params);
    const shareSum = p.oxShare.reduce((a, b) => a + b, 0);
    if (Math.abs(shareSum - 1) > 1e-9) throw new Error('VehicleParams: oxShare must sum to 1');

    // Thrust geometry, one entry per actuator.
    this.positions = [];
    this.dirs = [];
    this.unitMoments = [];
    this.inverseTau = [];
    this.positions[MAIN] = p.enginePosition;
    const ed = p.engineDirection;
    this.dirs[MAIN] = scale(ed, 1 / Math.hypot(...ed));
    for (let k = RCS_PY; k <= RCS_NZ; k++) {
      const az = p.rcsAzimuth[k];
      const heading = az + p.rcsSkew[k];
      this.positions[k] = [p.rcsHeight, p.rcsRadius * Math.cos(az), p.rcsRadius * Math.sin(az)];
      const d = [
        Math.sin(p.rcsElevation),
        Math.cos(p.rcsElevation) * Math.cos(heading),
        Math.cos(p.rcsElevation) * Math.sin(heading),
      ];
      this.dirs[k] = scale(d, 1 / Math.hypot(...d));
    }
    for (let k = 0; k < NUM_ACTUATORS; k++) {
      this.unitMoments[k] = cross(this.positions[k], this.dirs[k]);
      this.inverseTau[k] = 1 / p.actuatorTau[k];
    }
    this.feet = p.footAzimuth.map((az) => [p.footHeight, p.footRadius * Math.cos(az), p.footRadius * Math.sin(az)]);

    this.maxThrust = [p.engineMaxThrust, p.rcsMaxThrust, p.rcsMaxThrust, p.rcsMaxThrust, p.rcsMaxThrust];
    const rcsFlow = p.rcsMassFlowMax / p.rcsMaxThrust;
    this.massFlowPerNewton = [p.engineMassFlowMax / p.engineMaxThrust, rcsFlow, rcsFlow, rcsFlow, rcsFlow];

    // Mass budget.  Burnout is when the first thing runs out at the O/F ratio.
    let oxMass = 0;
    let oxBurnable = Infinity;
    p.oxTanks.forEach((t, i) => {
      oxMass += t.mass;
      oxBurnable = Math.min(oxBurnable, t.mass / Math.max(p.oxShare[i], Number.EPSILON));
    });
    const pressMass = p.pressurant.reduce((s, c) => s + c.mass, 0);
    this.pressurantMass = pressMass;
    this.wetMass = p.dryMass + oxMass + p.fuelGrain.mass + pressMass;
    this.burnableMass = (1 + p.ofRatio) * Math.min(p.fuelGrain.mass, oxBurnable / p.ofRatio);
    this.emptyMass = this.wetMass - this.burnableMass;
    this.minMass = p.minMassFraction * this.wetMass;

    // Tabulate mass properties over [emptyMass, wetMass].
    const n = p.massTableSize;
    this.tableStep = (this.wetMass - this.emptyMass) / (n - 1);
    this.table = [];
    for (let i = 0; i < n; i++) this.table.push(this.exactMassProperties(this.emptyMass + this.tableStep * i));
  }

  /** Direct assembly from the tank model (slow path). */
  exactMassProperties(mass) {
    const p = this.params;
    const burned = Math.min(Math.max(this.wetMass - mass, 0), this.wetMass - this.emptyMass);
    const fuelBurned = burned / (1 + p.ofRatio);
    const oxBurned = burned - fuelBurned;

    const parts = [{ m: p.dryMass, r: p.dryCg, own: p.dryInertia }];
    p.oxTanks.forEach((t, i) => {
      const mi = Math.max(t.mass - p.oxShare[i] * oxBurned, 0);
      const li = (t.length * mi) / Math.max(t.mass, Number.EPSILON);
      parts.push({ m: mi, r: [t.cm[0] - 0.5 * t.length + 0.5 * li, t.cm[1], t.cm[2]], own: cylinderInertia(mi, t.diameter, li) });
    });
    const g = p.fuelGrain;
    const mg = Math.max(g.mass - fuelBurned, 0);
    parts.push({ m: mg, r: g.cm, own: cylinderInertia(mg, g.diameter, g.length) });
    for (const b of p.pressurant) parts.push({ m: b.mass, r: b.cm, own: cylinderInertia(b.mass, b.diameter, b.length) });

    let total = 0;
    let moment = [0, 0, 0];
    for (const q of parts) {
      total += q.m;
      moment = add(moment, scale(q.r, q.m));
    }
    const cg = scale(moment, 1 / total);
    let inertia = mat3.zero();
    for (const q of parts) inertia = mat3.add(inertia, mat3.add(q.own, parallelAxis(q.m, sub(q.r, cg))));
    return { cg, inertia, inertiaInv: mat3.inverse(inertia) };
  }

  /** Interpolated from the precomputed table; mass is clamped to it. */
  massProperties(mass) {
    if (this.tableStep <= 0) return this.table[0];
    const s = (Math.min(Math.max(mass, this.emptyMass), this.wetMass) - this.emptyMass) / this.tableStep;
    const last = this.table.length - 1;
    const i = Math.min(Math.floor(s), last - 1);
    const a = s - i;
    const lo = this.table[i];
    const hi = this.table[i + 1];
    return {
      cg: [lo.cg[0] + a * (hi.cg[0] - lo.cg[0]), lo.cg[1] + a * (hi.cg[1] - lo.cg[1]), lo.cg[2] + a * (hi.cg[2] - lo.cg[2])],
      inertia: mat3.lerp(lo.inertia, hi.inertia, a),
      inertiaInv: mat3.lerp(lo.inertiaInv, hi.inertiaInv, a),
    };
  }
}
