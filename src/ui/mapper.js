// Controller setup panel: lists devices with live axes/buttons, binds pilot
// axes and buttons by "move the control you want", and previews which RCS
// thrusters and how much main engine the mapped inputs would command.
import { AXIS_ACTIONS, BUTTON_ACTIONS, BindListener, InputMapping, THRUSTER_NOTES, axisPrompt } from '../input/mapping.js';
import { ACTIONS, KEY_AXES, keyLabel } from '../input/actions.js';
import { drawThrusters } from './hud.js';

const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) el.append(c);
  return el;
};

export class Mapper {
  /**
   * devices: DeviceManager, mapping: InputMapping, keyboard: Keyboard
   * preview(axes) -> { rcs: [4], main: 0..1 | null }
   */
  constructor({ devices, mapping, keyboard, preview, toast, onClose }) {
    Object.assign(this, { devices, mapping, keyboard, preview, toast, onClose });
    this.tab = 'controllers';
    this.keyListen = null; // { target, slot }
    this.keySlots = []; // [{ el, code }] for held-key highlighting
    this.isOpen = false;
    this.listen = null; // { kind, action, listener, queue }
    this.root = document.getElementById('mapper');
    this.deviceSig = '';
    this.refs = { devices: new Map(), axes: new Map() };
    keyboard.capture = (e) => {
      if (!this.isOpen) return false;
      if (this.keyListen) {
        this.finishKeyListen(e.code); // any key, Esc included, can be bound
        return true;
      }
      if (e.code === 'Escape') {
        if (this.listen) this.stopListen();
        else this.close();
        return true;
      }
      return !!this.listen; // swallow keys while binding a controller
    };
    this.build();
  }

  get listening() {
    return !!this.listen || !!this.keyListen;
  }

  open(tab) {
    this.isOpen = true;
    this.root.classList.remove('hidden');
    if (tab) this.setTab(tab);
    this.renderMapping();
    this.renderKeyboard();
  }

  setTab(tab) {
    this.tab = tab;
    this.el.tabs.replaceChildren(
      ...[['controllers', 'Controllers'], ['keyboard', 'Keyboard']].map(([id, label]) =>
        h('button', { class: this.tab === id ? 'on' : '', onclick: () => this.setTab(id) }, label),
      ),
    );
    this.el.controllersPane.classList.toggle('hidden', tab !== 'controllers');
    this.el.keyboardPane.classList.toggle('hidden', tab !== 'keyboard');
  }

  close() {
    this.stopListen();
    this.stopKeyListen();
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.onClose?.();
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  // ------------------------------------------------------------------
  // Static layout
  // ------------------------------------------------------------------

  build() {
    const hidButton = h('button', { class: 'small', onclick: () => this.connectHid() }, 'Connect HID device…');
    if (!this.devices.hidSupported) {
      hidButton.disabled = true;
      hidButton.title = 'WebHID needs Chrome or Edge on a secure (https or localhost) page';
    }
    this.el = {
      devices: h('div', { class: 'mp-devices' }),
      axes: h('table', { class: 'mp-table' }),
      buttons: h('table', { class: 'mp-table' }),
      frame: h('div', { class: 'seg' }),
      preview: h('canvas', { width: 264, height: 264 }),
      previewText: h('div', { class: 'mp-preview-text mono' }),
      main: h('div', { class: 'vbar-fill' }),
      listen: h('div', { class: 'mp-listen hidden' }),
      tabs: h('div', { class: 'seg' }),
      keyboardPane: h('div', { class: 'hidden' }),
    };
    const card = h(
      'div',
      { class: 'card mp-card' },
      h('div', { class: 'mp-head' }, h('h1', {}, 'Controls'), this.el.tabs, h('button', { class: 'small', onclick: () => this.close() }, 'Done')),
      (this.el.controllersPane = h('div', {}, h(
        'section',
        {},
        h('div', { class: 'mp-row' }, h('h3', {}, 'Devices'), hidButton),
        this.el.devices,
        h(
          'p',
          { class: 'hint' },
          'Press a button on a gamepad or joystick to detect it. ',
          'Use “Connect HID device” (Chrome/Edge) for devices that do not appear.',
        ),
      ),
      h(
        'section',
        {},
        h('div', { class: 'mp-row' }, h('h3', {}, 'Axes'), h('div', { class: 'mp-frame' }, h('span', { class: 'dim' }, 'Pitch / yaw act'), this.el.frame)),
        this.el.axes,
      ),
      h(
        'div',
        { class: 'mp-split' },
        h('section', {}, h('h3', {}, 'Buttons'), this.el.buttons),
        h(
          'section',
          { class: 'mp-preview' },
          h('h3', {}, 'Thruster preview'),
          h('div', { class: 'mp-preview-body' },
            h('div', { class: 'vbar' }, h('div', { class: 'vbar-track tall' }, this.el.main), h('div', { class: 'vbar-label' }, 'MAIN')),
            this.el.preview),
          this.el.previewText,
          h('p', { class: 'hint' }, 'Shows the Direct-mode thruster response to the mapped stick.'),
        ),
      ),
      h(
        'div',
        { class: 'mp-foot' },
        h('button', { class: 'primary', onclick: () => this.wizard() }, 'Bind all…'),
        h('button', { class: 'small', onclick: () => this.defaults() }, 'Defaults for device'),
        h('button', { class: 'small', onclick: () => { this.mapping.clearAll(); this.renderMapping(); } }, 'Clear all'),
      ))),
      this.el.keyboardPane,
      this.el.listen,
    );
    this.root.append(card);
    this.renderFrame();
    this.setTab(this.tab);
  }

  renderFrame() {
    const f = this.el.frame;
    f.replaceChildren(
      ...[['camera', 'Camera-relative'], ['body', 'On body axes']].map(([id, label]) =>
        h('button', { class: this.mapping.frame === id ? 'on' : '', onclick: () => { this.mapping.frame = id; this.renderFrame(); this.renderMapping(); } }, label),
      ),
    );
  }

  deviceName(key) {
    return this.devices.byKey.get(key)?.name ?? key.replace(/^(gp|hid):/, '');
  }

  sourceText(b) {
    if (!b) return h('span', { class: 'dim' }, 'unbound');
    const dev = this.devices.byKey.get(b.device);
    const name = b.source === 'button' ? `Button ${b.index}` : dev?.axisNames?.[b.index] ? `${dev.axisNames[b.index]} (axis ${b.index})` : `Axis ${b.index}`;
    return h('span', {}, h('b', {}, name), h('span', { class: dev ? 'dim' : 'bad' }, ` · ${this.deviceName(b.device)}${dev ? '' : ' (not connected)'}`));
  }

  renderMapping() {
    const frame = this.mapping.frame;
    this.refs.axes.clear();
    const axisRows = AXIS_ACTIONS.map(({ id, label, bipolar }) => {
      const b = this.mapping.map.axes[id];
      const fill = h('div', { class: bipolar ? 'mp-fill bi' : 'mp-fill' });
      this.refs.axes.set(id, { fill, bipolar });
      const note =
        id === 'throttle' ? 'main engine: sets throttle (Angle/Acro/Direct), centre = hold (Assist)'
          : id === 'climb' ? 'spring-centred: climb rate (Assist), throttle rate (Angle/Acro/Direct)'
            : THRUSTER_NOTES[frame][id];
      const slider = (key, max, step) => {
        const out = h('output', {}, b ? (b[key] ?? 0).toFixed(2) : '–');
        const input = h('input', {
          type: 'range', min: 0, max, step, value: b ? b[key] ?? 0 : 0, disabled: !b,
          oninput: (e) => { b[key] = Number(e.target.value); out.textContent = b[key].toFixed(2); this.mapping.save(); },
        });
        return h('label', { class: 'mp-slider' }, key === 'deadzone' ? 'DZ' : 'Expo', input, out);
      };
      return h(
        'tr',
        {},
        h('td', { class: 'mp-action' }, h('b', {}, label), h('div', { class: 'dim small' }, note)),
        h('td', { class: 'mp-source' }, this.sourceText(b)),
        h('td', {}, h('div', { class: 'mp-bar' }, fill)),
        h('td', { class: 'mp-ctl' },
          h('button', { class: 'small', onclick: () => this.startListen('axis', id) }, 'Bind'),
          h('label', { class: 'mp-check' }, h('input', {
            type: 'checkbox', checked: !!b?.invert, disabled: !b,
            onchange: (e) => { b.invert = e.target.checked; this.mapping.save(); },
          }), 'Invert'),
          slider('deadzone', 0.5, 0.01),
          bipolar ? slider('expo', 1, 0.05) : null,
          h('button', { class: 'small ghost', disabled: !b, title: 'Clear', onclick: () => { this.mapping.clear('axes', id); this.renderMapping(); } }, '×')),
      );
    });
    this.el.axes.replaceChildren(...axisRows);

    const buttonRows = BUTTON_ACTIONS.map(({ id, label }) => {
      const b = this.mapping.map.buttons[id];
      return h(
        'tr',
        {},
        h('td', { class: 'mp-action' }, label),
        h('td', { class: 'mp-source' }, b ? h('span', {}, h('b', {}, `Button ${b.index}`), h('span', { class: 'dim' }, ` · ${this.deviceName(b.device)}`)) : h('span', { class: 'dim' }, 'unbound')),
        h('td', { class: 'mp-ctl' },
          h('button', { class: 'small', onclick: () => this.startListen('button', id) }, 'Bind'),
          h('button', { class: 'small ghost', disabled: !b, onclick: () => { this.mapping.clear('buttons', id); this.renderMapping(); } }, '×')),
      );
    });
    this.el.buttons.replaceChildren(...buttonRows);
  }

  renderDevices(list) {
    this.refs.devices.clear();
    if (!list.length) {
      this.el.devices.replaceChildren(h('div', { class: 'mp-empty dim' }, 'No controllers detected. Plug one in and press any button.'));
      return;
    }
    this.el.devices.replaceChildren(
      ...list.map((d) => {
        const axes = d.axes.map((_, i) => {
          const fill = h('div', { class: 'mp-fill bi' });
          const val = h('span', { class: 'mono' });
          return { row: h('div', { class: 'mp-axis' }, h('span', { class: 'dim mono' }, d.axisNames?.[i] ?? `A${i}`), h('div', { class: 'mp-bar' }, fill), val), fill, val };
        });
        const buttons = d.buttons.map((_, i) => h('span', { class: 'mp-btn mono' }, String(i)));
        this.refs.devices.set(d.key, { axes, buttons });
        return h(
          'div',
          { class: 'mp-device' },
          h('div', { class: 'mp-row' },
            h('b', {}, d.name),
            h('span', { class: 'badge' }, d.kind + (d.standard ? ' · standard' : '')),
          ),
          d.warning ? h('div', { class: 'bad small' }, 'Report layout did not match the descriptor; axes may be mislabelled.') : null,
          h('div', { class: 'mp-axes' }, axes.map((a) => a.row)),
          buttons.length ? h('div', { class: 'mp-btns' }, buttons) : null,
        );
      }),
    );
  }

  // ------------------------------------------------------------------
  // Keyboard
  // ------------------------------------------------------------------

  renderKeyboard() {
    const kb = this.keyboard;
    this.keySlots = [];
    const slot = (target, i, codes) => {
      const code = codes[i];
      const el = h('button', {
        class: `key-slot${code ? '' : ' empty'}`,
        title: code ? 'Click to rebind, right-click to clear' : 'Click to bind',
        onclick: () => this.startKeyListen(target, Math.min(i, codes.length)),
        oncontextmenu: (e) => {
          e.preventDefault();
          if (code) {
            kb.unbind(target, i);
            this.renderKeyboard();
          }
        },
      }, code ? keyLabel(code) : '—');
      if (code) this.keySlots.push({ el, code });
      return el;
    };
    const slots = (target, codes) => [slot(target, 0, codes), slot(target, 1, codes)];

    const axisRows = KEY_AXES.map(({ id, label, pos, neg }) => {
      const a = kb.map.axes[id];
      return h('tr', {},
        h('td', { class: 'mp-action' }, h('b', {}, label)),
        h('td', { class: 'kb-side' }, h('span', { class: 'dim small' }, `+ ${pos}`), ...slots({ kind: 'axis', id, side: 'pos' }, a.pos)),
        h('td', { class: 'kb-side' }, h('span', { class: 'dim small' }, `− ${neg}`), ...slots({ kind: 'axis', id, side: 'neg' }, a.neg)));
    });
    const actionRows = ACTIONS.map(({ id, label }) =>
      h('tr', {}, h('td', { class: 'mp-action' }, label), h('td', { class: 'kb-slots' }, ...slots({ kind: 'action', id }, kb.map.actions[id]))));

    this.el.keyboardPane.replaceChildren(
      h('section', {},
        h('div', { class: 'mp-row' }, h('h3', {}, 'Flight axes'),
          h('button', { class: 'small', onclick: () => { kb.resetDefaults(); this.renderKeyboard(); this.toast?.('DEFAULT KEYS'); } }, 'Reset to defaults')),
        h('table', { class: 'mp-table' }, axisRows),
        h('p', { class: 'hint' }, 'Pitch and yaw are camera-relative. Throttle keys set climb rate in Assist, throttle rate otherwise.')),
      h('section', {}, h('h3', {}, 'Actions'), h('table', { class: 'mp-table' }, actionRows)),
      h('p', { class: 'hint' }, 'Click a key to rebind, right-click to clear. Binding a key moves it off any other action.'),
    );
  }

  startKeyListen(target, slot) {
    this.keyListen = { target, slot };
    const name =
      target.kind === 'axis'
        ? (() => { const a = KEY_AXES.find((x) => x.id === target.id); return `${a.label} ${target.side === 'pos' ? `+ (${a.pos})` : `− (${a.neg})`}`; })()
        : ACTIONS.find((x) => x.id === target.id).label;
    this.el.listen.replaceChildren(
      h('div', { class: 'mp-listen-box' },
        h('div', { class: 'dim small' }, 'Keyboard binding'),
        h('div', { class: 'mp-prompt' }, `Press a key for ${name}`),
        h('div', { class: 'dim small' }, 'Any key works, including Esc, Shift and Ctrl.'),
        h('div', { class: 'mp-row center' },
          h('button', { class: 'small', onclick: () => this.stopKeyListen() }, 'Cancel'))),
    );
    this.el.listen.classList.remove('hidden');
  }

  finishKeyListen(code) {
    const { target, slot } = this.keyListen;
    const taken = this.keyboard.bind(target, slot, code);
    this.stopKeyListen();
    this.renderKeyboard();
    if (taken.length) {
      const what = taken.map((u) => (u.kind === 'axis' ? `${KEY_AXES.find((a) => a.id === u.id).label} ${u.side === 'pos' ? '+' : '−'}` : ACTIONS.find((a) => a.id === u.id).label));
      this.toast?.(`${keyLabel(code)} MOVED FROM ${what.join(', ').toUpperCase()}`);
    }
  }

  stopKeyListen() {
    this.keyListen = null;
    if (!this.listen) this.el.listen.classList.add('hidden');
  }

  // ------------------------------------------------------------------
  // Live update (every frame while open)
  // ------------------------------------------------------------------

  update(list, mapped) {
    if (!this.isOpen) return;
    for (const { el, code } of this.keySlots) el.classList.toggle('held', this.keyboard.down.has(code));
    const sig = list.map((d) => `${d.key}/${d.axes.length}/${d.buttons.length}/${d.warning ? 1 : 0}`).join('|');
    if (sig !== this.deviceSig) {
      this.deviceSig = sig;
      this.renderDevices(list);
      this.renderMapping();
    }
    for (const d of list) {
      const r = this.refs.devices.get(d.key);
      if (!r) continue;
      d.axes.forEach((v, i) => {
        const a = r.axes[i];
        if (!a) return;
        setBi(a.fill, v);
        a.val.textContent = (v >= 0 ? '+' : '') + v.toFixed(2);
      });
      d.buttons.forEach((v, i) => r.buttons[i]?.classList.toggle('on', v > 0.5));
    }
    for (const [id, { fill, bipolar }] of this.refs.axes) {
      const v = mapped.axes[id];
      if (bipolar) setBi(fill, v ?? 0);
      else fill.style.cssText = `left:0;width:${(v ?? 0) * 100}%`;
    }

    const p = this.preview(mapped.axes);
    drawThrusters(this.el.preview.getContext('2d'), 264, p.rcs);
    this.el.main.style.height = `${(p.main ?? 0) * 100}%`;
    const a = mapped.axes;
    const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
    this.el.previewText.textContent = `pitch ${f(a.pitch)}  yaw ${f(a.yaw)}  roll ${f(a.roll)}\nthrottle ${a.throttle === null ? '—' : `${Math.round(a.throttle * 100)}%`}  climb ${f(a.climb)}`;

    if (this.listen) {
      const hit = this.listen.listener.check(list);
      if (hit) this.finishListen(hit);
    }
  }

  // ------------------------------------------------------------------
  // Binding
  // ------------------------------------------------------------------

  startListen(kind, action, queue = [], wizard = false) {
    if (!this.devices.list.length) {
      this.toast?.('CONNECT A CONTROLLER FIRST');
      return;
    }
    this.listen = { kind, action, queue, wizard, listener: new BindListener(kind, this.devices.list) };
    const label = (kind === 'axis' ? AXIS_ACTIONS : BUTTON_ACTIONS).find((x) => x.id === action).label;
    const prompt = kind === 'axis' ? axisPrompt(action, this.mapping.frame) : `Press the button for ${label.toUpperCase()}`;
    this.el.listen.replaceChildren(
      h('div', { class: 'mp-listen-box' },
        h('div', { class: 'dim small' }, wizard ? `Binding wizard · ${label}` : `Binding ${label}`),
        h('div', { class: 'mp-prompt' }, prompt),
        h('div', { class: 'dim small' }, kind === 'axis' ? 'Move it fully, then let it return. Analog triggers and buttons work too.' : ''),
        h('div', { class: 'mp-row center' },
          wizard ? h('button', { class: 'small', onclick: () => this.next() }, queue.length ? 'Skip' : 'Skip and finish') : null,
          h('button', { class: 'small', onclick: () => this.stopListen() }, 'Cancel (Esc)'))),
    );
    this.el.listen.classList.remove('hidden');
  }

  finishListen(hit) {
    const { kind, action } = this.listen;
    if (kind === 'axis') {
      // The prompt asks for the positive direction; moving the other way
      // means the axis is inverted. Buttons are 0..1 and never inverted.
      const invert = hit.source === 'axis' && hit.delta < 0;
      this.mapping.bindAxis(action, { device: hit.device, source: hit.source, index: hit.index, invert });
    } else {
      this.mapping.bindButton(action, { device: hit.device, index: hit.index });
    }
    this.renderMapping();
    this.next(800);
  }

  next(delay = 0) {
    const queue = this.listen?.queue ?? [];
    const wizard = this.listen?.wizard ?? false;
    this.el.listen.classList.add('hidden');
    this.listen = null;
    if (!queue.length) return;
    const [action, ...rest] = queue;
    // Give the player a moment to let the last control return to rest.
    this.pending = setTimeout(() => this.isOpen && this.startListen('axis', action, rest, wizard), delay);
  }

  stopListen() {
    clearTimeout(this.pending);
    this.listen = null;
    this.el.listen.classList.add('hidden');
  }

  wizard() {
    const [first, ...rest] = AXIS_ACTIONS.map((a) => a.id);
    this.startListen('axis', first, rest, true);
  }

  defaults() {
    const list = this.devices.list;
    if (!list.length) {
      this.toast?.('CONNECT A CONTROLLER FIRST');
      return;
    }
    const d = list.find((x) => x.standard) ?? list[0];
    if (d.standard) this.mapping.applyGamepadDefaults(d);
    else this.mapping.applyJoystickDefaults(d);
    this.renderFrame();
    this.renderMapping();
    this.toast?.(`DEFAULTS: ${d.name.toUpperCase()}`);
  }

  async connectHid() {
    try {
      const n = await this.devices.requestHid();
      if (n) this.toast?.('HID DEVICE CONNECTED');
    } catch (e) {
      console.warn(e);
      this.toast?.('HID CONNECTION FAILED');
    }
  }
}

function setBi(fill, v) {
  const x = Math.max(-1, Math.min(1, v));
  fill.style.cssText = x >= 0 ? `left:50%;width:${x * 50}%` : `left:${50 + x * 50}%;width:${-x * 50}%`;
}

