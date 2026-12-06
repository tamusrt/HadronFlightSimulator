// The vehicle: CAD model, exhaust plumes and engine light.
//
// The view hangs off a "pad" group carrying PAD_TO_WORLD, so everything below
// is in physics coordinates: the body node is placed at the body origin
// (r - C cg) with the body->pad attitude, and children are in body metres.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { quat, mat3 } from '../physics/index.js';
import { PAD_TO_WORLD, padQuat } from './frames.js';

// The Onshape assembly origin sits 0.444 m below the GNC body origin along
// x: this lines up the model's foot balls (x = -0.943) and RCS nozzles
// (x = -0.856) with the plant's feet (-0.499) and thrusters (-0.407).
export const MODEL_OFFSET_X = 0.444;

// Nozzle exits in model coordinates (from the Hadron visualizer).
const NOZZLES = {
  main: [-0.414, 0, 0],
  rcs: [
    [-0.868, 0.84, 0.03], // +Y
    [-0.868, -0.84, -0.03], // -Y
    [-0.868, 0.03, 0.84], // +Z
    [-0.868, -0.03, -0.84], // -Z
  ],
};

const plumeVertex = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewDir;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormalV = normalize(normalMatrix * normal);
    vViewDir = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const plumeFragment = /* glsl */ `
  uniform float uThrottle;
  uniform float uTime;
  uniform vec3 uCore;
  uniform vec3 uEdge;
  uniform float uIntensity;
  uniform float uDiamonds;
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewDir;
  float hash(float n) { return fract(sin(n) * 43758.5453); }
  float noise(float x) { float i = floor(x); float f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
  void main() {
    float t = vUv.y;                       // 0 at the nozzle, 1 at the tip
    float facing = abs(dot(vNormalV, vViewDir));
    float body = pow(facing, 1.6);         // soft edges
    float fade = pow(1.0 - t, 1.3);
    float flicker = 0.8 + 0.35 * noise(uTime * 31.0 + t * 9.0) - 0.15 * noise(uTime * 57.0 - t * 23.0);
    float diamonds = 1.0 + uDiamonds * 0.5 * pow(max(0.0, sin(t * 28.0 - 1.2)), 6.0) * (1.0 - t);
    vec3 color = mix(uCore, uEdge, smoothstep(0.0, 0.7, t));
    float a = body * fade * flicker * diamonds * uThrottle;
    gl_FragColor = vec4(color * a * uIntensity, a);
  }
`;

/** Lathe flame shape along +y from y = 0 (nozzle) to y = 1 (tip). */
function flameGeometry(r0, bulge, segments = 28) {
  const pts = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = r0 * (1 + bulge * Math.sin(Math.min(t * 1.25, 1) * Math.PI * 0.5)) * Math.sqrt(Math.max(0, 1 - t * t));
    pts.push(new THREE.Vector2(Math.max(r, 1e-4), t));
  }
  return new THREE.LatheGeometry(pts, segments);
}

function plumeMaterial(core, edge, intensity, diamonds = 0) {
  return new THREE.ShaderMaterial({
    vertexShader: plumeVertex,
    fragmentShader: plumeFragment,
    uniforms: {
      uThrottle: { value: 0 },
      uTime: { value: 0 },
      uCore: { value: new THREE.Color(core) },
      uEdge: { value: new THREE.Color(edge) },
      uIntensity: { value: intensity },
      uDiamonds: { value: diamonds },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

export class VehicleView {
  constructor(scene, vehicle) {
    this.pad = new THREE.Group();
    this.pad.quaternion.copy(PAD_TO_WORLD);
    scene.add(this.pad);
    this.body = new THREE.Group();
    this.pad.add(this.body);
    this.vehicle = vehicle;

    this.model = new THREE.Group();
    this.model.position.x = MODEL_OFFSET_X;
    this.body.add(this.model);

    // Main engine: outer flame, bright core.
    const up = new THREE.Vector3(0, 1, 0);
    const exhaustMain = new THREE.Vector3(-1, 0, 0);
    this.mainPlume = new THREE.Group();
    this.mainPlume.position.set(NOZZLES.main[0] + MODEL_OFFSET_X, 0, 0);
    this.mainPlume.quaternion.setFromUnitVectors(up, exhaustMain);
    this.mainOuter = new THREE.Mesh(flameGeometry(0.055, 1.6), plumeMaterial(0xffe1a8, 0xff6a1c, 6.0, 1));
    this.mainCore = new THREE.Mesh(flameGeometry(0.04, 0.5), plumeMaterial(0xdfe8ff, 0xffb070, 12.0, 1.5));
    this.mainPlume.add(this.mainOuter, this.mainCore);
    this.body.add(this.mainPlume);

    this.light = new THREE.PointLight(0xff9a4a, 0, 30, 1.5);
    this.light.position.set(NOZZLES.main[0] + MODEL_OFFSET_X - 1.2, 0, 0);
    this.body.add(this.light);

    // RCS: cold-gas GN2 jets along the plant's thrust directions (reversed).
    this.rcsPlumes = NOZZLES.rcs.map((p, j) => {
      const k = j + 1;
      const d = vehicle.dirs[k];
      const g = new THREE.Group();
      g.position.set(p[0] + MODEL_OFFSET_X, p[1], p[2]);
      g.quaternion.setFromUnitVectors(up, new THREE.Vector3(-d[0], -d[1], -d[2]));
      const mesh = new THREE.Mesh(flameGeometry(0.012, 3.5, 16), plumeMaterial(0xe8fbff, 0x79dfff, 1.6));
      g.add(mesh);
      this.body.add(g);
      return mesh;
    });
    this.time = 0;
  }

  async load(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    gltf.scene.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        const m = o.material;
        if (m && m.isMeshStandardMaterial) {
          // Satin rather than gloss: sun glints on the white tanks stay
          // mostly under the bloom threshold (scene.js), so bloom stays on
          // the exhaust.
          m.roughness = Math.max(m.roughness, 0.6);
          m.metalness = Math.min(m.metalness, 0.5);
          m.envMapIntensity = 0.9;
        }
      }
    });
    this.model.add(gltf.scene);
  }

  /** Place the vehicle from the plant state and drive the plumes. */
  update(sim, dt) {
    const s = sim.state;
    const mp = sim.vehicle.massProperties(s.m);
    const c = quat.dcm(s.q);
    const cg = mat3.mulV(c, mp.cg);
    this.body.position.set(s.r[0] - cg[0], s.r[1] - cg[1], s.r[2] - cg[2]);
    padQuat(s.q, this.body.quaternion);

    this.time += dt;
    const max = sim.vehicle.maxThrust;
    const main = s.T[0] / max[0];
    const jitter = 1 + 0.04 * Math.sin(this.time * 90) + 0.03 * Math.sin(this.time * 47);
    this.mainPlume.visible = main > 0.01;
    this.mainPlume.scale.set(1, (0.5 + 1.5 * main) * jitter, 1);
    for (const m of [this.mainOuter, this.mainCore]) {
      m.material.uniforms.uThrottle.value = Math.min(1, 0.3 + main);
      m.material.uniforms.uTime.value = this.time;
    }
    this.mainCore.scale.set(1, 0.45, 1);
    this.light.intensity = main * 18 * jitter;

    this.rcsPlumes.forEach((mesh, j) => {
      const u = s.T[j + 1] / max[j + 1];
      mesh.visible = u > 0.01;
      mesh.scale.set(1, 0.08 + 0.32 * u, 1);
      mesh.material.uniforms.uThrottle.value = Math.min(1, 0.25 + u);
      mesh.material.uniforms.uTime.value = this.time;
    });
  }

  /** World-space position of a body-frame point. */
  bodyToWorld(p, out = new THREE.Vector3()) {
    return this.body.localToWorld(out.set(p[0], p[1], p[2]));
  }
}
