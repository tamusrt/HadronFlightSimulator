// Airfield map data: decoding, obstacles, and a clear launch and landing area.  (part of `npm test`)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeTrees, powerPoles, siteObstacles, wireCurves, TOWER_HEIGHT } from '../src/maps/airfieldData.js';
import { hitObstacle, inside, prepareObstacles } from '../src/sim/obstacles.js';

const site = JSON.parse(readFileSync(new URL('../src/maps/airfield/site.json', import.meta.url)));
const TARGET = [20, -5]; // keep in step with src/maps/airfield.js

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };

const trees = decodeTrees(site);
const obstacles = prepareObstacles(siteObstacles(site, trees));

test('trees decode to plausible sizes inside the site', () => {
  assert.equal(trees.length, site.trees.count);
  const b = site.bounds;
  for (const t of trees) {
    assert.ok(t.height > 1 && t.height < 40, `height ${t.height}`);
    assert.ok(t.radius > 0.5 && t.radius < 15, `radius ${t.radius}`);
    assert.ok(t.at[0] <= b.north + 1 && t.at[0] >= -b.south - 1, `north ${t.at[0]}`);
    assert.ok(t.at[1] <= b.west + 1 && t.at[1] >= -b.east - 1, `west ${t.at[1]}`);
  }
});

test('every building, tank, pole and wire becomes an obstacle', () => {
  const count = (name) => obstacles.filter((o) => o.name === name).length;
  assert.equal(count('BUILDING'), site.buildings.length);
  assert.equal(count('TREE'), trees.length);
  assert.equal(count('POWER POLE'), powerPoles(site).length);
  assert.ok(count('POWER LINE') > 0);
  assert.ok(site.buildings.length > 20 && trees.length > 1000);
});

test('prism and capsule containment', () => {
  const prism = { kind: 'prism', poly: [[0, 0], [10, 0], [10, 10], [0, 10]], top: 5 };
  assert.ok(inside(prism, [2, 5, 5]));
  assert.ok(!inside(prism, [6, 5, 5]), 'above the roof');
  assert.ok(!inside(prism, [2, 11, 5]), 'outside the footprint');
  const L = { kind: 'prism', poly: [[0, 0], [10, 0], [10, 3], [3, 3], [3, 10], [0, 10]], top: 5 };
  assert.ok(!inside(L, [1, 6, 6]), 'in the notch of an L');
  assert.ok(inside(L, [1, 1, 6]));
  const wire = { kind: 'capsule', a: [20, 0, 0], b: [18, 100, 0], r: 0.25 };
  assert.ok(inside(wire, [19, 50, 0.2]));
  assert.ok(!inside(wire, [19, 50, 0.4]));
  assert.ok(!inside(wire, [20, -1, 0]), 'past the end');
});

test('conductors hang between pole tops and above the ground', () => {
  for (const c of wireCurves(site)) for (const p of c) assert.ok(p[0] > 15 && p[0] < TOWER_HEIGHT, `wire height ${p[0]}`);
});

test('launch pad, target pad and the hop between them are clear', () => {
  const probe = (n, w) => {
    const pts = [];
    for (let up = 0; up <= 30; up += 1) for (const [dn, dw] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) pts.push([up, n + dn, w + dw]);
    return hitObstacle(obstacles, pts, [15, n, w], 16);
  };
  for (let s = 0; s <= 1; s += 0.1) {
    const hit = probe(TARGET[0] * s, TARGET[1] * s);
    assert.equal(hit, null, `${hit?.name} at ${s}`);
  }
  // The runways are ~45 m wide; real brush starts ~35 m east of the launch point.
  const near = obstacles.filter((o) => Math.hypot(o.bound[0], o.bound[1]) < 25);
  assert.deepEqual(near.map((o) => o.name), []);
});

test('grid lookup matches brute force', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 400; i++) {
    const p = [rand() * 25, (rand() - 0.5) * 1200, (rand() - 0.5) * 1200];
    const a = hitObstacle(obstacles, [p], p, 0.01);
    const b = obstacles.find((o) => inside(o, p)) ?? null;
    assert.equal(a?.name ?? null, b?.name ?? null, `at ${p}`);
  }
});

console.log(`airfield: ${passed} tests passed`);
