// MultiGP-style course for Hadron (pure data; raceCourse.js builds the
// meshes). Pad (north, west) coordinates, headings from north toward west.
//
//   start pad (0, 0) -> gate 1 -> gate 2 -> ladder: bottom northbound, middle
//   southbound, top northbound -> round the flag (keep it on your left) ->
//   gate 3 -> finish gate -> land on the H pad.

import { compileCourse, flag, gateStack } from './course.js';

const N = 0;
const S = Math.PI;
const NNE = -Math.PI / 7;

export const RACE_ELEMENTS = [
  gateStack({ id: 'g1', at: [14, 0], psi: N, label: 'GATE 1' }),
  gateStack({ id: 'g2', at: [30, -8], psi: NNE, label: 'GATE 2' }),
  gateStack({ id: 'ladder', at: [50, -10], psi: N, levels: 3, passes: [N, S, N], label: 'LADDER' }),
  flag({ id: 'flag', at: [70, -10], approach: N, side: 'left', label: 'FLAG' }),
  gateStack({ id: 'g3', at: [42, 12], psi: S, label: 'GATE 3' }),
  gateStack({ id: 'finish', at: [16, 12], psi: S, label: 'FINISH' }),
];

export const RACE_ORDER = [['g1'], ['g2'], ['ladder', 0], ['ladder', 1], ['ladder', 2], ['flag'], ['g3'], ['finish']];

export const RACE_LANDING = [4, 12]; // H pad after the finish gate

export const RACE_COURSE = compileCourse(RACE_ELEMENTS, RACE_ORDER);
