// Keyboard -> pilot axes and one-shot actions, from a rebindable keymap
// (defaults in actions.js). Controllers are in devices.js and mapping.js.
//
// Axes (all -1..1): pitch (forward), yaw (right), roll (right = clockwise
// seen from above), climb. Pitch/yaw/roll ramp toward the keys instead of
// jumping, which makes small corrections possible with on/off keys. Climb is
// a rate already, so it does not ramp.

import { ACTIONS, DEFAULT_KEYMAP, KEY_AXES } from './actions.js';

const STORAGE_KEY = 'hadron-keymap-v2';
const RAMP = 6; // [1/s]
const SLOTS = 2;

const clone = (o) => JSON.parse(JSON.stringify(o));

export function defaultMap() {
  const p = DEFAULT_KEYMAP;
  const map = { axes: {}, actions: {} };
  for (const { id } of KEY_AXES) map.axes[id] = { pos: [...(p.axes[id]?.pos ?? [])], neg: [...(p.axes[id]?.neg ?? [])] };
  for (const { id } of ACTIONS) map.actions[id] = [...(p.actions[id] ?? [])];
  return map;
}

export class Keyboard {
  constructor(target = typeof window !== 'undefined' ? window : null, storage = globalThis.localStorage) {
    this.storage = storage;
    this.down = new Set();
    this.queue = [];
    this.ramped = { pitch: 0, yaw: 0, roll: 0 };
    this.capture = null; // (event) => true to consume (mapper)
    this.onChange = null;
    this.load();
    if (target) {
      target.addEventListener('keydown', (e) => this.keydown(e));
      target.addEventListener('keyup', (e) => this.down.delete(e.code));
      target.addEventListener('blur', () => this.down.clear());
    }
  }

  load() {
    let saved = null;
    try {
      saved = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? 'null');
    } catch {
      saved = null;
    }
    // Start from the defaults so actions added later get their default keys.
    const base = defaultMap();
    if (saved) {
      // Throttle-down used to default to Ctrl; move an untouched old default to C.
      const climb = saved.axes?.climb;
      if (climb?.neg?.length === 1 && climb.neg[0] === 'ControlLeft' && climb.pos?.[0] === 'ShiftLeft') climb.neg = ['KeyC'];
      for (const { id } of KEY_AXES) if (saved.axes?.[id]) base.axes[id] = saved.axes[id];
      for (const { id } of ACTIONS) if (saved.actions?.[id]) base.actions[id] = saved.actions[id];
    }
    this.map = base;
    this.index();
  }

  save() {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.map));
    this.index();
    this.onChange?.();
  }

  resetDefaults() {
    this.map = defaultMap();
    this.save();
  }

  /** code -> action ids, and the set of codes bound to anything. */
  index() {
    this.actionsByCode = new Map();
    this.bound = new Set();
    for (const [id, codes] of Object.entries(this.map.actions)) {
      for (const c of codes) {
        if (!this.actionsByCode.has(c)) this.actionsByCode.set(c, []);
        this.actionsByCode.get(c).push(id);
        this.bound.add(c);
      }
    }
    for (const a of Object.values(this.map.axes)) for (const c of [...a.pos, ...a.neg]) this.bound.add(c);
  }

  /** Where a key is used: [{ kind: 'axis'|'action', id, side? }]. */
  usesOf(code) {
    const out = [];
    for (const [id, a] of Object.entries(this.map.axes)) {
      if (a.pos.includes(code)) out.push({ kind: 'axis', id, side: 'pos' });
      if (a.neg.includes(code)) out.push({ kind: 'axis', id, side: 'neg' });
    }
    for (const [id, codes] of Object.entries(this.map.actions)) if (codes.includes(code)) out.push({ kind: 'action', id });
    return out;
  }

  /**
   * Put `code` in a slot. A key does one thing: it is removed from every
   * other binding first. Returns the bindings it was taken from.
   * target: { kind: 'axis', id, side: 'pos'|'neg' } or { kind: 'action', id }
   */
  bind(target, slot, code) {
    const taken = this.usesOf(code).filter((u) => !(u.kind === target.kind && u.id === target.id && u.side === target.side));
    for (const u of taken) this.remove(u, code);
    const list = this.list(target);
    const i = list.indexOf(code);
    if (i >= 0) list.splice(i, 1);
    list.splice(Math.min(slot, list.length), 0, code);
    list.length = Math.min(list.length, SLOTS);
    this.save();
    return taken;
  }

  unbind(target, slot) {
    this.list(target).splice(slot, 1);
    this.save();
  }

  list(t) {
    return t.kind === 'axis' ? this.map.axes[t.id][t.side] : this.map.actions[t.id];
  }

  remove(t, code) {
    const l = this.list(t);
    const i = l.indexOf(code);
    if (i >= 0) l.splice(i, 1);
  }

  keydown(e) {
    if (e.target && typeof HTMLInputElement !== 'undefined' && (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) return;
    if (e.metaKey) return;
    if (this.capture?.(e)) {
      e.preventDefault();
      return;
    }
    // Browser shortcuts (Ctrl+R, Ctrl+S...) pass through unless Ctrl is a flight key.
    if (e.ctrlKey && !this.ctrlBound) return;
    this.down.add(e.code);
    if (!e.repeat) for (const a of this.actionsByCode.get(e.code) ?? []) this.queue.push(a);
    // Bound keys never reach the browser (no Space scrolling...). With Ctrl
    // bound, Ctrl shortcuts are blocked too, except Ctrl+W/T/N (main.js guards unload).
    if (this.bound.has(e.code) || (e.ctrlKey && this.ctrlBound)) e.preventDefault();
  }

  /** True when Ctrl is used as a flight key (it then shadows Ctrl shortcuts). */
  get ctrlBound() {
    return this.bound.has('ControlLeft') || this.bound.has('ControlRight');
  }

  held(codes) {
    return codes.some((c) => this.down.has(c)) ? 1 : 0;
  }

  /** Pilot axes; dt [s] since the last call drives the ramp. */
  axes(dt = 1 / 60) {
    const target = {};
    for (const { id } of KEY_AXES) {
      const a = this.map.axes[id];
      target[id] = this.held(a.pos) - this.held(a.neg);
    }
    // Keyboard diagonals should not exceed full deflection.
    const m = Math.hypot(target.pitch, target.yaw);
    if (m > 1) {
      target.pitch /= m;
      target.yaw /= m;
    }
    const step = RAMP * dt;
    const out = { climb: target.climb };
    for (const id of ['pitch', 'yaw', 'roll']) {
      const goal = target[id];
      const cur = this.ramped[id];
      // Releasing or reversing snaps back faster than pressing builds up.
      const backing = cur !== 0 && (goal * cur < 0 || Math.abs(goal) < Math.abs(cur));
      const rate = backing ? step * 3 : step;
      this.ramped[id] = cur + Math.max(-rate, Math.min(rate, goal - cur));
      out[id] = this.ramped[id];
    }
    return out;
  }

  /** Drain one-shot actions. */
  actions() {
    const q = this.queue;
    this.queue = [];
    return q;
  }

  /** Labels-ready bindings for an action id (for help text and tooltips). */
  keysFor(id) {
    return this.map.actions[id] ?? [];
  }

  snapshot() {
    return clone(this.map);
  }
}
