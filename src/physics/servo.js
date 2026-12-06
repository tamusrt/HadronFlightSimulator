// Port of Physics/ServoActuator: nonlinear RCS valve-angle response fitted to
// the 2026-10-08 servo-1 bench sweeps, with a held command delay.

export const defaultServoParams = () => ({
  positionGain: 36.0, // [1/s]
  errorScaleDeg: 13.0, // position-loop gain decreases with error
  deadbandDeg: 0.95,
  velocityTauSec: 0.021,
  maxSpeedDegps: 305.0,
  delaySec: 0.006,
});

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

export class ServoActuator {
  constructor(params = defaultServoParams()) {
    this.p = params;
    this.history = []; // {time, angle}, transitions only
    this.time = 0;
    this.angle = 0;
    this.velocity = 0;
    this.delayedCommand = 0;
  }

  reset(angleDeg) {
    this.angle = this.delayedCommand = clamp(angleDeg, 0, 240);
    this.velocity = this.time = 0;
    this.history = [];
  }

  /** Zero-order-held angular command [deg]; dt is simulated time. */
  step(commandDeg, dt) {
    const p = this.p;
    const command = clamp(commandDeg, 0, 240);
    const h = this.history;
    // Record transitions only. Equal commands must not restart the delay.
    if (h.length === 0 || h[h.length - 1].angle !== command) h.push({ time: this.time, angle: command });
    while (h.length > 0 && h[0].time <= this.time - p.delaySec + 1e-12) {
      this.delayedCommand = h[0].angle;
      h.shift();
    }
    const error = this.delayedCommand - this.angle;
    const effectiveError = Math.sign(error) * Math.max(0, Math.abs(error) - p.deadbandDeg);
    const gain = p.positionGain / (1 + Math.abs(error) / p.errorScaleDeg);
    const desiredVelocity = clamp(gain * effectiveError, -p.maxSpeedDegps, p.maxSpeedDegps);
    this.velocity += (desiredVelocity - this.velocity) * -Math.expm1(-dt / p.velocityTauSec);
    const next = this.angle + dt * this.velocity;
    this.angle = clamp(next, 0, 240);
    if (next !== this.angle) this.velocity = 0;
    this.time += dt;
    return this.angle;
  }
}
