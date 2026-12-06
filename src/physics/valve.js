// Port of ActuatorManager/ValveCalibration.hpp: RCS valve throttle <-> angle.
// The C++ computes in single precision; Math.fround reproduces that so the
// quantized servo setpoints match the flight software bit for bit.

const F = Math.fround;

const TABLE = [
  [0, 81.3], [1, 78.2], [2, 75.1], [5, 69.7], [10, 64.3], [15, 60.5], [20, 57.4],
  [25, 54.8], [30, 52.4], [35, 50.3], [40, 48.4], [45, 46.6], [50, 44.9], [55, 43.3],
  [60, 41.5], [65, 39.7], [70, 37.6], [75, 35.1], [80, 32.0], [85, 28.0], [90, 22.0],
  [92, 18.5], [94, 13.6], [95, 10.2], [96, 5.9], [100, 0],
].map(([percent, degrees]) => ({ percent: F(percent), degrees: F(degrees) }));

/** Valve angle [deg] for a normalized thrust [0, 1]. */
export function angleDeg(thrust) {
  const t = F(thrust);
  const percent = F(Math.max(0, Math.min(t, 1)) * 100);
  for (let i = 1; i < TABLE.length; i++) {
    if (percent <= TABLE[i].percent) {
      const a = TABLE[i - 1];
      const b = TABLE[i];
      return F(a.degrees + F(F(F(b.degrees - a.degrees) * F(percent - a.percent)) / F(b.percent - a.percent)));
    }
  }
  return 0;
}

/** C++ std::lround: half away from zero. */
const lround = (x) => (x < 0 ? -Math.round(-x) : Math.round(x));

/** Servo command in 0.24-degree counts for a normalized thrust. */
export function position(thrust) {
  return lround(F(F(angleDeg(thrust) * 1000) / 240));
}

/** Continuous normalized thrust for a physical valve angle [deg]. */
export function thrustAtAngle(angleIn) {
  const angle = F(angleIn);
  if (angle >= TABLE[0].degrees) return 0;
  for (let i = 1; i < TABLE.length; i++) {
    if (angle >= TABLE[i].degrees) {
      const a = TABLE[i - 1];
      const b = TABLE[i];
      const pct = F(a.percent + F(F(F(b.percent - a.percent) * F(angle - a.degrees)) / F(b.degrees - a.degrees)));
      return F(pct / 100);
    }
  }
  return 1;
}
