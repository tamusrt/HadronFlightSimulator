// On-screen controls for phones and tablets: two floating thumbsticks and a
// few buttons. A stick is centred wherever the thumb lands in its half of
// the screen, and springs back when the thumb lifts.
//
//   left stick:  up / down = climb (Assist) or throttle rate (other modes),
//                left / right = roll (right = clockwise seen from above)
//   right stick: pitch / yaw, camera-relative like the keyboard
//
// The strip between the two halves is left to the camera (drag to orbit,
// pinch to zoom). Axes come out in the keyboard's shape and are added to it.

export const STICK_RADIUS = 58; // [CSS px] full deflection

/**
 * Thumb offset [px] -> stick axes in -1..1: clamped to the unit circle,
 * radial deadzone, then a cubic expo on each axis. y is screen-down.
 */
export function stickValue(dx, dy, { radius = STICK_RADIUS, deadzone = 0.08, expo = 0.25 } = {}) {
  let x = dx / radius;
  let y = -dy / radius;
  const m = Math.hypot(x, y);
  if (m > 1) {
    x /= m;
    y /= m;
  }
  const r = Math.min(1, m);
  if (r <= deadzone) return { x: 0, y: 0 };
  const k = (r - deadzone) / (1 - deadzone) / r;
  x *= k;
  y *= k;
  const curve = (v) => (1 - expo) * v + expo * v * v * v;
  return { x: curve(x), y: curve(y) };
}

const el = (tag, cls, parent, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  parent?.appendChild(e);
  return e;
};

class Stick {
  constructor(zone, label) {
    this.zone = zone;
    this.base = el('div', 'tc-base', zone);
    this.knob = el('div', 'tc-knob', this.base);
    this.hint = el('div', 'tc-hint', zone, label);
    this.id = null;
    this.value = { x: 0, y: 0 };
    zone.addEventListener('pointerdown', (e) => this.down(e));
    zone.addEventListener('pointermove', (e) => this.move(e));
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) zone.addEventListener(ev, (e) => this.up(e));
  }

  down(e) {
    if (this.id !== null || e.target.closest('.tc-btn')) return;
    e.preventDefault();
    this.id = e.pointerId;
    this.zone.setPointerCapture?.(e.pointerId);
    const r = this.zone.getBoundingClientRect();
    this.ox = e.clientX;
    this.oy = e.clientY;
    this.base.style.left = `${e.clientX - r.left}px`;
    this.base.style.top = `${e.clientY - r.top}px`;
    this.zone.classList.add('active');
    this.set(0, 0);
  }

  move(e) {
    if (e.pointerId !== this.id) return;
    e.preventDefault();
    this.set(e.clientX - this.ox, e.clientY - this.oy);
  }

  up(e) {
    if (e.pointerId !== this.id) return;
    this.id = null;
    this.zone.classList.remove('active');
    this.set(0, 0);
  }

  set(dx, dy) {
    const m = Math.hypot(dx, dy);
    const s = m > STICK_RADIUS ? STICK_RADIUS / m : 1;
    this.knob.style.transform = `translate(${dx * s}px, ${dy * s}px)`;
    this.value = stickValue(dx, dy);
  }

  release() {
    if (this.id !== null) this.up({ pointerId: this.id });
  }
}

export class TouchControls {
  /**
   * onAction(id): 'engine' | 'camera' | 'pause' | 'reset' | 'menu' | 'recenter' | 'gyro' | 'fullscreen'
   */
  constructor(root, onAction) {
    this.enabled = false;
    this.root = root;
    root.innerHTML = '';
    const left = el('div', 'tc-zone tc-left', root);
    const right = el('div', 'tc-zone tc-right', root);
    this.left = new Stick(left, 'THROTTLE · ROLL');
    this.right = new Stick(right, 'TILT');

    // Flight buttons fire on pointerup: iOS sends no click for a tap while
    // another finger is down (a thumb on a stick). TILT and full screen fire
    // on click, the only events iOS accepts for a permission prompt or full
    // screen; they are pressed with the sticks idle.
    const CLICK_ONLY = new Set(['gyro', 'fullscreen']);
    const btn = (parent, id, text, title) => {
      const b = el('button', `tc-btn tc-${id}`, parent, text);
      b.title = title;
      b.dataset.action = id;
      let down = null;
      const lift = () => {
        down = null;
        b.classList.remove('pressed');
      };
      b.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        down = e.pointerId;
        b.classList.add('pressed');
      });
      b.addEventListener('pointerup', (e) => {
        if (e.pointerId !== down) return;
        lift();
        if (!CLICK_ONLY.has(id)) onAction(id);
      });
      b.addEventListener('pointercancel', lift);
      b.addEventListener('pointerleave', lift);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        b.blur();
        // detail 0: keyboard activation, which sends no pointer events.
        if (CLICK_ONLY.has(id) || e.detail === 0) onAction(id);
      });
      return b;
    };
    const lcol = el('div', 'tc-col tc-col-left', root);
    const rcol = el('div', 'tc-col tc-col-right', root);
    this.buttons = {
      pause: btn(lcol, 'pause', 'II', 'Pause'),
      gyro: btn(lcol, 'gyro', 'TILT', 'Steer by tilting the phone'),
      recenter: btn(lcol, 'recenter', 'CENTER', 'Hold the phone how you like it, then tap to make that level'),
      engine: btn(rcol, 'engine', 'ENGINE', 'Engine on / off'),
      camera: btn(rcol, 'camera', 'CAM', 'Next camera'),
    };
    const top = el('div', 'tc-top', root);
    this.buttons.fullscreen = btn(top, 'fullscreen', '⛶', 'Full screen');
    this.buttons.reset = btn(top, 'reset', '↺', 'Reset (revert flight)');
    this.buttons.menu = btn(top, 'menu', '☰', 'Map, camera, settings, help');
    if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) this.buttons.fullscreen.classList.add('hidden');
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setEnabled(on) {
    this.enabled = on;
    this.root.classList.toggle('hidden', !on);
    if (!on) {
      this.left.release();
      this.right.release();
    }
  }

  /** Button states from the app. */
  sync({ engineOn, gyroOn, paused, menuOpen }) {
    const text = (b, t) => {
      if (b.textContent !== t) b.textContent = t;
    };
    this.buttons.engine.classList.toggle('on', !!engineOn);
    text(this.buttons.engine, engineOn ? 'CUT' : 'ENGINE');
    this.buttons.gyro.classList.toggle('on', !!gyroOn);
    this.buttons.recenter.classList.toggle('hidden', !gyroOn);
    this.buttons.pause.classList.toggle('on', !!paused);
    this.buttons.menu.classList.toggle('on', !!menuOpen);
    text(this.right.hint, gyroOn ? 'TILT (+ PHONE)' : 'TILT');
  }

  /** Pilot axes in the keyboard's shape. */
  axes() {
    if (!this.enabled) return { pitch: 0, yaw: 0, roll: 0, climb: 0 };
    const l = this.left.value;
    const r = this.right.value;
    return { pitch: r.y, yaw: r.x, roll: l.x, climb: l.y };
  }
}

/** Coarse pointer and no hover: a phone or tablet. */
export function isTouchDevice() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(hover: hover)').matches;
}
