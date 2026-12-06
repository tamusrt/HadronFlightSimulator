// Engine sounds, synthesized with Web Audio (no sample files).
//   Main engine: low rumble (brown noise) and roar (band-passed noise),
//   both following thrust.
//   RCS: a cold-gas hiss per thruster, panned by where it is on screen, with
//   a valve click as it opens.
// Browsers only start audio after a user gesture, so unlock() is called from
// the first click or key press.

const SMOOTH = 0.04; // [s] time constant for level changes

function noiseBuffer(ctx, seconds, fill) {
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  fill(buf.getChannelData(0), ctx.sampleRate);
  return buf;
}

const white = (d) => {
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
};
const brown = (d) => {
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    d[i] = last * 3.5;
  }
};
export class EngineSound {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.7;
    this.rcsOn = [false, false, false, false];
    this.lastMain = 0;
  }

  /** Create the audio graph; call from a user gesture. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    this.white = noiseBuffer(ctx, 2, white);
    const loop = (buffer, offset = 0) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.loop = true;
      s.start(0, offset);
      return s;
    };
    const chain = (src, ...nodes) => {
      let n = src;
      for (const m of nodes) n = n.connect(m);
      return n;
    };
    const filter = (type, f, q = 0.7) => {
      const n = ctx.createBiquadFilter();
      n.type = type;
      n.frequency.value = f;
      n.Q.value = q;
      return n;
    };
    const gain = () => {
      const g = ctx.createGain();
      g.gain.value = 0;
      return g;
    };

    // Main engine.
    this.rumbleLp = filter('lowpass', 120);
    this.rumble = gain();
    chain(loop(noiseBuffer(ctx, 3, brown)), this.rumbleLp, this.rumble, this.master);
    this.roarBp = filter('bandpass', 600, 0.6);
    this.roar = gain();
    chain(loop(this.white), this.roarBp, this.roar, this.master);

    // RCS thrusters.
    this.rcs = [0, 1, 2, 3].map((i) => {
      const g = gain();
      const pan = ctx.createStereoPanner();
      chain(loop(this.white, 0.37 * (i + 1)), filter('bandpass', 4200 + 300 * i, 0.9), g, pan, this.master);
      return { gain: g, pan };
    });
  }

  /** Short filtered noise burst (valve click, ignition thump). */
  burst(dur, type, freq, level, pan = 0) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.white;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    s.connect(f).connect(g).connect(p).connect(this.master);
    s.start(t, Math.random());
    s.stop(t + dur);
  }

  /**
   * main: main-engine thrust fraction 0..1; rcs: four thrust fractions;
   * pans: four stereo positions -1..1; distance: camera to vehicle [m];
   * active: false when paused or crashed (silence).
   */
  update({ main, rcs, pans, distance, active }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const set = (param, v) => param.setTargetAtTime(v, t, SMOOTH);
    const near = Math.pow(Math.min(1, 8 / Math.max(distance, 1)), 0.7);
    set(this.master.gain, this.enabled && active ? this.volume * Math.max(near, 0.08) : 0);
    if (!active) {
      main = 0;
      rcs = [0, 0, 0, 0];
    }

    set(this.rumble.gain, 0.9 * Math.pow(main, 0.7));
    set(this.rumbleLp.frequency, 90 + 220 * main);
    set(this.roar.gain, 0.4 * main);
    set(this.roarBp.frequency, 400 + 1000 * main);
    if (active && main > 0.05 && this.lastMain <= 0.05) this.burst(0.5, 'lowpass', 220, 0.9);
    this.lastMain = main;

    rcs.forEach((u, i) => {
      const r = this.rcs[i];
      set(r.gain.gain, 0.22 * u);
      r.pan.pan.setTargetAtTime(pans[i], t, 0.05);
      const on = u > 0.1;
      if (on && !this.rcsOn[i]) this.burst(0.03, 'highpass', 1500, 0.25, pans[i]);
      this.rcsOn[i] = on;
    });
  }

  /** Stop processing while the page is hidden. */
  setHidden(hidden) {
    if (!this.ctx) return;
    if (hidden) this.ctx.suspend();
    else this.ctx.resume();
  }
}
