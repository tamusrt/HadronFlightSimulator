// One list of input devices from the Gamepad API and WebHID, with the same
// shape for both: { key, name, kind, standard, axes[], buttons[], axisNames? }.
import { HID_FILTERS, HidJoystick, hidKey } from './hid.js';

const cleanName = (id) =>
  id
    .replace(/\s*\([^)]*(?:STANDARD GAMEPAD|Vendor:)[^)]*\)\s*/gi, ' ')
    .replace(/^\w{4}-\w{4}-/, '')
    .trim() || 'Gamepad';

export class DeviceManager {
  constructor() {
    this.hid = new Map();
    this.list = [];
    this.byKey = new Map();
    this.onChange = null;
    window.addEventListener('gamepadconnected', () => this.onChange?.());
    window.addEventListener('gamepaddisconnected', () => this.onChange?.());
    if (this.hidSupported) {
      navigator.hid.addEventListener('connect', (e) => this.addHid(e.device));
      navigator.hid.addEventListener('disconnect', (e) => {
        const key = hidKey(e.device);
        this.hid.get(key)?.close();
        this.hid.delete(key);
        this.onChange?.();
      });
      // Reopen devices the user already granted.
      navigator.hid.getDevices().then((ds) => ds.forEach((d) => this.addHid(d)));
    }
  }

  get hidSupported() {
    return 'hid' in navigator && window.isSecureContext;
  }

  /** Must run from a user gesture. */
  async requestHid() {
    const devices = await navigator.hid.requestDevice({ filters: HID_FILTERS });
    for (const d of devices) await this.addHid(d);
    return devices.length;
  }

  async addHid(device) {
    const key = hidKey(device);
    if (this.hid.has(key)) return;
    if (!HID_FILTERS.some((f) => device.collections.some((c) => c.usagePage === f.usagePage && c.usage === f.usage))) return;
    try {
      if (!device.opened) await device.open();
      this.hid.set(key, new HidJoystick(device));
      this.onChange?.();
    } catch (e) {
      console.warn('HID open failed', device.productName, e);
    }
  }

  /** Snapshot every connected device. Call once per frame. */
  poll() {
    const out = [];
    const seen = {};
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      seen[gp.id] = (seen[gp.id] ?? 0) + 1;
      out.push({
        key: `gp:${gp.id}${seen[gp.id] > 1 ? `#${seen[gp.id]}` : ''}`,
        name: cleanName(gp.id),
        kind: 'Gamepad API',
        standard: gp.mapping === 'standard',
        axes: [...gp.axes],
        buttons: gp.buttons.map((b) => b.value),
        pressed: gp.buttons.map((b) => b.pressed),
      });
    }
    for (const h of this.hid.values()) {
      if (!h.connected) continue;
      out.push({
        key: h.key,
        name: h.name,
        kind: 'WebHID',
        standard: false,
        axes: [...h.axes],
        buttons: [...h.buttons],
        pressed: h.buttons.map((b) => b > 0),
        axisNames: h.axisNames,
        warning: h.layoutWarning,
        reports: h.reports,
      });
    }
    this.list = out;
    this.byKey = new Map(out.map((d) => [d.key, d]));
    return out;
  }
}
