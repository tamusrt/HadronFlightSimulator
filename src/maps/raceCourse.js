// MultiGP-style race course (layout in raceLayout.js). Builds the gates,
// ladder and flag from their obstacle boxes, number labels, and the "next
// gate" highlight: the frame glows green, a translucent portal fills the
// opening, an arrow shows the pass direction and a beacon marks it from afar.
// The gate after that is tinted amber, passed ones go grey.
import * as THREE from 'three';
import { groundPlane } from '../render/scene.js';
import { targetPadTexture } from '../render/textures.js';
import { padToWorld } from '../render/frames.js';
import { boxMesh, cylMesh, labelSprite, stripeTexture } from './build.js';
import { RACE_COURSE, RACE_ELEMENTS, RACE_LANDING } from './raceLayout.js';
import { FLAG_HEIGHT } from './course.js';

// Highlight materials stay under the bloom threshold: a glow, not a flare.
const HIGHLIGHT = {
  next: () => new THREE.MeshStandardMaterial({ color: 0x1c8a4e, emissive: 0x2bff88, emissiveIntensity: 0.5, roughness: 0.8 }),
  deck: () => new THREE.MeshStandardMaterial({ color: 0xa8700f, emissive: 0xffa000, emissiveIntensity: 0.25, roughness: 0.8 }),
  done: () => new THREE.MeshStandardMaterial({ color: 0x6d7378, roughness: 0.9 }),
};

/** World-space rotation.y that turns local +x toward pad heading (dn, dw). */
const yawOf = (d) => Math.atan2(d[1], d[0]);

export const raceCourse = {
  id: 'race',
  name: 'Race course',
  target: RACE_LANDING,
  windsock: [-8, -10],
  obstacles: RACE_COURSE.obstacles,
  course: RACE_COURSE,
  blurb:
    '<b>Race</b>: <b>Space</b> on the pad starts the countdown. Fly the gates in order (the next one glows green, ' +
    'the arrow shows the direction), then land on the <span class="red">H</span> pad. Touching anything is a crash.',

  build({ renderer }) {
    const group = new THREE.Group();

    const pad = groundPlane(5, 5, new THREE.MeshStandardMaterial({ map: targetPadTexture(renderer), transparent: true, roughness: 0.92, alphaTest: 0.5 }), 0, 6);
    padToWorld([0, RACE_LANDING[0], RACE_LANDING[1]], pad.position);
    group.add(pad);

    const cover = (a, b, opts) => {
      const tex = stripeTexture(a, b, opts);
      return (len) => {
        const t = tex.clone();
        t.needsUpdate = true;
        t.repeat.set(1, Math.max(1, Math.round(len / 1.2)));
        return new THREE.MeshStandardMaterial({ map: t, roughness: 0.75 });
      };
    };
    const covers = {
      gate: cover('#ff6a13', '#1d1d1d'),
      ladder: cover('#2f7bff', '#f1f1f1'),
      finish: cover('#f4f4f4', '#151515', { checker: true }),
      flag: cover('#ffd23a', '#e2332b'),
    };
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.5, metalness: 0.4 });

    // Meshes per element box, so checkpoints can recolour them.
    const meshesOf = new Map();
    for (const e of RACE_ELEMENTS) {
      const kind = e.id === 'finish' ? 'finish' : e.kind;
      const meshes = e.boxes.map((b) => {
        const len = 2 * Math.max(...b.h);
        const mesh = boxMesh(b, covers[kind](len));
        mesh.userData.base = mesh.material;
        group.add(mesh);
        return mesh;
      });
      for (const c of e.cyls) group.add(cylMesh(c, poleMat));
      meshesOf.set(e.id, meshes);
    }

    // Number labels at each checkpoint.
    const byId = new Map(RACE_ELEMENTS.map((e) => [e.id, e]));
    for (const cp of RACE_COURSE.checkpoints) {
      const e = byId.get(cp.element);
      const sprite = labelSprite(String(cp.index + 1), { height: 1.4 });
      if (e.kind === 'flag') {
        padToWorld([FLAG_HEIGHT + 1.2, e.at[0], e.at[1]], sprite.position);
      } else {
        // Beside the opening, on the right as you fly through it.
        const right = [cp.dir[1], -cp.dir[0]];
        const off = e.opening / 2 + 1.3;
        padToWorld([cp.focus[0] + e.opening / 2 - 0.9, e.at[0] + right[0] * off, e.at[1] + right[1] * off], sprite.position);
      }
      group.add(sprite);
    }

    // Next-gate markers, moved to whichever checkpoint is next.
    const portal = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x2bff88, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    const arrow = new THREE.Group();
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0x5dffa6, transparent: true, opacity: 0.85, depthWrite: false });
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.3, 16), arrowMat);
    head.rotation.z = -Math.PI / 2;
    head.position.x = 0.65;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 1.4, 10), arrowMat);
    shaft.rotation.z = -Math.PI / 2;
    shaft.position.x = -0.6;
    arrow.add(head, shaft);
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 60, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x2bff88, transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    );
    group.add(portal, arrow, beacon);

    let shown = null;
    let current = null;
    const apply = (next, active) => {
      for (const meshes of meshesOf.values()) for (const m of meshes) m.material = m.userData.base;
      const paint = (cp, kind) => {
        const meshes = meshesOf.get(cp.element);
        const mat = HIGHLIGHT[kind]();
        for (const i of cp.highlight) meshes[i].material = mat;
      };
      RACE_COURSE.checkpoints.forEach((cp) => {
        if (cp.index < next) paint(cp, 'done');
      });
      const cps = RACE_COURSE.checkpoints;
      if (active && cps[next + 1]) paint(cps[next + 1], 'deck');
      current = active ? cps[next] ?? null : null;
      if (current) paint(current, 'next');
      portal.visible = arrow.visible = beacon.visible = !!current;
      if (!current) return;
      const cp = current;
      const e = byId.get(cp.element);
      const flagGate = e.kind === 'flag';
      const width = flagGate ? 2 * cp.half : e.opening;
      const height = flagGate ? 9 : e.opening;
      const centerUp = flagGate ? height / 2 : cp.focus[0];
      padToWorld([centerUp, cp.c[0], cp.c[1]], portal.position);
      portal.rotation.set(0, yawOf(cp.dir) + Math.PI / 2, 0);
      portal.scale.set(width, height, 1);
      padToWorld([flagGate ? 4 : cp.focus[0], cp.c[0], cp.c[1]], arrow.position);
      arrow.rotation.set(0, yawOf(cp.dir), 0);
      arrow.userData.base = arrow.position.clone();
      arrow.userData.dir = padToWorld([0, cp.dir[0], cp.dir[1]]);
      padToWorld([30 + (flagGate ? 0 : cp.focus[0] + e.opening / 2), cp.c[0], cp.c[1]], beacon.position);
    };

    return {
      group,
      /** race: Race (or null before the first update). */
      setProgress(race) {
        const active = !!race && (race.state === 'READY' || race.state === 'COUNTDOWN' || race.state === 'RUNNING');
        const key = `${race?.next ?? 0}:${active}`;
        if (key === shown) return;
        shown = key;
        apply(race?.next ?? 0, active);
      },
      update(t) {
        if (!current) return;
        const pulse = 0.5 + 0.5 * Math.sin(t * 5);
        const mesh = meshesOf.get(current.element)[current.highlight[0]];
        mesh.material.emissiveIntensity = 0.3 + 0.5 * pulse;
        portal.material.opacity = 0.07 + 0.08 * pulse;
        if (arrow.userData.base) arrow.position.copy(arrow.userData.base).addScaledVector(arrow.userData.dir, Math.sin(t * 3) * 0.5);
      },
    };
  },
};
