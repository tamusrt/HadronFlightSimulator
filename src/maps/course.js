// Race-course elements as pure data (no three.js): each element yields solid
// boxes/cylinders (collision, and the meshes are built from the same list),
// and pass checkpoints for the race logic.
//
// Positions are pad (north, west) on the ground; heading psi runs from north
// toward west, like the flight computer: 0 = north, pi/2 = west, -pi/2 = east.
//
// Sizes follow MultiGP equipment scaled for Hadron. A 5" quad is ~0.3 m across
// and flies 5 ft (1.52 m) gates; Hadron is 1.84 m across its feet. Scaling the
// course by 4 gives 6.1 m gates, about the same opening-to-vehicle margin a
// hopper can actually hold, with feather flags ~10 m tall and a 3-high ladder.

export const MULTIGP_SCALE = 4;
const FT = 0.3048;
export const GATE_OPENING = 5 * FT * MULTIGP_SCALE; // 6.10 m square
export const FRAME = 0.3; // padded tube, square section [m]
export const FLAG_HEIGHT = 2.6 * MULTIGP_SCALE; // feather flag [m]
export const FLAG_WIDTH = 0.65 * MULTIGP_SCALE;
// The CG must clear the frame by this much for a pass to count (the hull
// would have hit it otherwise; collisions are checked separately).
const CG_MARGIN = 0.5;

const dirOf = (psi) => [Math.cos(psi), Math.sin(psi)];
const perpOf = (psi) => [-Math.sin(psi), Math.cos(psi)];
const along = (c, d, s) => [c[0] + d[0] * s, c[1] + d[1] * s];

function box(name, at, up, hu, psi, ha, hb) {
  return { kind: 'box', name, c: [up, at[0], at[1]], h: [hu, ha, hb], yaw: psi };
}

/**
 * Stack of `levels` square openings (1 = a plain gate). passes: one heading
 * per level, the direction the vehicle must cross it; null skips a level.
 */
export function gateStack({ id, at, psi, levels = 1, opening = GATE_OPENING, passes, label }) {
  const p = perpOf(psi);
  const w = opening;
  const t = FRAME;
  const total = levels * w + (levels + 1) * t - t; // posts from the ground
  const boxes = [];
  const name = levels > 1 ? 'LADDER' : 'GATE';
  for (const side of [-1, 1]) {
    boxes.push({ ...box(name, along(at, p, side * (w / 2 + t / 2)), (total + t) / 2, (total + t) / 2, psi, t / 2, t / 2), part: 'post' });
  }
  // Crossbars above each opening (the bottom opening sits on the ground).
  const bars = [];
  for (let k = 1; k <= levels; k++) {
    const up = k * w + (k - 1) * t + t / 2;
    bars.push(boxes.length);
    boxes.push({ ...box(name, at, up, t / 2, psi, t / 2, w / 2 + t), part: 'bar' });
  }
  const checkpoints = [];
  for (let k = 0; k < levels; k++) {
    const heading = passes?.[k] ?? (k === 0 ? psi : null);
    if (heading === null || heading === undefined) continue;
    const lo = k * (w + t);
    checkpoints.push({
      element: id,
      label: levels > 1 ? `${label} · LEVEL ${k + 1}` : label,
      c: at,
      dir: dirOf(heading),
      half: w / 2 - CG_MARGIN,
      lo: lo + CG_MARGIN,
      hi: lo + w - CG_MARGIN,
      focus: [lo + w / 2, at[0], at[1]],
      // Meshes to light up: the bar above this opening and, above the
      // ground level, the one below it; posts for a plain gate.
      highlight: levels === 1 ? boxes.map((_, i) => i) : [bars[k], ...(k > 0 ? [bars[k - 1]] : [])],
    });
  }
  return { id, kind: levels > 1 ? 'ladder' : 'gate', at, psi, levels, opening: w, boxes, cyls: [], checkpoints };
}

/**
 * Feather flag to turn around. side: 'left' keeps the flag on the pilot's left
 * (counter-clockwise from above). approach: heading on the way in.
 * The checkpoint is the ray from the pole straight ahead (along approach): it
 * has to be crossed sideways in the turning direction.
 */
export function flag({ id, at, approach, side = 'left', label }) {
  const d = dirOf(approach);
  const p = perpOf(approach); // pilot's left
  const reach = 14;
  const turn = side === 'left' ? 1 : -1;
  const pole = { kind: 'cyl', name: 'FLAG', c: at, r: 0.12, top: FLAG_HEIGHT };
  // Cloth hangs off the pole toward the inside of the turn, away from the
  // side the pilot passes on.
  const clothAt = along(at, p, turn * (FLAG_WIDTH / 2 + 0.1));
  const cloth = { ...box('FLAG', clothAt, FLAG_HEIGHT * 0.55, FLAG_HEIGHT * 0.42, approach + Math.PI / 2, FLAG_WIDTH / 2, 0.05), part: 'cloth' };
  const crossDir = [p[0] * turn, p[1] * turn];
  return {
    id,
    kind: 'flag',
    at,
    psi: approach,
    side,
    boxes: [cloth],
    cyls: [pole],
    checkpoints: [{
      element: id,
      label,
      c: along(at, d, reach / 2 + 0.3),
      dir: crossDir,
      half: reach / 2,
      lo: -1e9,
      hi: 1e9,
      focus: [4, ...along(at, d, 5)],
      highlight: [0],
      turn,
    }],
  };
}

/** Flatten elements into obstacles and the ordered checkpoint list. */
export function compileCourse(elements, order) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const obstacles = [];
  for (const e of elements) obstacles.push(...e.boxes, ...e.cyls);
  const checkpoints = [];
  for (const [elementId, k = 0] of order) {
    const e = byId.get(elementId);
    checkpoints.push({ ...e.checkpoints[k], index: checkpoints.length });
  }
  return { elements, obstacles, checkpoints };
}
