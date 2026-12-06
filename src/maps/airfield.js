// The real test site: an airfield, rebuilt from public data by
// tools/site/build-airfield.py. Ground: USDA NAIP orthoimagery in three
// layers (whole site, 1.2 km, 512 m around the launch point). On top: OSM
// buildings (extruded, roofs coloured from the imagery), tanks and the water
// tower, the 138 kV power line, lamp posts, ponds, and ~39k trees found in
// the NAIP near-infrared band. Everything solid is also an obstacle.
// Data credits are in the About card (index.html).
import * as THREE from 'three';
import { groundPlane } from '../render/scene.js';
import { padToWorld } from '../render/frames.js';
import { prepareObstacles } from '../sim/obstacles.js';
import { PHASES, TOWER_HEIGHT, decodeTrees, powerPoles, siteObstacles, wireCurves } from './airfieldData.js';
import site from './airfield/site.json';

const TARGET = [20, -5]; // on the runway, 20 m north and 5 m east of the launch point
const TREE_DETAIL_RANGE = 350; // [m] nearer trees get rounder crowns, trunks and shadows

const trees = decodeTrees(site);
const obstacles = prepareObstacles(siteObstacles(site, trees));

/** Shape in pad (north, west) -> geometry in world space lying on the ground. */
function footprintShape(poly) {
  return new THREE.Shape(poly.map(([n, w]) => new THREE.Vector2(n, w)));
}
const toWorldXZ = (geo) => geo.rotateX(-Math.PI / 2); // (n, w, h) -> world (x = n, y = h, z = -w)

export const airfield = {
  id: 'airfield',
  name: 'RELLIS',
  target: TARGET,
  windsock: [-25, 35],
  obstacles,
  course: null,
  wilderness: false, // the imagery and site trees replace the generic scenery
  padDecals: false, // fly from the bare runway
  groundColor: site.groundColor,

  build({ renderer }) {
    const group = new THREE.Group();
    const loader = new THREE.TextureLoader();
    const aniso = renderer.capabilities.getMaxAnisotropy();

    // Ground imagery, coarse to fine.
    site.imagery.forEach((layer, i) => {
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, color: 0xdedede }); // the bright concrete otherwise washes out
      const plane = groundPlane(layer.size[0], layer.size[1], mat, 0, 1 + i);
      padToWorld([0, layer.center[0], layer.center[1]], plane.position);
      plane.visible = false;
      loader.load(layer.url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = aniso;
        mat.map = tex;
        mat.needsUpdate = true;
        plane.visible = true;
      });
      group.add(plane);
    });

    // Ponds: a slightly glossy surface over the imagery.
    const waterMat = new THREE.MeshStandardMaterial({ color: 0x2b4650, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.88, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 });
    for (const poly of site.water) group.add(new THREE.Mesh(toWorldXZ(new THREE.ShapeGeometry(footprintShape(poly))), waterMat));

    // Buildings: walls plus a roof tinted like the roof in the photo.
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xcfc8ba, roughness: 0.85 });
    for (const b of site.buildings) {
      const geo = toWorldXZ(new THREE.ExtrudeGeometry(footprintShape(b.poly), { depth: b.height, bevelEnabled: false }));
      const roof = new THREE.MeshStandardMaterial({ color: new THREE.Color(b.roof ?? '#b8b4ac'), roughness: 0.8 });
      const mesh = new THREE.Mesh(geo, [roof, wallMat]);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }

    // Tanks and the elevated water tower.
    const white = new THREE.MeshStandardMaterial({ color: 0xe6e6e2, roughness: 0.6, metalness: 0.2 });
    for (const t of site.tanks) {
      if (t.kind === 'water_tower') {
        const tower = new THREE.Group();
        const bowlR = Math.min(t.r, 8);
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(bowlR, bowlR * 0.75, 9, 24), white);
        tank.position.y = t.height - 6;
        const cap = new THREE.Mesh(new THREE.ConeGeometry(bowlR, 3, 24), white);
        cap.position.y = t.height - 0.5;
        tower.add(tank, cap);
        const legGeo = new THREE.CylinderGeometry(0.35, 0.45, t.height - 10, 8);
        for (let k = 0; k < 4; k++) {
          const leg = new THREE.Mesh(legGeo, white);
          const a = (k * Math.PI) / 2 + Math.PI / 4;
          leg.position.set(Math.cos(a) * bowlR * 0.6, (t.height - 10) / 2, Math.sin(a) * bowlR * 0.6);
          tower.add(leg);
        }
        const column = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, t.height - 10, 12), white);
        column.position.y = (t.height - 10) / 2;
        tower.add(column);
        tower.traverse((o) => (o.castShadow = o.receiveShadow = true));
        padToWorld([0, t.at[0], t.at[1]], tower.position);
        group.add(tower);
      } else {
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(t.r, t.r, t.height, 24), white);
        padToWorld([t.height / 2, t.at[0], t.at[1]], tank.position);
        tank.castShadow = tank.receiveShadow = true;
        group.add(tank);
      }
    }

    // Power line: monopoles with cross-arms, sagging conductors.
    const steel = new THREE.MeshStandardMaterial({ color: 0x8d9194, roughness: 0.55, metalness: 0.6 });
    const poleGeo = new THREE.CylinderGeometry(0.25, 0.45, TOWER_HEIGHT, 10);
    poleGeo.translate(0, TOWER_HEIGHT / 2, 0);
    const armGeo = new THREE.BoxGeometry(0.25, 0.25, 6.4);
    for (const p of powerPoles(site)) {
      const pole = new THREE.Group();
      pole.add(new THREE.Mesh(poleGeo, steel));
      const arm = new THREE.Mesh(armGeo, steel);
      arm.position.y = PHASES[0][1] + 0.3;
      pole.add(arm);
      pole.traverse((o) => (o.castShadow = true));
      padToWorld([0, p.at[0], p.at[1]], pole.position);
      pole.rotation.y = p.heading;
      group.add(pole);
    }
    const wireMat = new THREE.LineBasicMaterial({ color: 0x2a2a2a });
    for (const curve of wireCurves(site, 16)) {
      const pts = curve.map((q) => padToWorld(q));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat));
    }

    // Lamp posts, flagpoles, pumpjacks.
    const lampGeo = new THREE.CylinderGeometry(0.08, 0.13, 1, 6);
    lampGeo.translate(0, 0.5, 0);
    const lamps = site.poles.filter((p) => p.kind !== 'pumpjack');
    const lampMesh = new THREE.InstancedMesh(lampGeo, steel, lamps.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const v = new THREE.Vector3();
    lamps.forEach((p, i) => {
      padToWorld([0, p.at[0], p.at[1]], v);
      lampMesh.setMatrixAt(i, m.compose(v, q, s.set(1, p.height, 1)));
    });
    lampMesh.castShadow = true;
    group.add(lampMesh);
    const jackMat = new THREE.MeshStandardMaterial({ color: 0x4a4d50, roughness: 0.7, metalness: 0.4 });
    for (const p of site.poles.filter((x) => x.kind === 'pumpjack')) {
      const jack = new THREE.Mesh(new THREE.BoxGeometry(4, p.height, 1), jackMat);
      padToWorld([p.height / 2, p.at[0], p.at[1]], jack.position);
      jack.castShadow = true;
      group.add(jack);
    }

    // Trees: crown + trunk instances, nearer ones finer and shadow-casting.
    const near = trees.filter((t) => Math.hypot(t.at[0], t.at[1]) < TREE_DETAIL_RANGE);
    const far = trees.filter((t) => Math.hypot(t.at[0], t.at[1]) >= TREE_DETAIL_RANGE);
    const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true, envMapIntensity: 0.35 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 });
    const color = new THREE.Color();
    let seed = 99;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const addTrees = (list, detail, shadows) => {
      const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, detail), crownMat, list.length);
      const trunkGeo = new THREE.CylinderGeometry(0.1, 0.16, 1, 5);
      trunkGeo.translate(0, 0.5, 0);
      const trunks = shadows ? new THREE.InstancedMesh(trunkGeo, trunkMat, list.length) : null;
      list.forEach((t, i) => {
        const trunkTop = 0.3 * t.height;
        padToWorld([trunkTop + 0.35 * t.height, t.at[0], t.at[1]], v);
        q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rand() * 6.28);
        crowns.setMatrixAt(i, m.compose(v, q, s.set(t.radius, 0.36 * t.height, t.radius)));
        color.setHSL(0.2 + rand() * 0.07, 0.38 + rand() * 0.2, 0.09 + rand() * 0.06); // dark olive, like the canopy in the photo
        crowns.setColorAt(i, color);
        if (trunks) {
          padToWorld([0, t.at[0], t.at[1]], v);
          trunks.setMatrixAt(i, m.compose(v, q.identity(), s.set(Math.sqrt(t.radius) * 0.8, trunkTop + 0.2 * t.height, Math.sqrt(t.radius) * 0.8)));
        }
      });
      crowns.castShadow = shadows;
      group.add(crowns);
      if (trunks) {
        trunks.castShadow = true;
        group.add(trunks);
      }
    };
    addTrees(near, 1, true);
    addTrees(far, 0, false);

    return { group, setProgress() {}, update() {} };
  },
};
