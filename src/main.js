// Hadron Flight Simulator: wires the plant, flight computer, input, view and HUD.
import * as THREE from 'three';
import { Simulator, defaultSimulatorConfig, defaultVehicleParams, mat3, quat, windVelocity } from './physics/index.js';
import { FlightComputer, MODES, MODE_LABELS, allocateRcs, defaultFcConfig, directTorque } from './sim/flightComputer.js';
import { Mission } from './sim/mission.js';
import { Race, formatTime } from './sim/race.js';
import { MAPS, mapById } from './maps/index.js';
import { World } from './render/scene.js';
import { VehicleView } from './render/vehicleView.js';
import { ParticlePool } from './render/particles.js';
import { CameraRig } from './render/cameras.js';
import { padToWorld } from './render/frames.js';
import { Keyboard } from './input/keyboard.js';
import { ACTIONS, KEY_AXES, keyLabel, loadKeyboardLayout } from './input/actions.js';
import { DeviceManager } from './input/devices.js';
import { InputMapping } from './input/mapping.js';
import { composePilotInput } from './input/pilot.js';
import { TouchControls, isTouchDevice } from './input/touch.js';
import { GyroInput } from './input/gyro.js';
import { Hud } from './ui/hud.js';
import { Mapper } from './ui/mapper.js';
import { EngineSound } from './audio/sound.js';

const BEST_KEY = 'hadron-race-best-v1';
const CONTROL_DIVIDER = 5; // flight computer at 100 Hz on the 500 Hz plant
const SETTINGS_KEY = 'hadron-sim-settings-v2';
const OLD_SETTINGS_KEY = 'hadron-sim-settings-v1';

const defaultSettings = () => ({
  map: 'airfield',
  wind: 10,
  wdir: 0,
  wnoise: 1.5,
  gusts: true,
  dscale: 1,
  ox: 100,
  servo: true,
  proplimits: true,
  tilt: 15,
  autocut: true,
  trail: false,
  bloom: true,
  sound: true,
  volume: 70,
  touch: isTouchDevice(),
  gyro: false,
  gyrorange: 25,
  gyroinvp: false,
  gyroinvl: false,
});

class App {
  constructor() {
    this.settings = { ...defaultSettings(), ...loadSettings() };
    this.world = new World(document.getElementById('viewport'));
    this.map = mapById(this.settings.map);
    this.mapView = this.world.setMap(this.map);
    this.best = JSON.parse(localStorage.getItem(BEST_KEY) || '{}');
    this.keyboard = new Keyboard();
    this.devices = new DeviceManager();
    this.mapping = new InputMapping();
    this.hud = new Hud();
    this.sound = new EngineSound();
    // iOS only starts audio from touchend / click, not pointerdown.
    for (const ev of ['pointerdown', 'keydown', 'touchend', 'click']) window.addEventListener(ev, () => this.sound.unlock(), { capture: true });
    this.touch = new TouchControls(document.getElementById('touch'), (a) => this.touchAction(a));
    this.gyro = new GyroInput();
    this.gyro.onStatus = (t) => this.hud.toast(t);
    this.gyro.onFail = () => {
      this.settings.gyro = false;
      document.getElementById('s-gyro').checked = false;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
      this.syncButtons();
    };
    document.addEventListener('visibilitychange', () => this.sound.setHidden(document.hidden));
    this.kbAxes = { pitch: 0, yaw: 0, roll: 0, climb: 0 };
    this.devAxes = { pitch: 0, yaw: 0, roll: 0, climb: 0, throttle: null };
    this.leverState = { lastLever: null };
    this.mode = 'assist';
    this.paused = false;
    this.helpOpen = true;
    this.acc = 0;
    this.last = performance.now();
    this.pilotTilt = [0, 0];

    this.buildSim();
    this.view = new VehicleView(this.world.scene, this.sim.vehicle);
    this.rig = new CameraRig(this.world.camera, this.world.renderer.domElement, this.view);
    this.world.renderer.domElement.addEventListener('wheel', (e) => {
      if (this.rig.mode === 'overhead') this.rig.zoomOverhead(Math.sign(e.deltaY) * 0.1);
    });

    const scene = this.world.scene;
    this.dust = new ParticlePool(scene, { count: 2500, color: 0xb3a07c, opacity: 0.55, drag: 1.2, lift: 0.25, grow: 3 });
    this.smoke = new ParticlePool(scene, { count: 1500, color: 0xd8d6d0, opacity: 0.32, drag: 1.8, lift: 0.6, grow: 4 });
    this.gas = new ParticlePool(scene, { count: 400, color: 0xeefaff, opacity: 0.35, drag: 4, lift: 0, grow: 5 });
    this.mapper = new Mapper({
      devices: this.devices,
      mapping: this.mapping,
      keyboard: this.keyboard,
      preview: (axes) => this.previewThrusters(axes),
      toast: (t) => this.hud.toast(t),
      onClose: () => {
        this.last = performance.now();
        this.syncButtons();
      },
    });
    this.devices.onChange = () => this.onDevicesChanged();
    this.keyboard.onChange = () => this.renderKeyHelp();
    this.renderKeyHelp();
    loadKeyboardLayout().then(() => this.renderKeyHelp());
    // If Ctrl is bound to a flight key, Ctrl+W/T/N can still close the tab
    // (browsers will not let a page block them): ask first mid-flight.
    window.addEventListener('beforeunload', (e) => {
      const flying = this.fc.engineOn || this.mission.state === 'FLIGHT';
      if (this.keyboard.ctrlBound && flying) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    this.buildTrail();
    this.bindUi();
    this.applySettings();
  }

  async start() {
    try {
      await this.view.load('./models/Hadron.glb');
    } catch (e) {
      console.error(e);
      document.getElementById('loading').textContent = 'Could not load models/Hadron.glb';
      return;
    }
    document.getElementById('loading').remove();
    document.getElementById('hud').classList.remove('hidden');
    this.view.update(this.sim, 0);
    requestAnimationFrame((t) => this.frame(t));
  }

  // ------------------------------------------------------------------
  // Simulation
  // ------------------------------------------------------------------

  buildSim() {
    const st = this.settings;
    const params = defaultVehicleParams();
    params.nonlinearRcs = st.servo;
    for (const t of params.oxTanks) t.mass *= st.ox / 100;
    const config = defaultSimulatorConfig();
    config.seed = (Math.random() * 2 ** 31) | 0;
    this.sim = new Simulator(params, config);
    this.fc = new FlightComputer(this.sim, defaultFcConfig());
    this.mission = new Mission(this.sim, this.map.target, this.map.obstacles);
    this.race = this.map.course ? new Race(this.map.course, this.best[this.map.id] ?? null) : null;
    this.goFlash = 0;
    this.frozen = false;
    this.applyLiveSettings();
  }

  applyLiveSettings() {
    const st = this.settings;
    const cfg = this.sim.config;
    cfg.wind.speedMph = st.wind;
    cfg.wind.directionDeg = st.wdir;
    cfg.wind.noiseStdMph = st.wnoise;
    cfg.windEnabled = true;
    cfg.gustsEnabled = st.gusts;
    cfg.disturbanceScale = st.dscale;
    cfg.propellantLimits = st.proplimits;
    this.fc.cfg.maxTiltDeg = st.tilt;
    this.fc.cfg.autoCut = st.autocut;
  }

  reset() {
    this.buildSim();
    this.trailCount = 0;
    this.trail.geometry.setDrawRange(0, 0);
    this.dust.clear();
    this.smoke.clear();
    this.gas.clear();
    this.hud.clearHistory();
    this.hud.banner(null);
    this.acc = 0;
    this.view.update(this.sim, 0);
    if (this.rig.mode === 'chase') this.rig.reset();
    this.hud.toast('RESET');
  }

  /** One 100 Hz flight-computer step. */
  control() {
    const dt = CONTROL_DIVIDER * this.sim.config.tickSec;
    const input = composePilotInput({
      mode: this.mode,
      kb: this.kbAxes,
      dev: this.devAxes,
      frame: this.mapping.frame,
      forward: this.rig.forward(),
      c: quat.dcm(this.sim.state.q),
      state: this.leverState,
    });
    this.pilotTilt = this.mode === 'assist' || this.mode === 'angle' ? input.tilt : null;
    this.sim.setThrottle(this.fc.update(input, dt));
  }

  frame(now) {
    const dtReal = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const devices = this.devices.poll();
    const mapped = this.mapping.read(this.devices.byKey, { suppressActions: this.mapper.listening });
    this.kbAxes = sumAxes(this.keyboard.axes(dtReal), this.touch.axes(), this.gyro.axes(dtReal));
    this.devAxes = mapped.axes;
    for (const a of [...this.keyboard.actions(), ...mapped.actions]) this.action(a);
    this.mapper.update(devices, mapped);

    let simDt = 0;
    const sim = this.sim;
    const running = !this.paused && !this.helpOpen && !this.aboutOpen && !this.mapper.isOpen && !this.frozen;
    if (running) {
      this.acc += dtReal;
      const tick = sim.config.tickSec;
      let n = 0;
      while (this.acc >= tick && n < 2000) {
        if (sim.ticks % CONTROL_DIVIDER === 0) this.control();
        sim.tick();
        if (this.race) for (const e of this.race.update(sim.time, sim.state.r)) this.onRaceEvent(e);
        n++;
        this.acc -= tick;
        if (sim.ticks % 25 === 0) {
          this.hud.sample(sim, this.fc);
          this.pushTrail();
        }
        if (this.mission.update()) {
          this.frozen = true;
          this.acc = 0;
          this.onCrash();
          break;
        }
      }
      simDt = n * tick;
    }
    this.handleMessages();

    this.view.update(sim, simDt);
    const focus = padToWorld(sim.state.r);
    this.effects(simDt);
    this.rig.update(focus);
    this.updateSound(running, focus);
    this.world.followShadow(focus);
    this.world.setWind(sim.config.windEnabled ? windVelocity(sim.config.wind, [0, 0, 0]) : [0, 0, 0], now / 1000);

    this.hud.update({
      sim,
      fc: this.fc,
      mission: this.mission,
      paused: this.paused,
      forward: this.rig.forward(),
      tiltCmd: this.pilotTilt,
      target: this.hudTarget(),
      targetLabel: this.race?.nextCheckpoint ? 'GATE' : 'TARGET',
      wind: sim.config.wind.speedMph,
      maxTiltDeg: this.fc.cfg.maxTiltDeg,
    });
    this.mapView.setProgress(this.race);
    this.mapView.update(now / 1000);
    this.hud.updateRace(this.race, sim.time, now / 1000 < this.goFlash, this.raceHint());
    this.world.render(now / 1000);
    requestAnimationFrame((t) => this.frame(t));
  }

  handleMessages() {
    this.syncButtons();
    if (this.fc.event) {
      this.hud.toast(this.fc.event);
      this.fc.event = null;
    }
    const m = this.mission.message;
    if (!m) return;
    this.mission.message = null;
    const r = this.mission.result;
    if (m.kind === 'info') {
      this.hud.toast(m.text);
      this.hud.banner(null);
    } else if (r && m.kind !== 'bad') {
      const sub =
        `sink ${r.sink.toFixed(2)} m/s   drift ${r.drift.toFixed(2)} m/s   tilt ${r.tilt.toFixed(1)}°\n` +
        `miss ${r.miss.toFixed(2)} m ${r.onTarget ? '(ON TARGET)' : '(off target)'}   flight ${r.time.toFixed(1)} s`;
      this.hud.banner(m.kind, m.text, sub);
      clearTimeout(this.bannerTimer);
      this.bannerTimer = setTimeout(() => this.mission.state !== 'CRASHED' && this.hud.banner(null), 7000);
    }
  }

  onCrash() {
    const r = this.mission.result;
    this.race?.dnf(r.reason, this.sim.time);
    this.fc.cut();
    this.sim.setThrottle([0, 0, 0, 0, 0]);
    const sub = `sink ${r.sink.toFixed(2)} m/s   drift ${r.drift.toFixed(2)} m/s   tilt ${r.tilt.toFixed(1)}°\n${this.resetHint()}`;
    this.hud.banner('bad', 'CRASH', `${r.reason}\n${sub}`);
    const at = padToWorld(this.sim.state.r);
    const rand = Math.random;
    this.dust.emit(600, 1, () => {
      const a = rand() * Math.PI * 2;
      const sp = 2 + rand() * 7;
      return { p: [at.x, 0.3 + rand(), at.z], v: [Math.cos(a) * sp, 1 + rand() * 4, Math.sin(a) * sp], life: 2 + rand() * 3, size: 0.8 + rand() * 1.2 };
    });
  }

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------

  action(a) {
    const fc = this.fc;
    switch (a) {
      case 'engine':
        if (this.race?.state === 'READY' && !fc.engineOn && this.mission.state === 'PAD') {
          // Race: the engine key starts the countdown; ignition comes on GO.
          if (!this.frozen && this.race.arm(this.sim.time)) this.hud.toast('GET READY');
        } else if (this.race?.state === 'COUNTDOWN') {
          // No false starts.
        } else if (fc.engineOn) fc.cut('ENGINE CUT');
        else this.ignite();
        break;
      case 'cut':
        fc.cut('ENGINE CUT');
        break;
      case 'modeCycle':
        this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]);
        break;
      case 'camera':
        this.rig.cycle();
        break;
      case 'pause':
        // Esc closes an open card first.
        if (this.helpOpen) this.setHelp(false);
        else if (this.aboutOpen) this.setAbout(false);
        else if (!document.getElementById('settings').classList.contains('hidden')) document.getElementById('settings').classList.add('hidden');
        else {
          this.paused = !this.paused;
          this.last = performance.now();
        }
        break;
      case 'reset':
        this.reset();
        break;
      case 'help':
        this.setHelp(!this.helpOpen);
        break;
      case 'about':
        this.setAbout(!this.aboutOpen);
        break;
      case 'chart':
        document.getElementById('chart').classList.toggle('hidden');
        break;
      case 'trail':
        this.settings.trail = !this.settings.trail;
        document.getElementById('s-trail').checked = this.settings.trail;
        this.applySettings();
        break;
      case 'settings':
        document.getElementById('settings').classList.toggle('hidden');
        break;
      case 'controls':
        this.mapper.toggle();
        break;
    }
    this.syncButtons();
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (mode !== 'assist' && this.mode === 'assist') {
      // Bumpless: start the pilot's throttle from what the computer was commanding.
      this.fc.manualThrottle = this.fc.throttle;
    }
    this.mode = mode;
    this.hud.toast(`${MODE_LABELS[mode].toUpperCase()} MODE`);
    this.syncButtons();
  }

  ignite() {
    const fc = this.fc;
    if (this.frozen) return;
    fc.ignite();
    if (fc.engineOn) {
      if (this.mode !== 'assist') fc.manualThrottle = Math.max(fc.manualThrottle, fc.cfg.idleThrottle);
      this.hud.toast('IGNITION');
    }
  }

  onRaceEvent(e) {
    if (e.type === 'go') {
      this.goFlash = performance.now() / 1000 + 0.9;
      this.ignite();
    } else if (e.type === 'gate') {
      this.hud.toast(`${e.label}  ${formatTime(e.split)}`);
    } else if (e.type === 'finish') {
      this.best[this.map.id] = e.best;
      localStorage.setItem(BEST_KEY, JSON.stringify(this.best));
      this.hud.banner('good', `FINISH  ${formatTime(e.time)}`, e.record ? 'NEW BEST TIME\nland on the H pad' : `best ${formatTime(e.best)}\nland on the H pad`);
      clearTimeout(this.bannerTimer);
      this.bannerTimer = setTimeout(() => this.mission.state !== 'CRASHED' && this.hud.banner(null), 5000);
    }
  }

  /** Where the HUD's target marker and distance point: next gate, else the landing pad. */
  hudTarget() {
    const cp = this.race?.nextCheckpoint;
    return cp ? [cp.focus[1], cp.focus[2]] : this.map.target;
  }

  raceHint() {
    const r = this.race;
    if (!r) return '';
    const key = (id, fallback) => this.keyboard.keysFor(id).map(keyLabel)[0] ?? fallback;
    const touch = this.settings.touch;
    if (r.state === 'READY') return `${touch ? 'ENGINE' : key('engine', 'Engine')} to start the countdown`;
    if (r.state === 'FINISHED' || r.state === 'DNF') return `${touch ? '↺' : key('reset', 'Reset')} to race again`;
    return '';
  }

  setMap(id) {
    if (id === this.map.id) return;
    this.settings.map = id;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    this.map = mapById(id);
    this.mapView = this.world.setMap(this.map);
    this.reset();
    this.rig.reset();
    if (this.rig.mode === 'chase') this.rig.setMode('chase');
    document.getElementById('help-mission').innerHTML = this.map.blurb ?? '';
    this.hud.toast(this.map.name.toUpperCase());
    this.syncButtons();
  }

  resetHint() {
    if (this.settings.touch) return '↺ (top right) to fly again';
    const k = this.keyboard.keysFor('reset').map(keyLabel);
    return k.length ? `${k.join(' / ')} or Reset to fly again` : 'Reset to fly again';
  }

  /** Help tables from the live keymap. */
  renderKeyHelp() {
    const kb = this.keyboard;
    const keys = (codes) => codes.map((c) => `<kbd>${escapeHtml(keyLabel(c))}</kbd>`).join(' ');
    const rows = KEY_AXES.map(({ id, label, pos, neg }) => {
      const a = kb.map.axes[id];
      return a.pos.length || a.neg.length ? `<tr><td>${keys(a.pos)} ${keys(a.neg)}</td><td>${label} (${pos} / ${neg})</td></tr>` : '';
    });
    for (const { id, label } of ACTIONS) if (kb.keysFor(id).length) rows.push(`<tr><td>${keys(kb.keysFor(id))}</td><td>${label}</td></tr>`);
    const touchRows =
      '<tr><th colspan="2">Touch</th></tr>' +
      '<tr><td>Left thumb</td><td>Up / down: climb (Assist) or throttle; left / right: roll</td></tr>' +
      '<tr><td>Right thumb</td><td>Tilt toward / right of the camera</td></tr>' +
      '<tr><td>TILT</td><td>Steer by tilting the phone; CENTER makes your grip level</td></tr>' +
      '<tr><td>ENGINE · CAM · II</td><td>Engine on / off, next camera, pause</td></tr>' +
      '<tr><td>↺ · ☰</td><td>Reset; map, camera and settings menu</td></tr>' +
      '<tr><td>Middle strip</td><td>Drag to orbit, pinch to zoom (Chase, Locked)</td></tr>';
    document.getElementById('help-flying').innerHTML = this.settings.touch ? touchRows : `<tr><th colspan="2">Keyboard</th></tr>${rows.join('')}`;
    document.getElementById('help-sim').innerHTML = this.settings.touch
      ? '<tr><th colspan="2">On screen</th></tr>' +
        '<tr><td>Top bar</td><td>Flight mode</td></tr>' +
        '<tr><td>☰</td><td>Map, camera, controls, settings (Touch section: sticks, tilt sensitivity)</td></tr>' +
        '<tr><td>Gamepad</td><td>Bluetooth pads work too: press a button, then map it under Controls</td></tr>'
      : '<tr><th colspan="2">On screen</th></tr>' +
      '<tr><td>Top bar</td><td>Flight mode</td></tr>' +
      '<tr><td>Right bar</td><td>Map, camera, controls, settings</td></tr>' +
      '<tr><td>Mouse</td><td>Orbit and zoom (Chase, Locked, Overhead)</td></tr>' +
      '<tr><td>Gamepad, joystick</td><td>Press a button, then map it under Controls</td></tr>';
  }

  setAbout(open) {
    this.aboutOpen = open;
    document.getElementById('about').classList.toggle('hidden', !open);
    this.last = performance.now();
  }

  setHelp(open) {
    this.helpOpen = open;
    document.getElementById('help').classList.toggle('hidden', !open);
    this.last = performance.now();
  }

  // ------------------------------------------------------------------
  // Effects
  // ------------------------------------------------------------------

  effects(dt) {
    const cam = this.world.camera;
    const vh = this.world.renderer.domElement.clientHeight;
    if (dt > 0) {
      const sim = this.sim;
      const s = sim.state;
      const view = this.view;
      const rand = Math.random;
      const nozzle = view.bodyToWorld([0.03, 0, 0]);
      const origin = view.bodyToWorld([0, 0, 0]);
      const dir = view.bodyToWorld([-1, 0, 0]).sub(origin);
      const vel = padToWorld(mat3.mulV(quat.dcm(s.q), s.v));
      const main = s.T[0] / sim.vehicle.maxThrust[0];

      if (main > 0.05) {
        // Exhaust smoke from the plume tip (hybrids are smoky).
        this.smoke.emit(80 * main, dt, () => {
          const d = 0.6 + 1.2 * main * rand();
          const jitter = () => (rand() - 0.5) * 1.2;
          return {
            p: [nozzle.x + dir.x * d, nozzle.y + dir.y * d, nozzle.z + dir.z * d],
            v: [vel.x * 0.4 + dir.x * 9 * main + jitter(), vel.y * 0.4 + dir.y * 9 * main + jitter(), vel.z * 0.4 + dir.z * 9 * main + jitter()],
            life: 2.5 + 2 * rand(),
            size: 0.25 + 0.3 * rand(),
          };
        });
        // Ground dust where the plume impinges.
        if (dir.y < -0.2) {
          const t = -nozzle.y / dir.y;
          const reach = 10;
          if (t > 0 && t < reach) {
            const k = main * (1 - t / reach);
            const hit = nozzle.clone().addScaledVector(dir, t);
            this.dust.emit(450 * k, dt, () => {
              const a = rand() * Math.PI * 2;
              const sp = 1 + (3 + 7 * rand()) * k;
              return {
                p: [hit.x + Math.cos(a) * 0.3, 0.1 + rand() * 0.2, hit.z + Math.sin(a) * 0.3],
                v: [Math.cos(a) * sp, 0.2 + rand() * 1.2 * k, Math.sin(a) * sp],
                life: 1.5 + 2 * rand(),
                size: 0.5 + 0.8 * rand(),
              };
            });
          }
        }
      }
      // Cold-gas puffs from the RCS.
      const nozzles = RCS_NOZZLES;
      for (let j = 0; j < 4; j++) {
        const u = s.T[j + 1] / sim.vehicle.maxThrust[j + 1];
        if (u < 0.1) continue;
        const d = sim.vehicle.dirs[j + 1];
        const p = view.bodyToWorld(nozzles[j]);
        const e = view.bodyToWorld([-d[0], -d[1], -d[2]]).sub(origin);
        this.gas.emit(40 * u, dt, () => ({
          p: [p.x + e.x * 0.15, p.y + e.y * 0.15, p.z + e.z * 0.15],
          v: [vel.x + e.x * 5 + (rand() - 0.5), vel.y + e.y * 5 + (rand() - 0.5), vel.z + e.z * 5 + (rand() - 0.5)],
          life: 0.35 + 0.3 * rand(),
          size: 0.06 + 0.05 * rand(),
        }));
      }
    }
    for (const pool of [this.dust, this.smoke, this.gas]) pool.update(dt, cam, vh);
  }

  updateSound(active, focus) {
    const sim = this.sim;
    const cam = this.world.camera;
    const T = sim.state.T;
    const max = sim.vehicle.maxThrust;
    const pans = RCS_NOZZLES.map((n) => {
      const x = this.view.bodyToWorld(n).applyMatrix4(cam.matrixWorldInverse).x;
      return Math.max(-1, Math.min(1, x / 1.2)) * 0.8;
    });
    this.sound.update({
      main: T[0] / max[0],
      rcs: [1, 2, 3, 4].map((j) => T[j] / max[j]),
      pans,
      distance: cam.position.distanceTo(focus),
      active,
    });
  }

  onDevicesChanged() {
    const before = new Set(this.devices.list.map((d) => d.key));
    const list = this.devices.poll();
    const added = list.filter((d) => !before.has(d.key));
    for (const d of added) {
      if (this.mapping.empty && d.standard) {
        this.mapping.applyGamepadDefaults(d);
        this.hud.toast(`${d.name.toUpperCase()} — DEFAULT MAPPING (EDIT IN CONTROLS)`);
      } else {
        this.hud.toast(`${d.name.toUpperCase()} CONNECTED (MAP IT IN CONTROLS)`);
      }
    }
    if (added.length && this.mapper.isOpen) this.mapper.renderMapping();
  }

  /** Mapper preview: what Direct mode would ask of the RCS for these axes. */
  previewThrusters(axes) {
    const sim = this.sim;
    const c = quat.dcm(sim.state.q);
    const input = composePilotInput({
      mode: 'direct',
      kb: { pitch: 0, yaw: 0, roll: 0, climb: 0 },
      dev: axes,
      frame: this.mapping.frame,
      forward: this.rig.forward(),
      c,
      state: { lastLever: null },
    });
    const tau = directTorque(c, input.tilt, input.roll, input.bodyTorque);
    const rcs = allocateRcs(sim.vehicle, sim.vehicle.massProperties(sim.state.m), tau);
    const main = axes.throttle ?? Math.max(0, axes.climb);
    return { rcs, main };
  }

  buildTrail() {
    this.trailMax = 6000;
    this.trailCount = 0;
    const geo = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(this.trailMax * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.trail = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x79dfff, transparent: true, opacity: 0.7 }));
    this.trail.frustumCulled = false;
    this.world.scene.add(this.trail);
  }

  pushTrail() {
    if (this.mission.state !== 'FLIGHT') return;
    if (this.trailCount >= this.trailMax) {
      this.trailPos.copyWithin(0, 3);
      this.trailCount--;
    }
    const p = padToWorld(this.sim.state.r);
    this.trailPos.set([p.x, p.y, p.z], this.trailCount * 3);
    this.trailCount++;
    this.trail.geometry.setDrawRange(0, this.trailCount);
    this.trail.geometry.attributes.position.needsUpdate = true;
  }

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------

  bindUi() {
    const click = (id, action) => document.getElementById(id).addEventListener('click', (e) => {
      e.currentTarget.blur();
      this.action(action);
    });
    click('btn-chart', 'chart');
    click('btn-trail', 'trail');
    click('btn-settings', 'settings');
    click('btn-help', 'help');
    click('btn-about', 'about');
    document.getElementById('about-close').addEventListener('click', () => this.action('about'));
    click('btn-reset', 'reset');
    click('btn-controls', 'controls');
    // Touch UI: the toolbar is a menu that closes once something is picked.
    document.getElementById('toolbar').addEventListener('click', (e) => {
      if (e.target.closest('button')) this.setMenu(false);
    });
    const mapSeg = document.getElementById('map-seg');
    for (const m of MAPS) {
      const b = document.createElement('button');
      b.dataset.map = m.id;
      b.textContent = m.name;
      b.addEventListener('click', () => {
        b.blur();
        this.setMap(m.id);
      });
      mapSeg.appendChild(b);
    }
    document.getElementById('help-mission').innerHTML = this.map.blurb ?? '';
    for (const b of document.querySelectorAll('#mode-seg button')) {
      b.addEventListener('click', () => {
        b.blur();
        this.setMode(b.dataset.mode);
      });
    }
    for (const b of document.querySelectorAll('#camera-seg button')) {
      b.addEventListener('click', () => {
        b.blur();
        this.rig.setMode(b.dataset.camera);
        this.syncButtons();
      });
    }
    document.getElementById('help-close').addEventListener('click', () => this.setHelp(false));
    // Phones: the card can be taller than the screen; a tap beside it also flies.
    document.getElementById('help').addEventListener('click', (e) => {
      if (this.settings.touch && e.target.id === 'help') this.setHelp(false);
    });
    document.getElementById('settings-close').addEventListener('click', () => document.getElementById('settings').classList.add('hidden'));

    const compass = (deg) => {
      const bearing = (360 - deg) % 360; // plant angle runs north -> west
      return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(bearing / 45) % 8] + ` (${Math.round(bearing)}°)`;
    };
    const fmt = {
      wind: (v) => `${v} mph`,
      wdir: compass,
      wnoise: (v) => `${v} mph`,
      dscale: (v) => `${v}×`,
      ox: (v) => `${v}%`,
      tilt: (v) => `${v}°`,
      volume: (v) => `${v}%`,
      gyrorange: (v) => `${v}°`,
    };
    for (const key of Object.keys(defaultSettings())) {
      const input = document.getElementById(`s-${key}`);
      if (!input) continue;
      const out = document.getElementById(`o-${key}`);
      if (input.type === 'checkbox') input.checked = this.settings[key];
      else input.value = this.settings[key];
      if (out) out.textContent = fmt[key](this.settings[key]);
      input.addEventListener('input', () => {
        this.settings[key] = input.type === 'checkbox' ? input.checked : Number(input.value);
        if (out) out.textContent = fmt[key](this.settings[key]);
        this.applySettings();
      });
    }
    this.syncButtons();
  }

  applySettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    this.applyLiveSettings();
    if (this.trail) this.trail.visible = this.settings.trail;
    this.world.bloom.enabled = this.settings.bloom;
    this.sound.enabled = this.settings.sound;
    this.sound.volume = this.settings.volume / 100;
    this.applyTouchSettings();
  }

  applyTouchSettings() {
    const st = this.settings;
    const touch = !!st.touch;
    if (touch !== this.touchUi) {
      this.touchUi = touch;
      document.body.classList.toggle('touch-ui', touch);
      this.touch.setEnabled(touch);
      this.world.setPixelRatioCap(touch ? 1.5 : 2);
      this.setMenu(false);
      this.renderKeyHelp();
    }
    Object.assign(this.gyro.opts, { range: st.gyrorange, invertPitch: st.gyroinvp, invertYaw: st.gyroinvl });
    // Runs inside the tap that changed the setting: iOS asks for permission there.
    if (st.gyro && !this.gyro.wanted) this.gyro.enable();
    else if (!st.gyro && this.gyro.wanted) this.gyro.disable();
  }

  setMenu(open) {
    this.menuOpen = open;
    document.getElementById('toolbar').classList.toggle('open', open);
  }

  /** On-screen buttons (touch UI). */
  touchAction(a) {
    switch (a) {
      case 'engine':
      case 'camera':
      case 'pause':
      case 'reset':
        this.action(a);
        break;
      case 'menu':
        this.setMenu(!this.menuOpen);
        break;
      case 'recenter':
        this.gyro.recenter();
        this.hud.toast('TILT CENTERED');
        break;
      case 'gyro':
        this.settings.gyro = !this.settings.gyro;
        document.getElementById('s-gyro').checked = this.settings.gyro;
        this.applySettings();
        if (this.settings.gyro) this.hud.toast('TILT ON: HOLD LEVEL, TAP CENTER');
        break;
      case 'fullscreen':
        toggleFullscreen();
        break;
    }
    this.syncButtons();
  }

  syncButtons() {
    for (const b of document.querySelectorAll('#mode-seg button')) b.classList.toggle('on', b.dataset.mode === this.mode);
    for (const b of document.querySelectorAll('#camera-seg button')) b.classList.toggle('on', b.dataset.camera === this.rig.mode);
    for (const b of document.querySelectorAll('#map-seg button')) b.classList.toggle('on', b.dataset.map === this.map.id);
    document.getElementById('btn-trail').classList.toggle('on', this.settings.trail);
    document.getElementById('btn-chart').classList.toggle('on', !document.getElementById('chart').classList.contains('hidden'));
    document.getElementById('btn-about').classList.toggle('on', !!this.aboutOpen);
    document.getElementById('btn-settings').classList.toggle('on', !document.getElementById('settings').classList.contains('hidden'));
    document.getElementById('btn-controls').classList.toggle('on', this.mapper.isOpen);
    this.touch?.sync({ engineOn: this.fc.engineOn, gyroOn: this.gyro.enabled, paused: this.paused, menuOpen: this.menuOpen });
  }
}

function loadSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) return JSON.parse(saved);
    // Earlier versions defaulted the trail on; keep the rest, start it off.
    const old = JSON.parse(localStorage.getItem(OLD_SETTINGS_KEY) || '{}');
    delete old.trail;
    return old;
  } catch {
    return {};
  }
}

/** Add pilot axes from several sources (keyboard, touch sticks, tilt). */
function sumAxes(...list) {
  const out = { pitch: 0, yaw: 0, roll: 0, climb: 0 };
  for (const a of list) for (const k in out) out[k] += a[k] ?? 0;
  return out;
}

function toggleFullscreen() {
  const d = document;
  const el = d.documentElement;
  if (d.fullscreenElement || d.webkitFullscreenElement) {
    (d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d);
    return;
  }
  const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
  Promise.resolve(req?.call(el, { navigationUI: 'hide' }))
    .then(() => screen.orientation?.lock?.('landscape'))
    .catch(() => {});
}

function escapeHtml(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

// RCS nozzle positions, body frame [m].
const RCS_NOZZLES = [[-0.424, 0.84, 0.03], [-0.424, -0.84, -0.03], [-0.424, 0.03, 0.84], [-0.424, -0.03, -0.84]];

const app = new App();
app.start();
window.hadron = app; // handy from the console
