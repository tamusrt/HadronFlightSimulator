// Solid scenery the vehicle can hit (gates, flags, buildings, trees, power
// lines). Pure data in the pad frame, so the same list drives collision here
// and the meshes in the map builders.
//
//   box:     { kind: 'box', c: [up, north, west], h: [hu, ha, hb], yaw }
//            ha is the half-extent along (cos yaw, sin yaw) in (north, west),
//            hb along (-sin yaw, cos yaw). yaw runs from north toward west,
//            like the flight computer's heading; in three.js it is rotation.y.
//   cyl:     { kind: 'cyl', c: [north, west], r, top, bottom? }   vertical
//   prism:   { kind: 'prism', poly: [[north, west], ...], top }   footprint extruded from the ground
//   capsule: { kind: 'capsule', a: [up, north, west], b: [...], r }   a wire segment
//
// Large maps have tens of thousands of obstacles (trees), so they are binned
// in a ground grid and only the cells under the vehicle are tested.

const CELL = 16; // [m]

/** Bounding sphere of an obstacle: [north, west, up, radius]. */
function bound(o) {
  switch (o.kind) {
    case 'box':
      return [o.c[1], o.c[2], o.c[0], Math.hypot(o.h[0], o.h[1], o.h[2])];
    case 'cyl': {
      const lo = o.bottom ?? 0;
      return [o.c[0], o.c[1], (lo + o.top) / 2, Math.hypot(o.r, (o.top - lo) / 2)];
    }
    case 'prism': {
      let n = 0;
      let w = 0;
      for (const p of o.poly) {
        n += p[0];
        w += p[1];
      }
      n /= o.poly.length;
      w /= o.poly.length;
      let r = 0;
      for (const p of o.poly) r = Math.max(r, Math.hypot(p[0] - n, p[1] - w));
      return [n, w, o.top / 2, Math.hypot(r, o.top / 2)];
    }
    case 'capsule': {
      const m = [(o.a[0] + o.b[0]) / 2, (o.a[1] + o.b[1]) / 2, (o.a[2] + o.b[2]) / 2];
      return [m[1], m[2], m[0], Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1], o.b[2] - o.a[2]) / 2 + o.r];
    }
    default:
      throw new Error(`unknown obstacle kind ${o.kind}`);
  }
}

/** Obstacle list -> indexed set for hitObstacle. */
export function prepareObstacles(list) {
  const items = list.map((o) => ({ ...o, bound: bound(o) }));
  const grid = new Map();
  for (const o of items) {
    const [n, w, , r] = o.bound;
    for (let i = Math.floor((n - r) / CELL); i <= Math.floor((n + r) / CELL); i++) {
      for (let j = Math.floor((w - r) / CELL); j <= Math.floor((w + r) / CELL); j++) {
        const key = i * 100003 + j;
        let cell = grid.get(key);
        if (!cell) grid.set(key, (cell = []));
        cell.push(o);
      }
    }
  }
  items.grid = grid;
  return items;
}

function pointInPoly(n, w, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ni, wi] = poly[i];
    const [nj, wj] = poly[j];
    if (wi > w !== wj > w && n < ((nj - ni) * (w - wi)) / (wj - wi) + ni) inside = !inside;
  }
  return inside;
}

/** Is pad point p = [up, north, west] inside obstacle o? */
export function inside(o, p) {
  switch (o.kind) {
    case 'box': {
      const dn = p[1] - o.c[1];
      const dw = p[2] - o.c[2];
      const ca = Math.cos(o.yaw);
      const sa = Math.sin(o.yaw);
      return Math.abs(p[0] - o.c[0]) <= o.h[0] && Math.abs(dn * ca + dw * sa) <= o.h[1] && Math.abs(-dn * sa + dw * ca) <= o.h[2];
    }
    case 'cyl':
      return p[0] >= (o.bottom ?? 0) && p[0] <= o.top && Math.hypot(p[1] - o.c[0], p[2] - o.c[1]) <= o.r;
    case 'prism':
      return p[0] >= 0 && p[0] <= o.top && pointInPoly(p[1], p[2], o.poly);
    case 'capsule': {
      const d = [o.b[0] - o.a[0], o.b[1] - o.a[1], o.b[2] - o.a[2]];
      const q = [p[0] - o.a[0], p[1] - o.a[1], p[2] - o.a[2]];
      const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      const t = len2 > 0 ? Math.max(0, Math.min(1, (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / len2)) : 0;
      return Math.hypot(q[0] - d[0] * t, q[1] - d[1] * t, q[2] - d[2] * t) <= o.r;
    }
    default:
      return false;
  }
}

/**
 * First obstacle any of the points is inside, or null.
 * center: [up, north, west] and radius bound all the points (cheap reject).
 */
export function hitObstacle(obstacles, points, center, radius) {
  const candidates = obstacles.grid ? near(obstacles.grid, center, radius) : obstacles;
  for (const o of candidates) {
    const b = o.bound;
    if (Math.hypot(b[0] - center[1], b[1] - center[2], b[2] - center[0]) > b[3] + radius) continue;
    for (const p of points) if (inside(o, p)) return o;
  }
  return null;
}

function near(grid, center, radius) {
  const out = new Set();
  for (let i = Math.floor((center[1] - radius) / CELL); i <= Math.floor((center[1] + radius) / CELL); i++) {
    for (let j = Math.floor((center[2] - radius) / CELL); j <= Math.floor((center[2] + radius) / CELL); j++) {
      const cell = grid.get(i * 100003 + j);
      if (cell) for (const o of cell) out.add(o);
    }
  }
  return out;
}
