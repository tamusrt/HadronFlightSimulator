// Axis/button mapping from controller devices to pilot inputs.
//
// A binding names a device (by key), a source (axis or button) and an index,
// so one mapping can mix devices, e.g. a stick plus a separate throttle
// quadrant. Saved in localStorage.
//
// Pilot axes (all outputs after invert, deadzone and expo):
//   pitch, yaw   -1..1  stick; how they steer depends on `frame` (below)
//   roll         -1..1  positive = clockwise seen from above (twist right)
//   throttle      0..1  absolute lever -> main engine (null if unbound)
//   climb        -1..1  spring-centred climb / throttle-rate input
//
// frame 'camera': pitch/yaw lean the vehicle toward/right of the camera.
// frame 'body':   pitch/yaw are rotations about the body Y/Z axes, i.e. the
//                 +Z/-Z and -Y/+Y thruster pairs (see THRUSTER_NOTES).

import { ACTIONS } from './actions.js';

const STORAGE_KEY = 'hadron-input-map-v1';

export const AXIS_ACTIONS = [
  { id: 'pitch', label: 'Pitch', bipolar: true },
  { id: 'yaw', label: 'Yaw', bipolar: true },
  { id: 'roll', label: 'Roll', bipolar: true },
  { id: 'throttle', label: 'Throttle (lever)', bipolar: false },
  { id: 'climb', label: 'Climb / throttle rate', bipolar: true },
];

export const BUTTON_ACTIONS = ACTIONS.filter((a) => a.pad);

/** What moving each axis in its positive direction should do. */
export function axisPrompt(id, frame) {
  const body = frame === 'body';
  return {
    pitch: body ? 'Move PITCH positive: +rotation about body Y (fires +Z thruster)' : 'Push PITCH forward: lean away from the camera',
    yaw: body ? 'Move YAW positive: +rotation about body Z (fires −Y thruster)' : 'Push YAW right: lean to the right of the screen',
    roll: 'Twist / roll RIGHT: clockwise seen from above',
    throttle: 'Push the THROTTLE lever to FULL',
    climb: 'Push CLIMB up',
  }[id];
}

export const THRUSTER_NOTES = {
  camera: {
    pitch: 'leans toward / away from the camera',
    yaw: 'leans left / right on screen',
    roll: 'right → ±Z pair, left → ±Y pair',
  },
  body: {
    pitch: '+ → +Z thruster, − → −Z thruster',
    yaw: '+ → −Y thruster, − → +Y thruster',
    roll: 'right → ±Z pair, left → ±Y pair',
  },
};

const emptyMap = () => ({ frame: 'camera', axes: {}, buttons: {} });

export class InputMapping {
  constructor() {
    try {
      this.map = { ...emptyMap(), ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
    } catch {
      this.map = emptyMap();
    }
    this.prevPressed = {};
  }

  save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.map));
  }

  get frame() {
    return this.map.frame;
  }

  set frame(f) {
    this.map.frame = f;
    this.save();
  }

  get empty() {
    return Object.keys(this.map.axes).length === 0 && Object.keys(this.map.buttons).length === 0;
  }

  bindAxis(action, binding) {
    const isThrottle = action === 'throttle';
    this.map.axes[action] = { deadzone: isThrottle ? 0.02 : 0.08, expo: 0, ...binding };
    this.save();
  }

  bindButton(action, binding) {
    this.map.buttons[action] = binding;
    this.save();
  }

  clear(kind, action) {
    delete this.map[kind][action];
    this.save();
  }

  clearAll() {
    const frame = this.map.frame;
    this.map = { ...emptyMap(), frame };
    this.save();
  }

  /** Standard-mapping gamepad: same layout as the built-in keyboard scheme. */
  applyGamepadDefaults(device) {
    const d = device.key;
    this.map.frame = 'camera';
    this.map.axes = {
      pitch: { device: d, source: 'axis', index: 1, invert: true, deadzone: 0.1, expo: 0.3 },
      yaw: { device: d, source: 'axis', index: 0, invert: false, deadzone: 0.1, expo: 0.3 },
      roll: { device: d, source: 'axis', index: 2, invert: false, deadzone: 0.12, expo: 0 },
      climb: { device: d, source: 'axis', index: 3, invert: true, deadzone: 0.12, expo: 0 },
    };
    this.map.buttons = {
      engine: { device: d, index: 0 },
      cut: { device: d, index: 1 },
      modeCycle: { device: d, index: 2 },
      camera: { device: d, index: 3 },
      pause: { device: d, index: 9 },
    };
    this.save();
  }

  /** Guess for a flight stick: X/Y on yaw/pitch, twist on roll, slider on throttle. */
  applyJoystickDefaults(device) {
    const d = device.key;
    const names = device.axisNames ?? [];
    const find = (...want) => names.findIndex((n) => want.includes(n));
    const ax = (index, invert, extra = {}) => (index >= 0 && index < device.axes.length ? { device: d, source: 'axis', index, invert, deadzone: 0.06, expo: 0.2, ...extra } : null);
    const x = names.length ? find('X') : 0;
    const y = names.length ? find('Y') : 1;
    const twist = names.length ? find('Rz', 'Rudder') : device.axes.length > 3 ? 5 : -1;
    const lever = names.length ? find('Throttle', 'Slider', 'Z') : 2;
    const axes = {
      yaw: ax(x, false),
      pitch: ax(y, true),
      roll: ax(twist, false),
      throttle: ax(lever, true, { deadzone: 0.02, expo: 0 }),
    };
    this.map.axes = Object.fromEntries(Object.entries(axes).filter(([, b]) => b));
    this.map.buttons = { engine: { device: d, index: 0 }, cut: { device: d, index: 1 } };
    this.save();
  }

  /** Raw source value: axes -1..1, buttons 0..1; null if unavailable. */
  static raw(binding, devices) {
    const dev = devices.get(binding.device);
    if (!dev) return null;
    const v = binding.source === 'button' ? dev.buttons[binding.index] : dev.axes[binding.index];
    return Number.isFinite(v) ? v : null;
  }

  /** Apply invert, deadzone and expo to one binding. */
  static shape(binding, raw, bipolar) {
    const button = binding.source === 'button';
    let v = raw;
    if (binding.invert) v = button ? 1 - v : -v;
    const dz = binding.deadzone ?? 0;
    if (!bipolar) {
      const u = button ? v : (v + 1) / 2;
      return Math.min(1, Math.max(0, (u - dz) / Math.max(1e-6, 1 - 2 * dz)));
    }
    const a = Math.abs(v);
    v = a < dz ? 0 : (Math.sign(v) * (a - dz)) / (1 - dz);
    const e = binding.expo ?? 0;
    v = (1 - e) * v + e * v * v * v;
    return Math.max(-1, Math.min(1, v));
  }

  /** Read all bindings: { axes, actions } where actions are button presses this frame. */
  read(devices, { suppressActions = false } = {}) {
    const axes = { pitch: 0, yaw: 0, roll: 0, climb: 0, throttle: null };
    for (const { id, bipolar } of AXIS_ACTIONS) {
      const b = this.map.axes[id];
      if (!b) continue;
      const raw = InputMapping.raw(b, devices);
      if (raw === null) continue;
      axes[id] = InputMapping.shape(b, raw, bipolar);
    }
    const actions = [];
    for (const { id } of BUTTON_ACTIONS) {
      const b = this.map.buttons[id];
      if (!b) continue;
      const dev = devices.get(b.device);
      const pressed = !!dev && (dev.buttons[b.index] ?? 0) > 0.5;
      if (pressed && !this.prevPressed[id] && !suppressActions) actions.push(id);
      this.prevPressed[id] = pressed;
    }
    return { axes, actions };
  }
}

/**
 * Detects the control a player moves: snapshot every device, then report
 * the first axis (or analog/digital button) to move > 0.5 from the snapshot,
 * or for kind 'button' the first newly pressed button.
 */
export class BindListener {
  constructor(kind, devices) {
    this.kind = kind;
    this.base = new Map();
    for (const d of devices) this.base.set(d.key, { axes: [...d.axes], buttons: [...d.buttons] });
  }

  check(devices) {
    let best = null;
    for (const d of devices) {
      const base = this.base.get(d.key);
      if (!base) {
        this.base.set(d.key, { axes: [...d.axes], buttons: [...d.buttons] });
        continue;
      }
      if (this.kind === 'axis') {
        d.axes.forEach((v, i) => {
          const delta = v - (base.axes[i] ?? v);
          if (Math.abs(delta) > 0.5 && (!best || Math.abs(delta) > Math.abs(best.delta))) best = { device: d.key, source: 'axis', index: i, delta };
        });
      }
      d.buttons.forEach((v, i) => {
        const delta = v - (base.buttons[i] ?? 0);
        if (delta > 0.5 && !best) best = { device: d.key, source: 'button', index: i, delta };
      });
    }
    return best;
  }
}
