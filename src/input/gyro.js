// Phone tilt -> pitch / yaw, camera-relative (like the keyboard).
//
// Only the direction of gravity is used (beta and gamma of the
// deviceorientation event), never the compass heading (alpha), so there is
// no magnetometer drift. Gravity is expressed in screen axes (x right, y up
// the screen, z out of the screen toward the pilot), taking the screen
// rotation into account, then compared with a neutral grip captured on
// recentre:
//   pitch (forward): tip the top of the screen away from you
//   yaw (right):     lower the right edge of the screen
// A full deflection takes `range` degrees of tilt from neutral.

const DEG = Math.PI / 180;
const SMOOTH = 0.06; // [s] low-pass time constant

/** World-up as a unit vector in device axes, from deviceorientation beta/gamma [deg]. */
export function deviceUp(beta, gamma) {
  const b = beta * DEG;
  const g = gamma * DEG;
  // Third row of Rz(alpha) Rx(beta) Ry(gamma) (W3C Device Orientation).
  return [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
}

/**
 * Device axes -> screen axes. `angle` is the screen orientation angle [deg]:
 * 90 when the phone is turned counter-clockwise into landscape (its top edge
 * to the left), 270 (or -90) the other way.
 */
export function toScreen(v, angle) {
  const a = angle * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
}

/** Grip angles of a gravity vector in screen axes: { fwd, lat } [rad]. */
export function gripAngles(down) {
  const [x, y, z] = down;
  return {
    // 0 with the screen upright facing you, +90° lying flat screen up.
    fwd: Math.atan2(-z, -y),
    // + when the right edge is low.
    lat: Math.atan2(x, Math.hypot(y, z)),
  };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Pilot axes from the current and neutral gravity (screen axes).
 * opts: { range [deg], deadzone [deg], invertPitch, invertYaw }
 */
export function tiltAxes(down, neutral, { range = 25, deadzone = 1.5, invertPitch = false, invertYaw = false } = {}) {
  const now = gripAngles(down);
  const ref = gripAngles(neutral);
  const shape = (rad) => {
    const d = rad / DEG;
    const a = Math.abs(d);
    if (a <= deadzone) return 0;
    return Math.sign(d) * Math.min(1, (a - deadzone) / Math.max(1e-6, range - deadzone));
  };
  let pitch = shape(wrap(now.fwd - ref.fwd));
  let yaw = shape(now.lat - ref.lat);
  if (invertPitch) pitch = -pitch;
  if (invertYaw) yaw = -yaw;
  return { pitch, yaw };
}

/** Gravity (down) in screen axes from a deviceorientation reading. */
export function screenDown(beta, gamma, angle) {
  const up = toScreen(deviceUp(beta, gamma), angle);
  return [-up[0], -up[1], -up[2]];
}

/** Screen rotation [deg], 90 = turned counter-clockwise (top edge left). */
function screenAngle() {
  // window.orientation (deprecated, but on iOS and Android) has the same
  // meaning everywhere; screen.orientation.angle is the standard fallback.
  const legacy = globalThis.orientation;
  if (typeof legacy === 'number') return legacy;
  return Number(globalThis.screen?.orientation?.angle) || 0;
}

export class GyroInput {
  constructor() {
    this.enabled = false;
    this.opts = { range: 25, deadzone: 1.5, invertPitch: false, invertYaw: false };
    this.down = null;
    this.neutral = null;
    this.out = { pitch: 0, yaw: 0 };
    this.lastEvent = 0;
    this.onStatus = null; // (text) => void
    this.onFail = null; // () => void: could not turn on (no sensor, permission denied)
    this.handler = (e) => this.onOrientation(e);
    // A changed screen rotation invalidates the neutral grip.
    // The next reading, in the new rotation, becomes neutral.
    const rotated = () => {
      this.neutral = null;
      this.out = { pitch: 0, yaw: 0 };
    };
    globalThis.screen?.orientation?.addEventListener?.('change', rotated);
    globalThis.addEventListener?.('orientationchange', rotated);
  }

  static get supported() {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  /** iOS asks for permission, and only from a tap. */
  static get needsPermission() {
    return GyroInput.supported && typeof DeviceOrientationEvent.requestPermission === 'function';
  }

  /**
   * Turn on. Call from a tap/click handler where possible: on iOS that is the
   * only place permission can be asked. Resolves to true once listening.
   */
  async enable() {
    // Wanted from now on, so a second call while the prompt is open is a no-op.
    if (this.asking) return false;
    this.wanted = true;
    if (!GyroInput.supported) {
      this.wanted = false;
      this.onStatus?.('NO TILT SENSOR');
      this.onFail?.();
      return false;
    }
    if (GyroInput.needsPermission) {
      let state;
      this.asking = true;
      try {
        state = await DeviceOrientationEvent.requestPermission();
      } catch {
        state = 'needs-gesture';
      } finally {
        this.asking = false;
      }
      if (!this.wanted) return false; // turned off while the prompt was open
      if (state === 'needs-gesture') {
        // Not called from a tap (e.g. restored on load): ask on the next one.
        if (!this.waitingForTap) {
          this.onStatus?.('TAP TO ALLOW TILT');
          const once = () => {
            window.removeEventListener('touchend', once, true);
            window.removeEventListener('click', once, true);
            this.waitingForTap = false;
            if (this.wanted && !this.enabled) this.enable();
          };
          this.waitingForTap = true;
          window.addEventListener('touchend', once, true);
          window.addEventListener('click', once, true);
        }
        return false;
      }
      if (state !== 'granted') {
        this.wanted = false;
        this.onStatus?.('TILT PERMISSION DENIED');
        this.onFail?.();
        return false;
      }
    }
    if (!this.enabled) window.addEventListener('deviceorientation', this.handler);
    this.enabled = true;
    this.recenter();
    this.lastEvent = performance.now();
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (!this.enabled || this.down) return;
      this.onStatus?.(window.isSecureContext ? 'NO TILT SENSOR DATA' : 'TILT NEEDS HTTPS');
      this.disable();
      this.onFail?.();
    }, 1500);
    return true;
  }

  disable() {
    clearTimeout(this.watchdog);
    this.wanted = false;
    this.enabled = false;
    window.removeEventListener('deviceorientation', this.handler);
    this.down = null;
    this.neutral = null;
    this.out = { pitch: 0, yaw: 0 };
  }

  /** Take the current grip as neutral (on the next reading if none yet). */
  recenter() {
    this.neutral = this.down ? [...this.down] : null;
    this.out = { pitch: 0, yaw: 0 };
  }

  onOrientation(e) {
    if (e.beta === null || e.gamma === null || e.beta === undefined) return;
    this.down = screenDown(e.beta, e.gamma, screenAngle());
    if (!this.neutral) this.neutral = [...this.down];
  }

  /** Smoothed axes; dt [s] since the last call. */
  axes(dt = 1 / 60) {
    if (!this.enabled || !this.down || !this.neutral) return { pitch: 0, yaw: 0 };
    const goal = tiltAxes(this.down, this.neutral, this.opts);
    const k = 1 - Math.exp(-dt / SMOOTH);
    this.out.pitch += (goal.pitch - this.out.pitch) * k;
    this.out.yaw += (goal.yaw - this.out.yaw) * k;
    return { pitch: this.out.pitch, yaw: this.out.yaw };
  }
}
