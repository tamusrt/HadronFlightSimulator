// Race logic, obstacle collision and course sanity.  (part of `npm test`)
import assert from 'node:assert/strict';
import { Race, crosses, formatTime, COUNTDOWN } from '../src/sim/race.js';
import { hitObstacle, inside, prepareObstacles } from '../src/sim/obstacles.js';
import { RACE_COURSE, RACE_ELEMENTS, RACE_LANDING } from '../src/maps/raceLayout.js';
import { GATE_OPENING, gateStack, flag } from '../src/maps/course.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };

test('gate crossing: direction, opening and height band', () => {
  const g = gateStack({ id: 'g', at: [10, 0], psi: 0, label: 'G' }).checkpoints[0];
  assert.ok(crosses(g, [2, 9, 0], [2, 11, 0]), 'northbound through the middle');
  assert.ok(!crosses(g, [2, 11, 0], [2, 9, 0]), 'wrong way');
  assert.ok(!crosses(g, [2, 9, 3.2], [2, 11, 3.2]), 'outside the opening (west)');
  assert.ok(!crosses(g, [0.2, 9, 0], [0.2, 11, 0]), 'CG too low');
  assert.ok(!crosses(g, [6, 9, 0], [6, 11, 0]), 'over the top');
  assert.ok(!crosses(g, [2, 8, 0], [2, 9.9, 0]), 'not reached yet');
  const e = gateStack({ id: 'e', at: [0, 0], psi: -Math.PI / 2, label: 'E' }).checkpoints[0];
  assert.ok(crosses(e, [2, 0, 1], [2, 0, -1]), 'eastbound = toward -west');
});

test('ladder levels and flag rounding', () => {
  const l = gateStack({ id: 'l', at: [0, 0], psi: 0, levels: 3, passes: [0, Math.PI, 0], label: 'L' });
  const [a, b, c] = l.checkpoints;
  const mid = (cp) => (cp.lo + cp.hi) / 2;
  assert.ok(crosses(a, [mid(a), -1, 0], [mid(a), 1, 0]));
  assert.ok(crosses(b, [mid(b), 1, 0], [mid(b), -1, 0]), 'middle level southbound');
  assert.ok(!crosses(b, [mid(a), 1, 0], [mid(a), -1, 0]), 'bottom height does not count for the middle');
  assert.ok(crosses(c, [mid(c), -1, 0], [mid(c), 1, 0]));
  assert.ok(c.lo > b.hi && b.lo > a.hi, 'levels stacked');
  const f = flag({ id: 'f', at: [0, 0], approach: 0, side: 'left', label: 'F' }).checkpoints[0];
  assert.ok(crosses(f, [3, 4, -1], [3, 4, 1]), 'ahead of the pole, moving west (left turn)');
  assert.ok(!crosses(f, [3, 4, 1], [3, 4, -1]), 'wrong way round');
  assert.ok(!crosses(f, [3, -4, -1], [3, -4, 1]), 'behind the pole');
});

test('race: countdown, order, splits, finish, best', () => {
  const course = { checkpoints: [0, 20, 40].map((n, index) => ({ ...gateStack({ id: `g${index}`, at: [n, 0], psi: 0, label: `G${index}` }).checkpoints[0], index })) };
  const race = new Race(course, 50);
  assert.equal(race.arm(10), true);
  assert.equal(race.arm(10), false, 'arms once');
  assert.deepEqual(race.update(11, [2, -5, 0]), []);
  assert.equal(race.countdownLeft(11), COUNTDOWN - 1);
  assert.deepEqual(race.update(13, [2, -5, 0]).map((e) => e.type), ['go']);
  // Going round gate 0 and through gate 1 first does nothing.
  race.update(13.5, [2, 19, 20]);
  race.update(14, [2, 19, 0]);
  assert.deepEqual(race.update(14.1, [2, 21, 0]), []);
  race.update(15, [2, -1, 0]);
  const e0 = race.update(15.5, [2, 1, 0]);
  assert.equal(e0[0].type, 'gate');
  assert.equal(e0[0].split, 2.5);
  race.update(16, [2, 19, 0]);
  race.update(16.5, [2, 21, 0]);
  race.update(17, [2, 39, 0]);
  const fin = race.update(17.4, [2, 41, 0]);
  assert.equal(fin[0].type, 'finish');
  assert.ok(Math.abs(fin[0].time - 4.4) < 1e-9);
  assert.equal(fin[0].record, true);
  assert.equal(race.best, fin[0].time);
  assert.equal(race.nextCheckpoint, null);
  assert.equal(formatTime(61.234), '01:01.23');
  const dnf = new Race(course);
  dnf.arm(0);
  dnf.update(3, [1, -5, 0]);
  dnf.dnf('HIT GATE', 7);
  assert.equal(dnf.state, 'DNF');
  assert.equal(dnf.elapsed(9), 4);
});

test('obstacles: rotated box, cylinder, bounding reject', () => {
  const box = { kind: 'box', c: [1, 10, 0], h: [1, 3, 0.5], yaw: Math.PI / 2 }; // long axis along west
  assert.ok(inside(box, [1, 10, 2.9]));
  assert.ok(!inside(box, [1, 12, 0]), 'narrow along north once rotated');
  const cyl = { kind: 'cyl', c: [0, 0], r: 0.2, top: 10 };
  assert.ok(inside(cyl, [5, 0.1, 0.1]));
  assert.ok(!inside(cyl, [11, 0, 0]));
  const obs = prepareObstacles([box, cyl]);
  assert.equal(hitObstacle(obs, [[1, 10, 2.9]], [1, 10, 2], 1.5), obs[0]);
  assert.equal(hitObstacle(obs, [[1, 50, 0]], [1, 50, 0], 1.5), null);
});

test('course: openings are clear, pads are clear, sizes as specified', () => {
  const obs = prepareObstacles(RACE_COURSE.obstacles);
  // A vehicle-sized ball (1.0 m: Hadron's half-width less the foot overhang)
  // through the middle of every gate opening touches nothing.
  for (const cp of RACE_COURSE.checkpoints) {
    if (!Number.isFinite(cp.lo)) continue;
    const ball = [];
    for (let k = 0; k < 40; k++) {
      const a = (k / 40) * Math.PI * 2;
      ball.push([cp.focus[0] + Math.sin(a) * 1.0, cp.c[0] - cp.dir[1] * Math.cos(a) * 1.0, cp.c[1] + cp.dir[0] * Math.cos(a) * 1.0]);
    }
    assert.equal(hitObstacle(obs, ball, cp.focus, 1.0), null, `${cp.label} opening clear`);
  }
  for (const pad of [[0, 0], RACE_LANDING]) {
    const ring = [];
    for (let k = 0; k < 24; k++) ring.push([1, pad[0] + 4 * Math.cos(k), pad[1] + 4 * Math.sin(k)]);
    assert.equal(hitObstacle(obs, ring, [1, pad[0], pad[1]], 4), null, `pad ${pad} clear`);
  }
  assert.ok(Math.abs(GATE_OPENING - 6.096) < 1e-9, '5 ft gate x4');
  assert.equal(RACE_COURSE.checkpoints.length, 8);
  assert.ok(RACE_ELEMENTS.find((e) => e.kind === 'ladder').levels === 3);
});

console.log(`${passed} passed`);
