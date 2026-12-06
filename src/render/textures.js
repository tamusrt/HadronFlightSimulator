// Procedural canvas textures: ground, concrete pads and markings.
import * as THREE from 'three';

function canvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function finish(c, repeat, renderer) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

/** Dry scrub / packed dirt, tileable. */
export function groundTexture(renderer, repeat) {
  const size = 1024;
  const [c, g] = canvas(size);
  const r = rng(7);
  g.fillStyle = '#8d7d5f';
  g.fillRect(0, 0, size, size);
  const blot = (x, y, rad, color, alpha) => {
    g.globalAlpha = alpha;
    g.fillStyle = color;
    for (const dx of [-size, 0, size])
      for (const dy of [-size, 0, size]) {
        g.beginPath();
        g.arc(x + dx, y + dy, rad, 0, Math.PI * 2);
        g.fill();
      }
  };
  for (let i = 0; i < 900; i++) {
    const pick = r();
    const color = pick < 0.35 ? '#7a6a4c' : pick < 0.6 ? '#9c8c6b' : pick < 0.8 ? '#6f6b45' : '#a59675';
    blot(r() * size, r() * size, 6 + r() * 60, color, 0.08 + r() * 0.12);
  }
  // Scrub tufts and pebbles.
  for (let i = 0; i < 2600; i++) {
    const pick = r();
    const color = pick < 0.5 ? '#5d6238' : pick < 0.75 ? '#4f4a33' : '#b8ab8d';
    blot(r() * size, r() * size, 0.8 + r() * 2.8, color, 0.35 + r() * 0.4);
  }
  g.globalAlpha = 1;
  return finish(c, repeat, renderer);
}

/** Square launch pad: concrete slabs, scorch, stripes and lettering. */
export function launchPadTexture(renderer) {
  const size = 1024;
  const [c, g] = canvas(size);
  const r = rng(3);
  g.fillStyle = '#a9a7a1';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(80,80,80,0.08)' : 'rgba(255,255,255,0.07)';
    g.fillRect(r() * size, r() * size, 1 + r() * 4, 1 + r() * 4);
  }
  // Slab joints every quarter.
  g.strokeStyle = 'rgba(60,60,60,0.55)';
  g.lineWidth = 3;
  for (let k = 1; k < 4; k++) {
    g.beginPath();
    g.moveTo((k * size) / 4, 0);
    g.lineTo((k * size) / 4, size);
    g.moveTo(0, (k * size) / 4);
    g.lineTo(size, (k * size) / 4);
    g.stroke();
  }
  // Scorch mark.
  const grad = g.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size * 0.32);
  grad.addColorStop(0, 'rgba(25,22,20,0.85)');
  grad.addColorStop(0.5, 'rgba(40,35,30,0.4)');
  grad.addColorStop(1, 'rgba(40,35,30,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  // Hazard border.
  const band = 38;
  g.save();
  g.beginPath();
  g.rect(0, 0, size, size);
  g.rect(band, band, size - 2 * band, size - 2 * band);
  g.clip('evenodd');
  g.fillStyle = '#e2b52a';
  g.fillRect(0, 0, size, size);
  g.fillStyle = '#1d1d1d';
  for (let x = -size; x < 2 * size; x += 70) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + 35, 0);
    g.lineTo(x + 35 + size, size);
    g.lineTo(x + size, size);
    g.fill();
  }
  g.restore();
  g.fillStyle = 'rgba(240,240,235,0.85)';
  g.font = 'bold 64px sans-serif';
  g.textAlign = 'center';
  g.fillText('HADRON', size / 2, size - 80);
  g.font = 'bold 40px sans-serif';
  g.fillText('N ↑', size / 2, 110);
  const t = finish(c, 1, renderer);
  return t;
}

/** Round landing target with a ring and an H. */
export function targetPadTexture(renderer) {
  const size = 1024;
  const [c, g] = canvas(size);
  const r = rng(11);
  g.clearRect(0, 0, size, size);
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
  g.fillStyle = '#9b9a95';
  g.fill();
  g.save();
  g.clip();
  for (let i = 0; i < 3000; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(70,70,70,0.08)' : 'rgba(255,255,255,0.06)';
    g.fillRect(r() * size, r() * size, 1 + r() * 4, 1 + r() * 4);
  }
  g.restore();
  g.lineWidth = 34;
  g.strokeStyle = '#e8e8e2';
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 60, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 14;
  g.strokeStyle = '#d23b2f';
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 110, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#e8e8e2';
  g.font = 'bold 440px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('H', size / 2, size / 2 + 20);
  return finish(c, 1, renderer);
}

/** Soft round sprite for particles. */
export function puffTexture() {
  const size = 128;
  const [c, g] = canvas(size);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
