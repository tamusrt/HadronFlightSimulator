// Keyboard + mapped controller axes -> one flight-computer input.
//
// Pitch / yaw
//   keyboard, and controllers in the 'camera' frame: lean toward / right of
//     the camera (pad tilt from the camera's horizontal forward).
//   controllers in the 'body' frame: rotations about body +Y (pitch) and +Z
//     (yaw). In Direct mode they are torque requests on those axes, i.e. the
//     +Z/-Z and -Y/+Y thrusters; in Acro, rate requests. In Assist/Angle they
//     lean the vehicle the same way, measured in its heading frame so tilt
//     does not feed back.
// Roll: pilot axis positive = clockwise from above; the flight computer
//   takes counter-clockwise (about body +x) as positive.
// Throttle lever (absolute): Angle/Acro/Direct set the main engine throttle when
//   the lever moves (so the keyboard still works); Assist maps it to a climb
//   command with hold-altitude at the centre detent.

const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const LEVER_DETENT = 0.08;
const LEVER_PICKUP = 0.004;

/**
 * kb, dev: { pitch, yaw, roll, climb } (+ dev.throttle 0..1 | null)
 * forward: camera forward, world vector {x, z}; c: body->pad DCM
 * state: { lastLever } carried between calls (mutated)
 */
export function composePilotInput({ mode, kb, dev, frame, forward, c, state }) {
  const fwd = [forward.x, -forward.z]; // pad (north, west)
  const right = [fwd[1], -fwd[0]];
  const camPitch = kb.pitch + (frame === 'camera' ? dev.pitch : 0);
  const camYaw = kb.yaw + (frame === 'camera' ? dev.yaw : 0);
  let tilt = [camPitch * fwd[0] + camYaw * right[0], camPitch * fwd[1] + camYaw * right[1]];
  let bodyTorque;

  if (frame === 'body' && (dev.pitch || dev.yaw)) {
    if (mode === 'direct' || mode === 'acro') {
      bodyTorque = [0, dev.pitch, dev.yaw];
    } else {
      // +pitch (about body y) leans toward -z_h; +yaw (about body z) toward +y_h,
      // with y_h = (0, cos psi, sin psi), z_h = (0, -sin psi, cos psi).
      const psi = Math.atan2(c[7], c[4]);
      const s = Math.sin(psi);
      const k = Math.cos(psi);
      tilt = [tilt[0] + dev.pitch * s + dev.yaw * k, tilt[1] - dev.pitch * k + dev.yaw * s];
    }
  }
  const m = Math.hypot(tilt[0], tilt[1]);
  if (m > 1) tilt = [tilt[0] / m, tilt[1] / m];

  const input = { mode, tilt, roll: -clamp1(kb.roll + dev.roll), bodyTorque };
  const rate = clamp1(kb.climb + dev.climb);
  const lever = dev.throttle;

  if (mode === 'assist') {
    let climb = rate;
    if (lever !== null && lever !== undefined && Math.abs(rate) < 0.02) {
      const x = lever * 2 - 1;
      climb = Math.abs(x) < LEVER_DETENT ? 0 : (x - Math.sign(x) * LEVER_DETENT) / (1 - LEVER_DETENT);
    }
    input.climb = climb;
  } else {
    input.throttleRate = rate;
    if (lever !== null && lever !== undefined && (state.lastLever === null || Math.abs(lever - state.lastLever) > LEVER_PICKUP)) {
      input.throttleSet = lever;
      state.lastLever = lever;
    }
  }
  if (lever === null || lever === undefined) state.lastLever = null;
  return input;
}
