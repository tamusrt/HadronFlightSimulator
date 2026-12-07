// Headless checks for the keyboard keymap and the controller pipeline: mapping curves, pilot input
// composition and its thruster mapping, throttle lever, binding detection,
// and WebHID report decoding.  `npm test`
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };

const { InputMapping, BindListener } = await import('../src/input/mapping.js');
const { composePilotInput } = await import('../src/input/pilot.js');
const { HidJoystick } = await import('../src/input/hid.js');
const { FlightComputer, allocateRcs, directTorque } = await import('../src/sim/flightComputer.js');
const { Vehicle, quat, mat3, Simulator, defaultSimulatorConfig, defaultVehicleParams, lowestFootHeight } = await import('../src/physics/index.js');
const { Keyboard } = await import('../src/input/keyboard.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };
const near = (a, b, tol = 1e-9, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} != ${b}`);

// ---------------------------------------------------------------- mapping
test('shape: deadzone, invert, expo, unipolar lever', () => {
  const b = { source: 'axis', deadzone: 0.1, expo: 0 };
  near(InputMapping.shape(b, 0.05, true), 0);
  near(InputMapping.shape(b, 1, true), 1);
  near(InputMapping.shape(b, -0.55, true), -0.5);
  near(InputMapping.shape({ ...b, invert: true }, 0.55, true), -0.5);
  near(InputMapping.shape({ ...b, deadzone: 0, expo: 1 }, 0.5, true), 0.125);
  const lever = { source: 'axis', deadzone: 0 };
  near(InputMapping.shape(lever, -1, false), 0);
  near(InputMapping.shape(lever, 1, false), 1);
  near(InputMapping.shape({ ...lever, invert: true }, -1, false), 1); // lever forward = -1 on many sticks
  near(InputMapping.shape({ source: 'button', deadzone: 0 }, 0.3, false), 0.3); // analog trigger
});

test('read: axes from two devices, button edges, suppression', () => {
  const m = new InputMapping();
  m.clearAll();
  m.bindAxis('pitch', { device: 'stick', source: 'axis', index: 1, invert: true });
  m.bindAxis('throttle', { device: 'quad', source: 'axis', index: 0, invert: false });
  m.bindButton('engine', { device: 'stick', index: 0 });
  const devs = new Map([
    ['stick', { axes: [0, -1], buttons: [1] }],
    ['quad', { axes: [0] }],
  ]);
  let r = m.read(devs);
  near(r.axes.pitch, 1);
  near(r.axes.throttle, 0.5);
  assert.deepEqual(r.actions, ['engine']);
  r = m.read(devs);
  assert.deepEqual(r.actions, [], 'held button fires once');
  devs.get('stick').buttons[0] = 0; m.read(devs);
  devs.get('stick').buttons[0] = 1;
  assert.deepEqual(m.read(devs, { suppressActions: true }).actions, []);
  devs.delete('quad');
  assert.equal(m.read(devs).axes.throttle, null, 'disconnected lever reads null');
});

test('mapping persists to storage', () => {
  const m2 = new InputMapping();
  assert.equal(m2.map.axes.pitch.device, 'stick');
});

test('BindListener: largest moved axis, sign, buttons, ignores resting offsets', () => {
  const devs = [{ key: 'a', axes: [0, -1, 0], buttons: [0, 0] }];
  const l = new BindListener('axis', devs);
  assert.equal(l.check(devs), null);
  devs[0].axes = [0.2, -1, -0.9];
  assert.deepEqual(l.check(devs), { device: 'a', source: 'axis', index: 2, delta: -0.9 });
  const lb = new BindListener('button', devs);
  devs[0].buttons = [0, 1];
  devs[0].axes = [1, 1, 1];
  assert.equal(lb.check(devs).index, 1);
  assert.equal(lb.check(devs).source, 'button');
});

// ---------------------------------------------------------------- pilot -> thrusters
const vehicle = new Vehicle();
const mp = vehicle.massProperties(vehicle.wetMass);
const zero = { pitch: 0, yaw: 0, roll: 0, climb: 0 };
const upright = quat.dcm([1, 0, 0, 0]);
const north = { x: 1, z: 0 }; // camera looking north
const rcsFor = (dev, frame, c = upright) => {
  const input = composePilotInput({ mode: 'direct', kb: zero, dev: { ...zero, throttle: null, ...dev }, frame, forward: north, c, state: { lastLever: null } });
  const u = allocateRcs(vehicle, mp, directTorque(c, input.tilt, input.roll, input.bodyTorque));
  return Object.fromEntries(['+Y', '-Y', '+Z', '-Z'].map((n, i) => [n, +u[i].toFixed(3)]));
};
const strongest = (u) => Object.entries(u).sort((a, b) => b[1] - a[1])[0][0];

test('body frame: pitch fires the Z pair, yaw the Y pair', () => {
  assert.equal(strongest(rcsFor({ pitch: 1 }, 'body')), '+Z');
  assert.equal(strongest(rcsFor({ pitch: -1 }, 'body')), '-Z');
  assert.equal(strongest(rcsFor({ yaw: 1 }, 'body')), '-Y');
  assert.equal(strongest(rcsFor({ yaw: -1 }, 'body')), '+Y');
  // Half pitch: +Z dominant; the Y pair only trims the +Z skew's roll/yaw moments.
  const p = rcsFor({ pitch: 0.5 }, 'body');
  assert.ok(p['+Z'] > 0.4 && p['-Z'] === 0 && p['+Y'] < p['+Z'] / 3 && p['-Y'] < p['+Z'] / 3, JSON.stringify(p));
});

test('roll right (clockwise) fires the Z pair, left the Y pair', () => {
  const r = rcsFor({ roll: 1 }, 'body');
  assert.ok(r['+Z'] > 0.2 && r['-Z'] > 0.2 && r['+Y'] < 0.05 && r['-Y'] < 0.05, JSON.stringify(r));
  const l = rcsFor({ roll: -1 }, 'body');
  assert.ok(l['+Y'] > 0.2 && l['-Y'] > 0.2 && l['+Z'] < 0.05 && l['-Z'] < 0.05, JSON.stringify(l));
});

test('camera frame: stick forward leans toward the camera direction', () => {
  // Looking north (upright, body axes = pad axes): forward leans the top north
  // = rotation about +z -> the -Y thruster; right leans east (-Z) = rotation
  // about +y -> the +Z thruster.
  assert.equal(strongest(rcsFor({ pitch: 1 }, 'camera')), '-Y');
  assert.equal(strongest(rcsFor({ yaw: 1 }, 'camera')), '+Z');
});

test('stabilized body frame tilt matches the direct-mode lean direction', () => {
  // Assist with body pitch +: desired lean must be toward -z_body (heading frame).
  const input = composePilotInput({ mode: 'assist', kb: zero, dev: { ...zero, pitch: 1, throttle: null }, frame: 'body', forward: north, c: upright, state: { lastLever: null } });
  near(input.tilt[0], 0, 1e-12);
  near(input.tilt[1], -1, 1e-12); // west component -1 = toward -Z
  // Rolled 90 deg about x: body z now points pad -Y, so lean -z_body = +north.
  const c = quat.dcm(quat.fromDelta([Math.PI / 2, 0, 0]));
  const r = composePilotInput({ mode: 'assist', kb: zero, dev: { ...zero, pitch: 1, throttle: null }, frame: 'body', forward: north, c, state: { lastLever: null } });
  near(r.tilt[0], 1, 1e-9);
  near(r.tilt[1], 0, 1e-9);
});

test('throttle lever: angle/acro pickup, assist centre detent', () => {
  const state = { lastLever: null };
  const mk = (mode, throttle, climb = 0) => composePilotInput({ mode, kb: { ...zero, climb }, dev: { ...zero, throttle }, frame: 'camera', forward: north, c: upright, state });
  assert.equal(mk('angle', 0.6).throttleSet, 0.6);
  assert.equal(mk('angle', 0.6).throttleSet, undefined, 'unchanged lever lets the keyboard work');
  assert.equal(mk('acro', 0.7).throttleSet, 0.7);
  assert.equal(mk('assist', 0.5).climb, 0);
  assert.equal(mk('assist', 0.53).climb, 0);
  near(mk('assist', 1).climb, 1);
  near(mk('assist', 0).climb, -1);
  near(mk('assist', 0.0, 1).climb, 1, 1e-12, 'keyboard climb overrides the lever');
});

// ---------------------------------------------------------------- WebHID decoding
// A typical stick: Application{ Physical{ X10 Y10 Hat4 Rz8 }, Buttons8, Slider8, Buttons4, pad4 }.
const U = (page, id) => (page << 16) | id;
const item = (o) => ({ isConstant: false, isArray: false, isRange: false, usages: [], reportCount: 1, ...o });
const fakeDevice = {
  vendorId: 0x46d, productId: 0xc215, productName: 'Test Stick', opened: true,
  listeners: [],
  addEventListener(t, f) { this.listeners.push(f); },
  removeEventListener() {},
  collections: [{
    usagePage: 1, usage: 4,
    children: [{ usagePage: 1, usage: 1, children: [], inputReports: [{ reportId: 0, items: [
      item({ usages: [U(1, 0x30), U(1, 0x31)], reportSize: 10, reportCount: 2, logicalMinimum: 0, logicalMaximum: 1023 }),
      item({ usages: [U(1, 0x39)], reportSize: 4, logicalMinimum: 0, logicalMaximum: 7 }),
      item({ usages: [U(1, 0x35)], reportSize: 8, logicalMinimum: 0, logicalMaximum: 255 }),
    ] }] }],
    inputReports: [{ reportId: 0, items: [
      item({ isRange: true, usageMinimum: U(9, 1), usageMaximum: U(9, 8), reportSize: 1, reportCount: 8, logicalMinimum: 0, logicalMaximum: 1 }),
      item({ usages: [U(1, 0x36)], reportSize: 8, logicalMinimum: 0, logicalMaximum: 255 }),
      item({ isRange: true, usageMinimum: U(9, 9), usageMaximum: U(9, 12), reportSize: 1, reportCount: 4, logicalMinimum: 0, logicalMaximum: 1 }),
      item({ isConstant: true, reportSize: 4, reportCount: 1 }),
    ] }],
  }],
};
function packReport(fields) { // [value, bits] in order
  const bytes = new Uint8Array(7);
  let off = 0;
  for (const [v, n] of fields) { for (let b = 0; b < n; b++, off++) if ((v >> b) & 1) bytes[off >> 3] |= 1 << (off & 7); }
  return new DataView(bytes.buffer);
}

test('HID: layout from nested collections', () => {
  const j = new HidJoystick(fakeDevice);
  assert.deepEqual(j.axisNames, ['X', 'Y', 'Hat X', 'Hat Y', 'Rz', 'Slider']);
  assert.equal(j.buttonCount, 12);
});

test('HID: report decode (axes, hat, buttons, layout check)', () => {
  const j = new HidJoystick(fakeDevice);
  const data = packReport([[1023, 10], [0, 10], [2, 4], [128, 8], [0b10000001, 8], [255, 8], [0b0100, 4], [0, 4]]);
  j.decode(0, data);
  near(j.axes[0], 1); near(j.axes[1], -1);
  assert.deepEqual([j.axes[2], j.axes[3]], [1, 0], 'hat east');
  near(j.axes[4], (128 / 255) * 2 - 1, 1e-12);
  near(j.axes[5], 1);
  assert.deepEqual(j.buttons, [1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0]);
  assert.equal(j.layoutWarning, false);
  j.decode(0, packReport([[0, 10], [0, 10], [15, 4], [0, 8], [0, 8], [0, 8], [0, 4], [0, 4]]));
  assert.deepEqual([j.axes[2], j.axes[3]], [0, 0], 'hat null state centres');
});

test('HID: signed axes', () => {
  const dev = { ...fakeDevice, listeners: [], collections: [{ usagePage: 1, usage: 4, children: [], inputReports: [{ reportId: 1, items: [
    item({ usages: [U(1, 0x30)], reportSize: 16, logicalMinimum: -32768, logicalMaximum: 32767 }),
    item({ usages: [U(2, 0xbb)], reportSize: 16, logicalMinimum: -32768, logicalMaximum: 32767 }),
  ] }] }] };
  const j = new HidJoystick(dev);
  assert.deepEqual(j.axisNames, ['X', 'Throttle']);
  const b = new DataView(new ArrayBuffer(4));
  b.setInt16(0, -32768, true); b.setInt16(2, 32767, true);
  j.decode(1, b);
  near(j.axes[0], -1); near(j.axes[1], 1);
});

// ---------------------------------------------------------------- keyboard
function fakeKeyboard() {
  const listeners = {};
  const target = { addEventListener: (t, f) => (listeners[t] = f) };
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const kb = new Keyboard(target, storage);
  const ev = (code, extra = {}) => ({ code, repeat: false, ctrlKey: false, metaKey: false, prevented: false, preventDefault() { this.prevented = true; }, ...extra });
  const press = (code, extra) => { const e = ev(code, extra); listeners.keydown(e); return e; };
  const release = (code) => listeners.keyup(ev(code));
  return { kb, press, release, storage };
}

test('keyboard: defaults are minimal', () => {
  const { kb, press, release } = fakeKeyboard();
  const bound = Object.entries(kb.map.actions).filter(([, c]) => c.length).map(([id, c]) => `${id}:${c}`);
  assert.deepEqual(bound.sort(), ['engine:Space', 'pause:Escape', 'reset:Backspace']);
  let e = press('Space');
  release('Space');
  assert.deepEqual(kb.actions(), ['engine']);
  assert.ok(e.prevented, 'Space kept from the browser (no page scroll)');
  press('ShiftLeft');
  assert.equal(kb.axes(0.1).climb, 1);
  release('ShiftLeft');
  press('KeyC');
  assert.equal(kb.axes(0.1).climb, -1);
  release('KeyC');
  assert.equal(press('KeyS', { ctrlKey: true }).prevented, false, 'Ctrl shortcuts pass through when Ctrl is unbound');
  release('KeyS');
  for (const code of ['KeyT', 'KeyR', 'ControlLeft', 'KeyM', 'F9', 'CapsLock', 'Comma']) {
    e = press(code);
    release(code);
    assert.equal(e.prevented, false, `${code} is not bound`);
  }
  assert.deepEqual(kb.actions(), []);
  press('Space', { repeat: true });
  assert.deepEqual(kb.actions(), [], 'auto-repeat does not re-fire');
});

test('keyboard: an old saved keymap with Ctrl throttle-down moves to C', () => {
  const mem = new Map([['hadron-keymap-v2', JSON.stringify({ axes: { climb: { pos: ['ShiftLeft'], neg: ['ControlLeft'] } }, actions: {} })]]);
  const kb = new Keyboard(null, { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) });
  assert.deepEqual(kb.map.axes.climb.neg, ['KeyC']);
});

test('keyboard: ramp, diagonal, release', () => {
  const { kb, press, release } = fakeKeyboard();
  press('KeyW');
  near(kb.axes(0.1).pitch, 0.6, 1e-12, 'ramps in');
  near(kb.axes(0.1).pitch, 1, 1e-12, 'saturates');
  press('KeyD');
  const a = kb.axes(1);
  near(Math.hypot(a.pitch, a.yaw), 1, 1e-12, 'diagonal capped');
  release('KeyW'); release('KeyD');
  near(kb.axes(0.05).yaw, 0, 1e-12, 'release snaps back 3x faster');
  press('KeyQ');
  near(kb.axes(0.1).roll, -0.6, 1e-12);
});

test('keyboard: rebinding moves keys, persists, resets', () => {
  const { kb, press, storage } = fakeKeyboard();
  const taken = kb.bind({ kind: 'action', id: 'cut' }, 0, 'Space');
  assert.deepEqual(taken, [{ kind: 'action', id: 'engine' }]);
  assert.deepEqual(kb.keysFor('engine'), []);
  press('Space');
  assert.deepEqual(kb.actions(), ['cut']);
  kb.bind({ kind: 'axis', id: 'pitch', side: 'pos' }, 1, 'ArrowUp');
  kb.bind({ kind: 'axis', id: 'pitch', side: 'pos' }, 1, 'KeyI');
  assert.deepEqual(kb.map.axes.pitch.pos, ['KeyW', 'KeyI'], 'two slots, replaced');
  kb.bind({ kind: 'axis', id: 'yaw', side: 'neg' }, 0, 'KeyW');
  assert.deepEqual(kb.map.axes.pitch.pos, ['KeyI']);
  kb.bind({ kind: 'action', id: 'camera' }, 0, 'KeyV');
  const again = new Keyboard(null, storage);
  assert.deepEqual(again.map.axes.yaw.neg, ['KeyW', 'KeyA'], 'saved');
  assert.deepEqual(again.keysFor('cut'), ['Space']);
  assert.deepEqual(again.keysFor('camera'), ['KeyV']);
  kb.resetDefaults();
  assert.deepEqual(kb.keysFor('engine'), ['Space']);
  assert.deepEqual(kb.keysFor('camera'), []);
  kb.unbind({ kind: 'axis', id: 'climb', side: 'neg' }, 0);
  assert.equal(kb.ctrlBound, false);
});

// ---------------------------------------------------------------- acro
test('acro: tracks commanded rate, holds attitude when centred', () => {
  const sim = new Simulator(defaultVehicleParams(), { ...defaultSimulatorConfig(), windEnabled: false });
  const fc = new FlightComputer(sim);
  const run = (seconds, input) => {
    for (let i = 0; i < seconds * 500; i++) {
      if (i % 5 === 0) sim.setThrottle(fc.update(input, 0.01));
      sim.tick();
    }
  };
  const hover = (extra = {}) => ({ mode: 'angle', tilt: [0, 0], roll: 0, throttleRate: 0, ...extra });
  fc.ignite();
  fc.manualThrottle = 0.9;
  run(1.5, hover()); // off the pad
  assert.ok(lowestFootHeight(sim.state, sim.vehicle) > 0.3, 'airborne');
  const acro = (tilt, roll = 0) => ({ mode: 'acro', tilt, roll, throttleRate: 0 });
  // Lean north at half stick: rate settles at half the acro rate about the
  // axis that tips the top north (up x north = pad +Z).
  run(1.2, acro([0.5, 0]));
  const c = quat.dcm(sim.state.q);
  const wPad = mat3.mulV(c, sim.state.w);
  const want = 0.5 * fc.cfg.acroRateDeg * Math.PI / 180;
  near(wPad[2], want, 0.08 * want, 'pitch rate about pad +Z');
  near(wPad[1], 0, 0.1 * want, 'no cross-rate');
  // Centre the stick: rates go to zero and the tilt stays where it was.
  run(0.8, acro([0, 0]));
  const tilt0 = Math.acos(quat.dcm(sim.state.q)[0]);
  assert.ok(tilt0 > 0.15, `still tilted (${(tilt0 * 180 / Math.PI).toFixed(1)} deg)`);
  run(1.0, acro([0, 0]));
  const tilt1 = Math.acos(quat.dcm(sim.state.q)[0]);
  assert.ok(Math.hypot(...sim.state.w) < 0.03, `rates nulled ${Math.hypot(...sim.state.w)}`);
  near(tilt1, tilt0, 0.03, 'attitude held');
  // Roll stick: CW from above = negative body x rate.
  run(3.0, acro([0, 0], -1));
  near(sim.state.w[0], -fc.cfg.acroRollRateDeg * Math.PI / 180, 0.15, 'roll rate');
});

// ---------------------------------------------------------------- touch sticks and phone tilt
const { stickValue, STICK_RADIUS } = await import('../src/input/touch.js');
const { deviceUp, toScreen, screenDown, tiltAxes } = await import('../src/input/gyro.js');

test('touch stick: deadzone, full throw clamps to the circle, screen-down is negative', () => {
  assert.deepEqual(stickValue(2, -2), { x: 0, y: 0 });
  const up = stickValue(0, -STICK_RADIUS * 2, { expo: 0 });
  near(up.x, 0);
  near(up.y, 1);
  const diag = stickValue(STICK_RADIUS, STICK_RADIUS, { expo: 0 });
  near(Math.hypot(diag.x, diag.y), 1, 1e-12, 'diagonal clamped');
  assert.ok(diag.x > 0 && diag.y < 0);
  const half = stickValue(STICK_RADIUS / 2, 0, { deadzone: 0, expo: 0.5 });
  near(half.x, 0.5 * 0.5 + 0.5 * 0.125, 1e-12, 'expo');
});

test('gyro: device up vector from beta / gamma', () => {
  const v = (a, b) => a.forEach((x, i) => near(x, b[i], 1e-12));
  v(deviceUp(0, 0), [0, 0, 1]); // flat, screen up
  v(deviceUp(90, 0), [0, 1, 0]); // portrait upright
  v(deviceUp(0, 90), [-1, 0, 0]); // gamma +90: right edge down
  // Landscape with the top edge to the left (angle 90) stood upright has its
  // right edge up (gamma -90); down must come out down the screen.
  v(toScreen([-1, 0, 0], 90), [0, -1, 0]);
  v(screenDown(0, -90, 90), [0, -1, 0]);
  v(screenDown(0, 90, 270), [0, -1, 0]);
});

test('gyro: tilt axes relative to the neutral grip, in portrait and both landscapes', () => {
  const deg = Math.PI / 180;
  // Down vector for a grip `back` degrees from upright (screen tipped up) and `right` degrees right edge low.
  const grip = (back, right) => {
    const b = back * deg;
    const r = right * deg;
    return [Math.sin(r), -Math.cos(r) * Math.cos(b), -Math.cos(r) * Math.sin(b)];
  };
  const neutral = grip(40, 0);
  const opts = { range: 20, deadzone: 0 };
  let a = tiltAxes(grip(50, 0), neutral, opts);
  near(a.pitch, 0.5, 1e-9, 'top away = forward');
  near(a.yaw, 0, 1e-9);
  a = tiltAxes(grip(40, -10), neutral, opts);
  near(a.yaw, -0.5, 1e-9, 'left edge low = left');
  a = tiltAxes(grip(0, 0), neutral, opts);
  near(a.pitch, -1, 1e-9, 'clamped');
  assert.equal(tiltAxes(grip(41, 1), neutral, { range: 20, deadzone: 1.5 }).pitch, 0, 'deadzone');
  near(tiltAxes(grip(50, 0), neutral, { ...opts, invertPitch: true }).pitch, -0.5);
  // The same physical motion through the event path in each screen rotation:
  // phone held 40° back from upright, then tipped 10° further (top away).
  for (const angle of [0, 90, 270]) {
    // Device orientation for "screen tipped back by t" in this rotation: rotate
    // the screen-frame up vector back into device axes and solve beta / gamma.
    const toDevice = (s) => toScreen(s, -angle);
    const euler = (up) => {
      const beta = Math.asin(Math.max(-1, Math.min(1, up[1]))) / deg;
      const gamma = Math.atan2(-up[0], up[2]) / deg;
      return [beta, gamma];
    };
    const upFor = (back, right) => toDevice(grip(back, right).map((x) => -x));
    const n = screenDown(...euler(upFor(40, 0)), angle);
    const f = screenDown(...euler(upFor(50, 0)), angle);
    const r = screenDown(...euler(upFor(40, 10)), angle);
    near(tiltAxes(f, n, opts).pitch, 0.5, 1e-9, `forward @${angle}`);
    near(tiltAxes(r, n, opts).yaw, 0.5, 1e-9, `right @${angle}`);
  }
});

console.log(`${passed} passed`);
