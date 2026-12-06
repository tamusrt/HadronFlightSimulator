// Generic HID joystick decoding over WebHID (Chrome / Edge).
//
// For controllers the Gamepad API does not expose (or exposes badly): flight
// sticks, throttle quadrants, pedals. WebHID provides the parsed report
// descriptor as collections of report items, so input reports decode without
// device-specific code:
//   Generic Desktop X..Wheel (0x30-0x38)  -> axes, normalized to -1..1
//   Simulation page (rudder, throttle...) -> axes
//   Hat switch (0x39)                     -> two axes (Hat X, Hat Y)
//   Button page                           -> buttons
//
// Item order: WebHID splits items between nested collections. The bit
// order in a report follows the descriptor, and joystick descriptors almost
// always declare the nested Physical/Pointer collection before the parent's
// buttons and extra axes. So child collections are laid out first. When the
// layout does not add up to the report length, `layoutWarning` is set.

export const HID_FILTERS = [
  { usagePage: 0x01, usage: 0x04 }, // joystick
  { usagePage: 0x01, usage: 0x05 }, // gamepad
  { usagePage: 0x01, usage: 0x08 }, // multi-axis controller
];

const DESKTOP_AXES = { 0x30: 'X', 0x31: 'Y', 0x32: 'Z', 0x33: 'Rx', 0x34: 'Ry', 0x35: 'Rz', 0x36: 'Slider', 0x37: 'Dial', 0x38: 'Wheel' };
const SIM_AXES = { 0xba: 'Rudder', 0xbb: 'Throttle', 0xc4: 'Accelerator', 0xc5: 'Brake', 0xc8: 'Steering', 0xb0: 'Aileron', 0xb8: 'Elevator' };
// Hat directions 0..7 from north, clockwise.
const HAT = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

export const hidKey = (d) => `hid:${d.vendorId.toString(16)}:${d.productId.toString(16)}:${d.productName}`;

function collect(collection, reports) {
  for (const child of collection.children ?? []) collect(child, reports);
  for (const rep of collection.inputReports ?? []) {
    if (!reports.has(rep.reportId)) reports.set(rep.reportId, []);
    reports.get(rep.reportId).push(...rep.items);
  }
}

function readBits(view, offset, size) {
  let v = 0;
  for (let b = 0; b < size; b++) {
    const bit = offset + b;
    const byte = bit >> 3;
    if (byte >= view.byteLength) break;
    if ((view.getUint8(byte) >> (bit & 7)) & 1) v += 2 ** b;
  }
  return v;
}

export class HidJoystick {
  constructor(device) {
    this.device = device;
    this.key = hidKey(device);
    this.name = device.productName || `HID ${device.vendorId.toString(16)}:${device.productId.toString(16)}`;
    this.layout = new Map(); // reportId -> fields
    this.reportBits = new Map();
    this.axisNames = [];
    this.buttonCount = 0;
    this.layoutWarning = false;
    this.buildLayout();
    this.axes = new Array(this.axisNames.length).fill(0);
    this.buttons = new Array(this.buttonCount).fill(0);
    this.reports = 0;
    this.onReport = (e) => this.decode(e.reportId, e.data);
    device.addEventListener('inputreport', this.onReport);
  }

  buildLayout() {
    const reports = new Map();
    for (const c of this.device.collections) collect(c, reports);
    for (const [reportId, items] of reports) {
      const fields = [];
      let offset = 0;
      for (const item of items) {
        const size = item.reportSize;
        const count = item.reportCount;
        if (item.isConstant || item.isArray) {
          offset += size * count;
          continue;
        }
        for (let i = 0; i < count; i++, offset += size) {
          const usage = item.isRange
            ? Math.min(item.usageMinimum + i, item.usageMaximum)
            : item.usages[Math.min(i, item.usages.length - 1)];
          if (usage === undefined) continue;
          const page = usage >>> 16;
          const id = usage & 0xffff;
          const f = { offset, size, signed: item.logicalMinimum < 0, min: item.logicalMinimum, max: item.logicalMaximum };
          if (page === 0x09) {
            fields.push({ ...f, kind: 'button', index: this.buttonCount++ });
          } else if (page === 0x01 && id === 0x39) {
            fields.push({ ...f, kind: 'hat', index: this.axisNames.length });
            this.axisNames.push('Hat X', 'Hat Y');
          } else if ((page === 0x01 && DESKTOP_AXES[id]) || (page === 0x02 && SIM_AXES[id])) {
            fields.push({ ...f, kind: 'axis', index: this.axisNames.length });
            this.axisNames.push(page === 0x01 ? DESKTOP_AXES[id] : SIM_AXES[id]);
          }
        }
      }
      this.layout.set(reportId, fields);
      this.reportBits.set(reportId, offset);
    }
  }

  decode(reportId, view) {
    const fields = this.layout.get(reportId);
    if (!fields) return;
    if (this.reports++ === 0 && Math.ceil(this.reportBits.get(reportId) / 8) !== view.byteLength) this.layoutWarning = true;
    for (const f of fields) {
      let raw = readBits(view, f.offset, f.size);
      if (f.signed && raw >= 2 ** (f.size - 1)) raw -= 2 ** f.size;
      if (f.kind === 'button') {
        this.buttons[f.index] = raw ? 1 : 0;
      } else if (f.kind === 'axis') {
        const span = f.max - f.min;
        this.axes[f.index] = span > 0 ? Math.max(-1, Math.min(1, ((raw - f.min) / span) * 2 - 1)) : 0;
      } else {
        const d = raw - f.min;
        const [x, y] = d >= 0 && d < 8 && f.max - f.min >= 7 ? HAT[d] : [0, 0];
        this.axes[f.index] = x;
        this.axes[f.index + 1] = y;
      }
    }
  }

  get connected() {
    return this.device.opened;
  }

  close() {
    this.device.removeEventListener('inputreport', this.onReport);
  }
}
