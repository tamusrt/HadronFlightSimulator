// World: renderer, sky, lighting, ground, launch pad and the scenery shared by
// every map. Map-specific objects come from src/maps via setMap().
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { groundTexture, launchPadTexture } from './textures.js';
import { padToWorld } from './frames.js';

// Linear HDR luminance where bloom starts. The exhaust core and flame run at
// 5-12; sunlit white tanks peak near 3.3 and the sky is held under 1.8.
const BLOOM_THRESHOLD = 3.0;

/** A flat ground decal: plane lying on the ground, canvas top toward north. */
export function groundPlane(width, depth, material, y = 0, layer = 1) {
  // Decals sit on the ground plane; polygon offset instead of a height gap
  // keeps them from z-fighting at any distance.
  material.polygonOffset = layer > 0;
  material.polygonOffsetFactor = -layer;
  material.polygonOffsetUnits = -4 * layer;
  const geo = new THREE.PlaneGeometry(width, depth);
  geo.rotateX(-Math.PI / 2);
  geo.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

export class World {
  constructor(container) {
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.5;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);

    const scene = (this.scene = new THREE.Scene());
    scene.fog = new THREE.Fog(0xb4c6d6, 250, 2200);

    this.camera = new THREE.PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.08, 6000);

    // Sky and sun.
    const sky = (this.sky = new Sky());
    sky.scale.setScalar(4500);
    const su = sky.material.uniforms;
    su.turbidity.value = 4;
    su.rayleigh.value = 1.2;
    su.mieCoefficient.value = 0.004;
    su.mieDirectionalG.value = 0.85;
    if (su.cloudCoverage) su.cloudCoverage.value = 0.35;
    compressSkyHighlights(sky.material);
    scene.add(sky);
    const elevation = 38 * (Math.PI / 180);
    const azimuth = 215 * (Math.PI / 180);
    this.sunDir = new THREE.Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
    su.sunPosition.value.copy(this.sunDir);

    // Image-based lighting from the sky.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(1000);
    envSky.material.uniforms.sunPosition.value.copy(this.sunDir);
    if (envSky.material.uniforms.cloudCoverage) envSky.material.uniforms.cloudCoverage.value = 0;
    envScene.add(envSky);
    scene.environment = pmrem.fromScene(envScene, 0.02).texture;
    scene.environmentIntensity = 0.45;

    const sun = (this.sun = new THREE.DirectionalLight(0xfff2dd, 2.4));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -12;
    sc.right = sc.top = 12;
    sc.near = 1;
    sc.far = 120;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    scene.add(sun, sun.target);
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x6b5a40, 0.6));

    this.buildGround();
    this.buildScenery();
    this.mapView = null;

    // Post: bloom only catches the exhaust (HDR values above threshold).
    const composer = (this.composer = new EffectComposer(renderer));
    composer.addPass(new RenderPass(scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(container.clientWidth, container.clientHeight), 0.7, 0.35, BLOOM_THRESHOLD);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());

    this.container = container;
    window.addEventListener('resize', () => this.resize());
  }

  /** Cap the device pixel ratio (phones at 3x render far more pixels than they show). */
  setPixelRatioCap(cap) {
    const r = Math.min(window.devicePixelRatio, cap);
    if (r === this.renderer.getPixelRatio()) return;
    this.renderer.setPixelRatio(r);
    this.composer.setPixelRatio(r);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  buildGround() {
    const r = this.renderer;
    this.groundMat = new THREE.MeshStandardMaterial({ map: groundTexture(r, 900), roughness: 1, metalness: 0 });
    const ground = groundPlane(6000, 6000, this.groundMat, 0, 0);
    this.scene.add(ground);

    // Launch pad at the origin (physics ground is X = 0 everywhere). Layer 6
    // keeps it above map imagery (layers 1-3) and water (4).
    this.launchPad = groundPlane(7, 7, new THREE.MeshStandardMaterial({ map: launchPadTexture(r), roughness: 0.92 }), 0, 6);
    this.scene.add(this.launchPad);
  }

  /** Swap the map-specific scenery. Returns the map's view (progress, animation). */
  setMap(map) {
    if (this.mapView) {
      this.scene.remove(this.mapView.group);
      this.mapView.group.traverse((o) => {
        o.geometry?.dispose();
        for (const m of [o.material].flat()) if (m) { m.map?.dispose(); m.dispose(); }
      });
    }
    this.mapView = map.build({ renderer: this.renderer });
    this.scene.add(this.mapView.group);
    // Generic shrubs, trees and hills only where the map has no scenery of its own.
    this.wilderness.visible = map.wilderness !== false;
    this.groundMat.color.set(map.groundTint ?? 0xffffff);
    this.launchPad.visible = map.padDecals !== false;
    padToWorld([0, map.windsock[0], map.windsock[1]], this.windsockRoot.position);
    return this.mapView;
  }

  buildScenery() {
    const scene = this.scene;
    const wild = (this.wilderness = new THREE.Group());
    scene.add(wild);
    const shadowed = (m) => {
      m.castShadow = m.receiveShadow = true;
      return m;
    };

    const m = new THREE.Matrix4();
    const postMat = new THREE.MeshStandardMaterial({ color: 0x6b6b6b, roughness: 0.6, metalness: 0.5 });

    // Scattered shrubs and trees, clear of the flying area of every map.
    const rand = (() => {
      let s = 1234;
      return () => ((s = (s * 16807) % 2147483647) / 2147483647);
    })();
    const shrubGeo = new THREE.IcosahedronGeometry(0.6, 0);
    const shrubs = new THREE.InstancedMesh(shrubGeo, new THREE.MeshStandardMaterial({ color: 0x55603a, roughness: 1, flatShading: true }), 600);
    const trunkGeo = new THREE.CylinderGeometry(0.12, 0.18, 2, 5);
    trunkGeo.translate(0, 1, 0);
    const crownGeo = new THREE.ConeGeometry(1.4, 4, 7);
    crownGeo.translate(0, 4, 0);
    const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x5a4632 }), 140);
    const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: 0x3f5a32, flatShading: true }), 140);
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    for (let i = 0; i < 600; i++) {
      const rad = 95 + rand() * 500;
      const a = rand() * Math.PI * 2;
      p.set(Math.cos(a) * rad, 0.1, Math.sin(a) * rad);
      s.setScalar(0.5 + rand() * 1.4);
      s.y *= 0.6;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6);
      shrubs.setMatrixAt(i, m.compose(p, q, s));
    }
    for (let i = 0; i < 140; i++) {
      const rad = 110 + rand() * 600;
      const a = rand() * Math.PI * 2;
      p.set(Math.cos(a) * rad, 0, Math.sin(a) * rad);
      s.setScalar(0.8 + rand() * 0.9);
      q.identity();
      m.compose(p, q, s);
      trunks.setMatrixAt(i, m);
      crowns.setMatrixAt(i, m);
    }
    shrubs.castShadow = trunks.castShadow = crowns.castShadow = true;
    wild.add(shrubs, trunks, crowns);

    // Distant hills on the horizon.
    const hills = new THREE.Group();
    const hillMat = new THREE.MeshStandardMaterial({ color: 0x7f7a62, roughness: 1, flatShading: true });
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2 + rand() * 0.1;
      const rad = 1200 + rand() * 600;
      const hgt = 40 + rand() * 160;
      const hill = new THREE.Mesh(new THREE.ConeGeometry(150 + rand() * 250, hgt, 6 + Math.floor(rand() * 4)), hillMat);
      hill.position.set(Math.cos(a) * rad, hgt / 2 - 5, Math.sin(a) * rad);
      hill.rotation.y = rand() * 3;
      hills.add(hill);
    }
    wild.add(hills);

    // Windsock: pole plus a cone that points downwind.
    const sock = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 5, 8), postMat);
    pole.position.y = 2.5;
    sock.add(shadowed(pole));
    const sockGeo = new THREE.CylinderGeometry(0.1, 0.25, 1.4, 12, 1, true); // wide mouth at the pole
    sockGeo.rotateZ(-Math.PI / 2);
    sockGeo.translate(0.7, 0, 0);
    const sockMesh = new THREE.Mesh(sockGeo, new THREE.MeshStandardMaterial({ color: 0xff6a1a, side: THREE.DoubleSide, roughness: 0.8 }));
    const pivot = new THREE.Group();
    pivot.position.y = 4.9;
    pivot.add(shadowed(sockMesh));
    sock.add(pivot);
    scene.add(sock);
    this.windsockRoot = sock;
    this.windsock = pivot;
  }

  /** Point the windsock along the wind (pad velocity [m/s]). */
  setWind(windPad, t) {
    const speed = Math.hypot(windPad[1], windPad[2]);
    const dir = padToWorld([0, windPad[1], windPad[2]]);
    const yaw = Math.atan2(-dir.z, dir.x);
    this.windsock.rotation.set(0, yaw + Math.sin(t * 1.7) * 0.05 * Math.min(speed, 5), 0);
    // Hangs when calm, nearly straight out at 15 mph (6.7 m/s); fills fast at first.
    const fill = Math.sqrt(Math.min(speed / 6.7, 1));
    this.windsock.rotateZ(-(Math.PI / 2) * (1 - 0.96 * fill));
  }

  /** Keep the shadow frustum around the vehicle. */
  followShadow(focus) {
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 60);
    this.sun.target.position.copy(focus);
  }

  render(t) {
    if (this.sky.material.uniforms.time) this.sky.material.uniforms.time.value = t;
    this.composer.render();
  }
}

/**
 * The Sky shader's near-horizon glow reaches luminance 5-8 on the sun side
 * (about 3.5 away from it), far over the bloom threshold, so bloom smeared a
 * white band over the horizon. Roll the sky off with a soft knee so it stays
 * under the threshold; the sun disc itself is left alone so it still blooms.
 */
const SKY_KNEE = 0.8; // luminance where compression starts
const SKY_CEILING = 1.8; // asymptote, below the bloom threshold
function compressSkyHighlights(material) {
  const anchor = 'gl_FragColor = vec4( texColor, 1.0 );';
  if (!material.fragmentShader.includes(anchor)) {
    console.warn('Sky shader changed; horizon compression not applied');
    return;
  }
  material.fragmentShader = material.fragmentShader.replace(
    anchor,
    `{
        float lum = dot( texColor, vec3( 0.2126, 0.7152, 0.0722 ) );
        float knee = ${SKY_KNEE.toFixed(2)};
        float span = ${(SKY_CEILING - SKY_KNEE).toFixed(2)};
        if ( lum > knee ) {
          float over = lum - knee;
          float target = knee + over / ( 1.0 + over / span );
          texColor = mix( texColor * ( target / lum ), texColor, sundisc );
        }
      }
      ${anchor}`,
  );
  material.needsUpdate = true;
}
