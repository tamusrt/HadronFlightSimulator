// three.js helpers for map builders. Meshes are made from the same obstacle
// records the collision check uses (src/sim/obstacles.js), so what you see is
// what you hit.
import * as THREE from 'three';
import { padToWorld } from '../render/frames.js';

export const shadowed = (m) => {
  m.castShadow = m.receiveShadow = true;
  return m;
};

/** Mesh for a box obstacle { c: [up, north, west], h: [hu, ha, hb], yaw }. */
export function boxMesh(o, material) {
  const geo = new THREE.BoxGeometry(2 * o.h[1], 2 * o.h[0], 2 * o.h[2]);
  const mesh = shadowed(new THREE.Mesh(geo, material));
  padToWorld(o.c, mesh.position);
  mesh.rotation.y = o.yaw;
  return mesh;
}

/** Mesh for a vertical cylinder obstacle { c: [north, west], r, top }. */
export function cylMesh(o, material, segments = 12) {
  const mesh = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(o.r, o.r, o.top, segments), material));
  padToWorld([o.top / 2, o.c[0], o.c[1]], mesh.position);
  return mesh;
}

/** Place an object at pad (north, west) on the ground, turned to heading psi. */
export function placeAt(obj, at, psi = 0, up = 0) {
  padToWorld([up, at[0], at[1]], obj.position);
  obj.rotation.y = psi;
  return obj;
}

/** Text on a sprite that always faces the camera. */
export function labelSprite(text, { color = '#ffffff', background = 'rgba(10,14,20,0.75)', height = 1.2 } = {}) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = 'bold 96px system-ui, sans-serif';
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 64;
  c.width = w;
  c.height = 140;
  g.font = font;
  g.fillStyle = background;
  g.beginPath();
  g.roundRect(0, 0, w, 140, 28);
  g.fill();
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, 74);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, toneMapped: false }));
  sprite.scale.set((height * w) / 140, height, 1);
  return sprite;
}

/** Repeating diagonal stripes, for padded gate covers and the finish gate. */
export function stripeTexture(a, b, { checker = false, repeat = 4 } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = a;
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = b;
  if (checker) {
    g.fillRect(0, 0, 64, 64);
    g.fillRect(64, 64, 64, 64);
  } else {
    for (let k = -128; k < 256; k += 64) {
      g.beginPath();
      g.moveTo(k, 0);
      g.lineTo(k + 32, 0);
      g.lineTo(k + 32 + 128, 128);
      g.lineTo(k + 128, 128);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  return tex;
}
