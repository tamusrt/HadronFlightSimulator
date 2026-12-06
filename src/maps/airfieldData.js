// Airfield site data (src/maps/airfield/site.json, made by
// tools/site/build-airfield.py) -> obstacle records and render-ready lists.
// Pure: no three.js, so tests can check it in Node.
//
// All positions are pad (north, west) metres from the launch point.

export const TOWER_HEIGHT = 24; // 138 kV steel monopoles [m]
// Conductors per circuit: lateral offset from the pole [m], attachment height [m].
export const PHASES = [[-2.8, 20.5], [2.8, 20.5], [0, 23]];
const SAG = 2.2; // mid-span sag [m]
const WIRE_RADIUS = 0.25; // collision radius around a conductor [m]

/** Trees: [{ at: [north, west], height, radius }]. */
export function decodeTrees(site) {
  const t = site.trees;
  const bin = typeof atob === 'function' ? Uint8Array.from(atob(t.int16x4), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(t.int16x4, 'base64'));
  const v = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = [];
  for (let i = 0; i < t.count; i++) {
    const o = i * 8;
    out.push({
      at: [v.getInt16(o, true) * t.scale, v.getInt16(o + 2, true) * t.scale],
      height: v.getInt16(o + 4, true) * t.scale,
      radius: v.getInt16(o + 6, true) * t.scale,
    });
  }
  return out;
}

/** Pole positions along the lines (deduplicated) with the line heading there. */
export function powerPoles(site) {
  const poles = new Map();
  for (const line of site.powerLines) {
    const pts = line.points;
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const key = `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
      if (!poles.has(key)) poles.set(key, { at: p, heading: Math.atan2(b[1] - a[1], b[0] - a[0]) });
    });
  }
  return [...poles.values()];
}

/** Each conductor of each span as a sagging polyline of pad [up, north, west] points. */
export function wireCurves(site, steps = 12) {
  const curves = [];
  for (const line of site.powerLines) {
    const pts = line.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1) continue;
      const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const left = [-dir[1], dir[0]];
      for (const [off, h] of PHASES) {
        const curve = [];
        for (let k = 0; k <= steps; k++) {
          const s = k / steps;
          const sag = SAG * Math.min(1, len / 120) * 4 * s * (1 - s);
          curve.push([h - sag, a[0] + (b[0] - a[0]) * s + left[0] * off, a[1] + (b[1] - a[1]) * s + left[1] * off]);
        }
        curves.push(curve);
      }
    }
  }
  return curves;
}

/** Everything solid on the site, as src/sim/obstacles.js records. */
export function siteObstacles(site, trees = decodeTrees(site)) {
  const obs = [];
  for (const b of site.buildings) obs.push({ kind: 'prism', name: 'BUILDING', poly: b.poly, top: b.height });
  for (const t of site.tanks) obs.push({ kind: 'cyl', name: t.kind === 'water_tower' ? 'WATER TOWER' : 'TANK', c: t.at, r: t.r, top: t.height });
  for (const p of powerPoles(site)) obs.push({ kind: 'cyl', name: 'POWER POLE', c: p.at, r: 0.6, top: TOWER_HEIGHT });
  for (const curve of wireCurves(site, 8)) {
    for (let k = 0; k + 1 < curve.length; k++) obs.push({ kind: 'capsule', name: 'POWER LINE', a: curve[k], b: curve[k + 1], r: WIRE_RADIUS });
  }
  for (const p of site.poles) {
    const r = p.kind === 'pumpjack' ? 1.6 : 0.15;
    obs.push({ kind: 'cyl', name: p.kind === 'lamp' ? 'LAMP POST' : p.kind === 'flag' ? 'FLAGPOLE' : 'PUMPJACK', c: p.at, r, top: p.height });
  }
  // Crowns are rounded, so the solid core is a bit inside the drip line.
  for (const t of trees) obs.push({ kind: 'cyl', name: 'TREE', c: t.at, r: 0.75 * t.radius, top: t.height });
  return obs;
}
