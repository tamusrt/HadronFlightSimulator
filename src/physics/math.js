// Small fixed-size linear algebra on plain arrays.
//   vectors   [x, y, z]
//   matrices  3x3 row-major flat arrays [m00 m01 m02 m10 ... m22]
//   quats     scalar-first [w, x, y, z], body -> pad, Hamilton product
// Same conventions as Physics/Quaternion.hpp in the flight software.

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => scale(a, 1 / norm(a));

export const mat3 = {
  identity: () => [1, 0, 0, 0, 1, 0, 0, 0, 1],
  zero: () => [0, 0, 0, 0, 0, 0, 0, 0, 0],
  diag: (d) => [d[0], 0, 0, 0, d[1], 0, 0, 0, d[2]],
  add: (a, b) => a.map((v, i) => v + b[i]),
  sub: (a, b) => a.map((v, i) => v - b[i]),
  scale: (a, s) => a.map((v) => v * s),
  lerp: (a, b, t) => a.map((v, i) => v + t * (b[i] - v)),
  /** M * v */
  mulV: (m, v) => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ],
  /** M^T * v */
  mulTV: (m, v) => [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ],
  mul: (a, b) => {
    const o = new Array(9);
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++)
        o[3 * r + c] = a[3 * r] * b[c] + a[3 * r + 1] * b[3 + c] + a[3 * r + 2] * b[6 + c];
    return o;
  },
  transpose: (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]],
  /** v v^T */
  outer: (a, b) => [
    a[0] * b[0], a[0] * b[1], a[0] * b[2],
    a[1] * b[0], a[1] * b[1], a[1] * b[2],
    a[2] * b[0], a[2] * b[1], a[2] * b[2],
  ],
  skew: (v) => [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0],
  inverse: (m) => {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h;
    const B = -(d * i - f * g);
    const C = d * h - e * g;
    const det = a * A + b * B + c * C;
    const s = 1 / det;
    return [
      A * s, -(b * i - c * h) * s, (b * f - c * e) * s,
      B * s, (a * i - c * g) * s, -(a * f - c * d) * s,
      C * s, -(a * h - b * g) * s, (a * e - b * d) * s,
    ];
  },
  row: (m, r) => [m[3 * r], m[3 * r + 1], m[3 * r + 2]],
  col: (m, c) => [m[c], m[3 + c], m[6 + c]],
};

export const quat = {
  identity: () => [1, 0, 0, 0],
  /** Rotation matrix body -> pad, polynomial in q (no normalization). */
  dcm: (q) => {
    const [w, x, y, z] = q;
    const s = w * w - (x * x + y * y + z * z);
    return [
      s + 2 * x * x, 2 * x * y - 2 * w * z, 2 * x * z + 2 * w * y,
      2 * y * x + 2 * w * z, s + 2 * y * y, 2 * y * z - 2 * w * x,
      2 * z * x - 2 * w * y, 2 * z * y + 2 * w * x, s + 2 * z * z,
    ];
  },
  mult: (a, b) => {
    const av = [a[1], a[2], a[3]];
    const bv = [b[1], b[2], b[3]];
    const c = cross(av, bv);
    return [
      a[0] * b[0] - dot(av, bv),
      a[0] * bv[0] + b[0] * av[0] + c[0],
      a[0] * bv[1] + b[0] * av[1] + c[1],
      a[0] * bv[2] + b[0] * av[2] + c[2],
    ];
  },
  conj: (q) => [q[0], -q[1], -q[2], -q[3]],
  normalize: (q) => {
    const n = Math.hypot(q[0], q[1], q[2], q[3]);
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  },
  /** Rotation vector -> quaternion (exponential map). */
  fromDelta: (d) => {
    const s = dot(d, d);
    let c, k;
    if (s < 1e-8) {
      c = 1 - s / 8 + (s * s) / 384;
      k = 0.5 - s / 48 + (s * s) / 3840;
    } else {
      const t = Math.sqrt(s);
      c = Math.cos(0.5 * t);
      k = Math.sin(0.5 * t) / t;
    }
    return [c, k * d[0], k * d[1], k * d[2]];
  },
  /** Quaternion -> rotation vector, always the short way round. */
  toDelta: (qIn) => {
    const q = qIn[0] < 0 ? qIn.map((v) => -v) : qIn;
    const v = [q[1], q[2], q[3]];
    const s = dot(v, v);
    const k = s < 1e-16 ? 2 / q[0] : (2 * Math.atan2(Math.sqrt(s), q[0])) / Math.sqrt(s);
    return scale(v, k);
  },
  /** Rotation matrix (body -> pad, row-major) -> quaternion. */
  fromDcm: (m) => {
    const tr = m[0] + m[4] + m[8];
    let q;
    if (tr > 0) {
      const s = 2 * Math.sqrt(tr + 1);
      q = [0.25 * s, (m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s];
    } else if (m[0] > m[4] && m[0] > m[8]) {
      const s = 2 * Math.sqrt(1 + m[0] - m[4] - m[8]);
      q = [(m[7] - m[5]) / s, 0.25 * s, (m[1] + m[3]) / s, (m[2] + m[6]) / s];
    } else if (m[4] > m[8]) {
      const s = 2 * Math.sqrt(1 + m[4] - m[0] - m[8]);
      q = [(m[2] - m[6]) / s, (m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s];
    } else {
      const s = 2 * Math.sqrt(1 + m[8] - m[0] - m[4]);
      q = [(m[3] - m[1]) / s, (m[2] + m[6]) / s, (m[5] + m[7]) / s, 0.25 * s];
    }
    return quat.normalize(q);
  },
};
