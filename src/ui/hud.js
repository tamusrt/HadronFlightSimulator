// DOM heads-up display: flight data, propulsion, tilt indicator, strip chart.
import { lowestFootHeight, mat3, quat } from '../physics/index.js';
import { formatTime } from '../sim/race.js';

const $ = (id) => document.getElementById(id);
const RAD = 180 / Math.PI;

export class Hud {
  constructor() {
    this.el = {};
    for (const id of ['fd-alt', 'fd-vs', 'fd-hs', 'fd-tilt', 'fd-hdg', 'fd-rate', 'fd-g', 'fd-mass', 'fd-tw', 'fd-tgt', 'fd-wind',
      'pr-main', 'pr-main-cmd', 'pr-main-pct', 'pr-prop', 'pr-prop-pct', 'pr-gn2', 'pr-gn2-pct', 'pr-burn',
      'st-engine', 'st-flight', 'st-met', 'st-paused', 'fd-tgt-label',
      'race', 'race-time', 'race-gate', 'race-best', 'race-hint', 'countdown', 'banner', 'banner-text', 'banner-sub', 'toast']) {
      this.el[id] = $(id);
    }
    this.rcs = $('pr-rcs').getContext('2d');
    this.att = $('att').getContext('2d');
    this.chartCanvas = $('chart-canvas');
    this.chart = this.chartCanvas.getContext('2d');
    this.history = [];
    this.toastTimer = 0;
    this.frame = 0;
  }

  /** Race panel and countdown. race: Race or null; go: show "GO!". */
  updateRace(race, time, go, hint) {
    const el = this.el;
    el.race.classList.toggle('hidden', !race);
    if (!race) {
      el.countdown.classList.add('hidden');
      return;
    }
    const total = race.checkpoints.length;
    const st = race.state;
    el.race.className = `panel ${st === 'FINISHED' ? 'finished' : st === 'DNF' ? 'dnf' : st === 'RUNNING' ? 'running' : ''}`;
    el['race-time'].textContent = st === 'DNF' ? `DNF ${formatTime(race.elapsed(time))}` : formatTime(race.elapsed(time));
    const next = race.nextCheckpoint;
    el['race-gate'].textContent = st === 'FINISHED' ? `${total}/${total} FINISHED` : next ? `${race.next + 1}/${total} ${next.label}` : `${race.next}/${total}`;
    el['race-best'].textContent = `BEST ${formatTime(race.best)}`;
    el['race-hint'].textContent = hint;
    const left = race.countdownLeft(time);
    const showCount = st === 'COUNTDOWN' || go;
    el.countdown.classList.toggle('hidden', !showCount);
    el.countdown.classList.toggle('go', st !== 'COUNTDOWN');
    if (showCount) el.countdown.textContent = st === 'COUNTDOWN' ? String(Math.max(1, Math.ceil(left))) : 'GO!';
  }

  toast(text) {
    const t = this.el.toast;
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  banner(kind, text, sub) {
    const b = this.el.banner;
    if (!kind) {
      b.classList.add('hidden');
      return;
    }
    b.className = kind;
    this.el['banner-text'].textContent = text;
    this.el['banner-sub'].textContent = sub ?? '';
    this.el['banner-sub'].style.display = sub ? '' : 'none';
  }

  /** Record a chart sample (call at ~20 Hz of sim time). */
  sample(sim, fc) {
    const s = sim.state;
    const c = quat.dcm(s.q);
    this.history.push({
      t: sim.time,
      alt: lowestFootHeight(s, sim.vehicle),
      vs: mat3.mulV(c, s.v)[0],
      vsCmd: fc.vzCmd,
      thr: s.T[0] / sim.vehicle.maxThrust[0],
      tilt: Math.acos(Math.min(1, c[0])) * RAD,
    });
    while (this.history.length && this.history[0].t < sim.time - 30) this.history.shift();
  }

  clearHistory() {
    this.history = [];
  }

  update(ctx) {
    const { sim, fc, mission, paused, forward, tiltCmd, target, wind } = ctx;
    const el = this.el;
    const s = sim.state;
    const v = sim.vehicle;
    const c = quat.dcm(s.q);
    const vPad = mat3.mulV(c, s.v);
    const alt = Math.max(0, lowestFootHeight(s, v));
    const hs = Math.hypot(vPad[1], vPad[2]);
    const tilt = Math.acos(Math.min(1, c[0])) * RAD;
    const hdg = ((-Math.atan2(c[7], c[4]) * RAD) % 360 + 360) % 360;
    const rate = Math.hypot(s.w[1], s.w[2]) * RAD;
    const tw = s.T[0] / (s.m * v.params.gravity);
    const miss = Math.hypot(s.r[1] - target[0], s.r[2] - target[1]);

    el['fd-alt'].textContent = alt.toFixed(2);
    el['fd-vs'].textContent = (vPad[0] >= 0 ? '+' : '') + vPad[0].toFixed(2);
    el['fd-hs'].textContent = hs.toFixed(2);
    el['fd-tilt'].textContent = tilt.toFixed(1);
    el['fd-hdg'].textContent = String(Math.round(hdg) % 360).padStart(3, '0');
    el['fd-rate'].textContent = rate.toFixed(1);
    // Contact impulses land in a single 2 ms tick; smooth for display.
    const g = sim.specificForce[0] / v.params.gravity;
    this.gFilt = this.gFilt === undefined || sim.time < 0.01 ? g : this.gFilt + (g - this.gFilt) * 0.08;
    el['fd-g'].textContent = this.gFilt.toFixed(2);
    el['fd-mass'].textContent = s.m.toFixed(1);
    el['fd-tw'].textContent = tw.toFixed(2);
    el['fd-tgt'].textContent = miss.toFixed(1);
    el['fd-wind'].textContent = wind.toFixed(0);
    // Colour the sink rate and tilt as landing limits approach.
    const flag = (node, warn, bad) => {
      node.parentElement.classList.toggle('warn', warn && !bad);
      node.parentElement.classList.toggle('bad', bad);
    };
    const low = alt < 3;
    flag(el['fd-vs'], low && vPad[0] < -1.5, low && vPad[0] < -2);
    flag(el['fd-hs'], low && hs > 0.7, low && hs > 1);
    flag(el['fd-tilt'], tilt > 8, tilt > 10);

    // Propulsion.
    const main = s.T[0] / v.maxThrust[0];
    el['pr-main'].style.height = `${main * 100}%`;
    el['pr-main-cmd'].style.bottom = `calc(${sim.throttle[0] * 100}% - 1px)`;
    el['pr-main-pct'].textContent = `${Math.round(main * 100)}%`;
    const prop = sim.mainPropRemaining;
    const gn2 = sim.gn2Remaining;
    el['pr-prop'].style.width = `${prop * 100}%`;
    el['pr-prop-pct'].textContent = `${Math.round(prop * 100)}%`;
    el['pr-gn2'].style.width = `${gn2 * 100}%`;
    el['pr-gn2-pct'].textContent = `${Math.round(gn2 * 100)}%`;
    const flow = v.massFlowPerNewton[0] * Math.max(s.T[0], 0.75 * v.maxThrust[0]);
    const left = (prop * v.burnableMass) / flow;
    el['pr-burn'].textContent = s.T[0] > 1 ? `${left.toFixed(0)} s at ${Math.round(main * 100)}%` : `${left.toFixed(0)} s at 75%`;
    this.drawRcs(sim);

    // Status.
    let eng = ['ENGINE SAFE', 'off'];
    if (fc.engineOn) eng = s.T[0] > 0.4 * v.maxThrust[0] ? ['BURNING', 'burn'] : ['ENGINE IDLE', 'idle'];
    else if (s.T[0] > 5) eng = ['SHUTDOWN', 'idle'];
    el['st-engine'].textContent = eng[0];
    el['st-engine'].className = `badge ${eng[1]}`;
    const fl = { PAD: ['ON PAD', ''], FLIGHT: ['IN FLIGHT', 'ap'], LANDED: ['LANDED', 'good'], CRASHED: ['CRASHED', 'bad'] }[mission.state];
    el['st-flight'].textContent = fl[0];
    el['st-flight'].className = `badge ${fl[1]}`;
    const met = mission.liftoffTime === null ? 0 : sim.time - mission.liftoffTime;
    el['st-met'].textContent = `T+ ${String(Math.floor(met / 60)).padStart(2, '0')}:${(met % 60).toFixed(1).padStart(4, '0')}`;
    el['st-paused'].classList.toggle('hidden', !paused);
    el['fd-tgt-label'].textContent = ctx.targetLabel ?? 'TARGET';

    this.drawAttitude(c, vPad, s.r, forward, tiltCmd, target, ctx.maxTiltDeg);
    if (++this.frame % 2 === 0 && !this.chartCanvas.parentElement.classList.contains('hidden')) this.drawChart();
  }

  drawRcs(sim) {
    const max = sim.vehicle.maxThrust;
    drawThrusters(this.rcs, 132, [1, 2, 3, 4].map((k) => sim.state.T[k] / max[k]), sim.throttle.slice(1));
  }

  drawAttitude(c, vPad, r, forward, tiltCmd, target, maxTiltDeg) {
    const g = this.att;
    const W = 220;
    const cx = W / 2;
    const R = 96;
    const maxDeg = Math.max(20, maxTiltDeg + 5);
    const k = R / maxDeg;
    g.clearRect(0, 0, W, W);
    // Pad (north, west) -> screen, with camera forward up.
    const fN = forward.x;
    const fW = -forward.z;
    const toScreen = (n, w, scale) => {
      const fwd = n * fN + w * fW;
      const right = -(n * -fW + w * fN); // right = forward rotated -90 deg (west is left of north)
      return [cx + right * scale, cx - fwd * scale];
    };
    g.strokeStyle = 'rgba(255,255,255,0.14)';
    g.fillStyle = 'rgba(143,160,176,0.9)';
    g.font = '10px ui-monospace, monospace';
    g.lineWidth = 1;
    for (let d = 5; d <= maxDeg; d += 5) {
      g.beginPath();
      g.arc(cx, cx, d * k, 0, Math.PI * 2);
      g.stroke();
      g.fillText(`${d}°`, cx + 3, cx - d * k + 11);
    }
    g.beginPath();
    g.moveTo(cx - R, cx);
    g.lineTo(cx + R, cx);
    g.moveTo(cx, cx - R);
    g.lineTo(cx, cx + R);
    g.stroke();
    // Tilt limit ring.
    g.strokeStyle = 'rgba(255,204,77,0.5)';
    g.setLineDash([4, 4]);
    g.beginPath();
    g.arc(cx, cx, maxTiltDeg * k, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);

    // North marker.
    const [nx, ny] = toScreen(1, 0, R + 8);
    g.fillStyle = '#cfd8e1';
    g.font = '600 11px ui-monospace, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('N', nx, ny);

    // Target bearing.
    const dn = target[0] - r[1];
    const dw = target[1] - r[2];
    const dist = Math.hypot(dn, dw);
    if (dist > 0.3) {
      const [tx, ty] = toScreen(dn / dist, dw / dist, R - 2);
      g.fillStyle = '#ff6b5e';
      g.beginPath();
      g.arc(tx, ty, 5, 0, Math.PI * 2);
      g.fill();
    }

    // Horizontal velocity (1 m/s = 4 deg of ring).
    const [vx, vy] = toScreen(vPad[1], vPad[2], k * 4);
    const clampLine = (x, y) => {
      const dx = x - cx;
      const dy = y - cx;
      const l = Math.hypot(dx, dy);
      return l > R ? [cx + (dx * R) / l, cx + (dy * R) / l] : [x, y];
    };
    const [vxc, vyc] = clampLine(vx, vy);
    g.strokeStyle = '#5fe08a';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(cx, cx);
    g.lineTo(vxc, vyc);
    g.stroke();

    // Commanded tilt (Assist / Angle only; Acro and Direct command rates and torques).
    if (tiltCmd) {
      const [cxs, cys] = toScreen(tiltCmd[0], tiltCmd[1], k * maxTiltDeg);
      g.strokeStyle = '#79dfff';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(cxs, cys, 9, 0, Math.PI * 2);
      g.stroke();
    }

    // Body axis tilt.
    const hN = c[3];
    const hW = c[6];
    const hl = Math.hypot(hN, hW);
    const tilt = Math.acos(Math.min(1, c[0])) * RAD;
    const [bx, by] = hl > 1e-9 ? clampLine(...toScreen(hN / hl, hW / hl, tilt * k)) : [cx, cx];
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(bx, by, 5.5, 0, Math.PI * 2);
    g.fill();

    g.textAlign = 'left';
    g.fillStyle = '#8fa0b0';
    g.font = '10px ui-monospace, monospace';
    g.fillText('TILT', 6, 10);
  }

  drawChart() {
    const g = this.chart;
    const W = this.chartCanvas.width / 2; // drawn at 2x for sharpness
    const H = this.chartCanvas.height / 2;
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.clearRect(0, 0, W, H);
    const h = this.history;
    if (h.length < 2) return;
    const t1 = h[h.length - 1].t;
    const t0 = t1 - 30;
    const X = (t) => 60 + ((t - t0) / 30) * (W - 70);
    const altMax = Math.max(5, ...h.map((p) => p.alt)) * 1.1;
    const vsMax = Math.max(2, ...h.map((p) => Math.abs(p.vs))) * 1.1;
    g.strokeStyle = 'rgba(255,255,255,0.1)';
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = 8 + (i * (H - 16)) / 4;
      g.beginPath();
      g.moveTo(60, y);
      g.lineTo(W - 10, y);
      g.stroke();
    }
    const series = (key, color, lo, hi, dash) => {
      g.strokeStyle = color;
      g.lineWidth = 1.6;
      g.setLineDash(dash ?? []);
      g.beginPath();
      h.forEach((p, i) => {
        const y = 8 + (1 - (p[key] - lo) / (hi - lo)) * (H - 16);
        if (i === 0) g.moveTo(X(p.t), y);
        else g.lineTo(X(p.t), y);
      });
      g.stroke();
      g.setLineDash([]);
    };
    series('thr', 'rgba(255,150,60,0.9)', 0, 1);
    series('vsCmd', 'rgba(95,224,138,0.45)', -vsMax, vsMax, [4, 4]);
    series('vs', '#5fe08a', -vsMax, vsMax);
    series('alt', '#ffffff', 0, altMax);
    const last = h[h.length - 1];
    g.font = '10px ui-monospace, monospace';
    g.textAlign = 'left';
    g.fillStyle = '#fff';
    g.fillText(`ALT ${last.alt.toFixed(1)} m`, 4, 16);
    g.fillText(`/${altMax.toFixed(0)}`, 4, 28);
    g.fillStyle = '#5fe08a';
    g.fillText(`V/S ${last.vs.toFixed(1)}`, 4, 48);
    g.fillText(`±${vsMax.toFixed(1)}`, 4, 60);
    g.fillStyle = '#ff963c';
    g.fillText(`THR ${(100 * last.thr).toFixed(0)}%`, 4, 80);
    g.fillStyle = '#8fa0b0';
    g.fillText('last 30 s', 4, H - 8);
  }
}

/**
 * RCS diagram, top view looking down body -x (+Z up, +Y right).
 * actual / command: throttles in thruster order +Y, -Y, +Z, -Z.
 */
export function drawThrusters(g, W, actual, command) {
  const cx = W / 2;
  const s = W / 132;
  g.clearRect(0, 0, W, W);
  g.strokeStyle = 'rgba(255,255,255,0.25)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(cx, cx, 20 * s, 0, Math.PI * 2);
  g.stroke();
  const slots = [
    { dx: 1, dy: 0, label: '+Y' },
    { dx: -1, dy: 0, label: '−Y' },
    { dx: 0, dy: -1, label: '+Z' },
    { dx: 0, dy: 1, label: '−Z' },
  ];
  g.font = `600 ${Math.round(10 * s)}px ui-monospace, monospace`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  slots.forEach(({ dx, dy, label }, j) => {
    const u = actual[j];
    const x0 = cx + dx * 24 * s;
    const y0 = cx + dy * 24 * s;
    const len = 30 * s;
    const w = 12 * s;
    g.fillStyle = 'rgba(255,255,255,0.07)';
    rect(g, x0, y0, dx, dy, len, w);
    g.fillStyle = `rgba(121,223,255,${0.35 + 0.65 * u})`;
    rect(g, x0, y0, dx, dy, len * u, w);
    if (command) {
      const cmd = command[j];
      g.fillStyle = '#fff';
      const tx = x0 + dx * len * cmd;
      const ty = y0 + dy * len * cmd;
      if (dx) g.fillRect(tx - 1, ty - w / 2 - 2, 2, w + 4);
      else g.fillRect(tx - w / 2 - 2, ty - 1, w + 4, 2);
    }
    g.fillStyle = '#8fa0b0';
    g.fillText(label, cx + dx * 60 * s, cx + dy * 60 * s + (dy ? 0 : -12 * s));
  });
}

function rect(g, x0, y0, dx, dy, len, w) {
  if (dx) g.fillRect(dx > 0 ? x0 : x0 - len, y0 - w / 2, len, w);
  else g.fillRect(x0 - w / 2, dy > 0 ? y0 : y0 - len, w, len);
}
