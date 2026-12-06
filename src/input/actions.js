// One-shot actions, keyboard axes and the default keymap. Kept short on
// purpose: camera, mode, chart, trail and the rest live on the GUI. Keys are
// KeyboardEvent.code values (physical keys), so bindings keep their position
// on non-QWERTY layouts.

export const ACTIONS = [
  { id: 'engine', label: 'Engine on / off', pad: true },
  { id: 'cut', label: 'Cut engine', pad: true },
  { id: 'modeCycle', label: 'Next flight mode', pad: true },
  { id: 'camera', label: 'Next camera', pad: true },
  { id: 'pause', label: 'Pause', pad: true },
  { id: 'reset', label: 'Reset (revert flight)', pad: true },
];

/** Keyboard axes: a + and a − key set each (two slots per side). */
export const KEY_AXES = [
  { id: 'pitch', label: 'Pitch', pos: 'forward', neg: 'back' },
  { id: 'yaw', label: 'Yaw', pos: 'right', neg: 'left' },
  { id: 'roll', label: 'Roll', pos: 'right (CW)', neg: 'left (CCW)' },
  { id: 'climb', label: 'Throttle / climb', pos: 'up', neg: 'down' },
];

export const DEFAULT_KEYMAP = {
  axes: {
    pitch: { pos: ['KeyW'], neg: ['KeyS'] },
    yaw: { pos: ['KeyD'], neg: ['KeyA'] },
    roll: { pos: ['KeyE'], neg: ['KeyQ'] },
    climb: { pos: ['ShiftLeft'], neg: ['KeyC'] },
  },
  actions: {
    engine: ['Space'],
    pause: ['Escape'],
    reset: ['Backspace'],
  },
};

const NAMED = {
  Space: 'Space', Backspace: 'Backspace', Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', CapsLock: 'Caps Lock',
  ShiftLeft: 'L Shift', ShiftRight: 'R Shift', ControlLeft: 'L Ctrl', ControlRight: 'R Ctrl', AltLeft: 'L Alt', AltRight: 'R Alt',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
  Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`',
  PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home', End: 'End', Insert: 'Ins', Delete: 'Del',
};

let layoutMap = null;
/** Ask the browser for the user's layout labels (Chrome); falls back to QWERTY names. */
export async function loadKeyboardLayout() {
  try {
    layoutMap = await navigator.keyboard?.getLayoutMap?.();
  } catch {
    layoutMap = null;
  }
}

/** Human label for a KeyboardEvent.code. */
export function keyLabel(code) {
  if (!code) return '';
  if (NAMED[code]) return NAMED[code];
  const local = layoutMap?.get(code);
  if (local && local.trim()) return local.toUpperCase();
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}
