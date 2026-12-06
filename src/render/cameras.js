// Camera modes: chase (orbit around the vehicle), ground observer, onboard
// (leg camera looking down past an RCS thruster), fixed FPV (first-person
// camera bolted to the top of the airframe), locked (orbit like chase, but
// the orbit turns with the vehicle) and overhead.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { padToWorld } from './frames.js';

export const CAMERA_MODES = ['chase', 'ground', 'onboard', 'fixed', 'locked', 'overhead'];
export const CAMERA_LABELS = { chase: 'Chase', ground: 'Ground observer', onboard: 'Onboard', fixed: 'Fixed FPV', locked: 'Locked', overhead: 'Overhead' };

// Fixed cameras, body frame (x up the vehicle axis; the model top is at
// x = 1.04 m). Both look along body +Y, the axis the HUD heading (HDG) uses;
// it points north on the pad, down the race course. They move with every
// rotation of the vehicle like an FPV drone camera: with camera-relative
// controls (the default), pushing pitch forward tips the view down.
const FIXED_MOUNT = [1.3, 0.3, 0];
const FIXED_DOWN = (20 * Math.PI) / 180;
const FIXED_LOOK = [FIXED_MOUNT[0] - Math.sin(FIXED_DOWN), FIXED_MOUNT[1] + Math.cos(FIXED_DOWN), 0];

// Locked: starts behind and above (body frame); the mouse orbits and zooms
// from there, and the camera keeps that spot relative to the airframe.
const LOCKED_START = [3.4, -7.5, 0];

export class CameraRig {
  constructor(camera, dom, view) {
    this.camera = camera;
    this.view = view;
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.minDistance = 1.5;
    this.controls.maxDistance = 150;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.mode = 'chase';
    this.focus = new THREE.Vector3();
    this.lastFocus = null;
    this.observer = padToWorld([1.7, -11, 7]);
    this.overheadHeight = 30;
    this.reset();
  }

  reset() {
    this.focus.set(0, 0.9, 0);
    this.camera.position.set(-7.5, 3.2, 5.5);
    this.controls.target.copy(this.focus);
    this.lastFocus = this.focus.clone();
    this.camera.fov = 55;
    this.camera.updateProjectionMatrix();
  }

  setMode(mode) {
    this.mode = mode;
    this.controls.enabled = mode === 'chase' || mode === 'locked';
    // Locked orbits in the body frame; world-up limits would fight it.
    this.controls.minPolarAngle = mode === 'locked' ? 0.01 : 0;
    this.controls.maxPolarAngle = mode === 'locked' ? Math.PI - 0.01 : Math.PI * 0.495;
    this.locked = null;
    if (mode === 'chase') {
      this.camera.up.set(0, 1, 0);
      this.camera.fov = 55;
      const dir = new THREE.Vector3(-0.75, 0.32, 0.55).normalize();
      this.camera.position.copy(this.focus).addScaledVector(dir, 10);
      this.controls.target.copy(this.focus);
    }
    this.camera.updateProjectionMatrix();
  }

  cycle() {
    const i = CAMERA_MODES.indexOf(this.mode);
    this.setMode(CAMERA_MODES[(i + 1) % CAMERA_MODES.length]);
  }

  /** Horizontal forward direction (world) used for camera-relative controls. */
  forward(out = new THREE.Vector3()) {
    if (this.mode === 'overhead') {
      out.set(1, 0, 0); // north up
    } else if (this.mode === 'onboard') {
      // Heading of the body +y axis: the camera looks out past the +Y leg.
      this.view.body.localToWorld(out.set(0, 1, 0)).sub(this.view.body.getWorldPosition(new THREE.Vector3()));
    } else if (this.mode === 'locked' && this.locked) {
      // Where the camera looks around the vehicle, from the body-frame offset.
      const [, b, c] = this.locked;
      const [, ey, ez] = this.bodyAxes();
      out.copy(ey).multiplyScalar(-b).addScaledVector(ez, -c);
    } else if (this.mode === 'fixed') {
      // Heading of body +y, not of the (tilted-down) view ray: leaning
      // sideways then does not swing "forward" and feed back into the controls.
      this.view.body.localToWorld(out.set(0, 1, 0)).sub(this.view.body.getWorldPosition(new THREE.Vector3()));
    } else {
      this.camera.getWorldDirection(out);
    }
    out.y = 0;
    if (out.lengthSq() < 1e-8) out.set(1, 0, 0);
    return out.normalize();
  }

  update(focus) {
    this.focus.copy(focus);
    const cam = this.camera;
    switch (this.mode) {
      case 'chase': {
        // Carry the camera with the vehicle; orbit/zoom stay under the mouse.
        const delta = focus.clone().sub(this.lastFocus);
        cam.position.add(delta);
        this.controls.target.copy(focus);
        this.controls.update();
        if (cam.position.y < 0.3) cam.position.y = 0.3;
        break;
      }
      case 'ground': {
        cam.up.set(0, 1, 0);
        cam.position.copy(this.observer);
        cam.lookAt(focus);
        const dist = cam.position.distanceTo(focus);
        cam.fov = THREE.MathUtils.clamp((2 * Math.atan(3.2 / dist) * 180) / Math.PI, 8, 60);
        cam.updateProjectionMatrix();
        break;
      }
      case 'onboard': {
        // Mounted high on the airframe, looking down and out past the +Y leg.
        const v = this.view;
        v.bodyToWorld([0.85, 0.42, 0.18], cam.position);
        const look = v.bodyToWorld([-1.2, 1.1, 0.25]);
        cam.up.copy(v.bodyToWorld([1, 0, 0]).sub(v.bodyToWorld([0, 0, 0])));
        cam.lookAt(look);
        cam.fov = 80;
        cam.updateProjectionMatrix();
        break;
      }
      case 'fixed': {
        const v = this.view;
        v.bodyToWorld(FIXED_MOUNT, cam.position);
        cam.up.copy(v.bodyToWorld([1, 0, 0]).sub(v.bodyToWorld([0, 0, 0])));
        cam.lookAt(v.bodyToWorld(FIXED_LOOK));
        cam.fov = 85;
        cam.updateProjectionMatrix();
        break;
      }
      case 'locked': {
        // Offset from the CG kept in body axes: re-place it after the vehicle
        // moved, let the mouse orbit/zoom, then read the offset back.
        const [ex, ey, ez] = this.bodyAxes();
        if (!this.locked) {
          const start = this.view.bodyToWorld(LOCKED_START).sub(focus);
          this.locked = [start.dot(ex), start.dot(ey), start.dot(ez)];
        } else {
          // The wheel handler dollies the camera right away, between frames;
          // carry that distance change into the stored offset.
          const now = cam.position.distanceTo(this.controls.target);
          if (Math.abs(now - this.lockedDist) > 1e-4) this.locked = this.locked.map((x) => (x * now) / this.lockedDist);
        }
        const [a, b, c] = this.locked;
        cam.position.copy(focus).addScaledVector(ex, a).addScaledVector(ey, b).addScaledVector(ez, c);
        cam.up.copy(ex);
        this.controls.target.copy(focus);
        this.controls.update();
        const off = cam.position.clone().sub(focus);
        this.locked = [off.dot(ex), off.dot(ey), off.dot(ez)];
        // Keep the camera above ground without changing the stored offset.
        if (cam.position.y < 0.3) {
          cam.position.y = 0.3;
          cam.lookAt(focus);
        }
        this.lockedDist = cam.position.distanceTo(focus);
        cam.fov = 60;
        cam.updateProjectionMatrix();
        break;
      }
      case 'overhead': {
        cam.position.set(focus.x, focus.y + this.overheadHeight, focus.z);
        cam.up.set(1, 0, 0); // north up the screen
        cam.lookAt(focus);
        cam.fov = 50;
        cam.updateProjectionMatrix();
        break;
      }
    }
    this.lastFocus.copy(focus);
  }

  /** Body axes (pad x up the vehicle, y, z) as world unit vectors. */
  bodyAxes() {
    const v = this.view;
    const o = v.bodyToWorld([0, 0, 0]);
    return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => v.bodyToWorld(e).sub(o).normalize());
  }

  zoomOverhead(delta) {
    this.overheadHeight = THREE.MathUtils.clamp(this.overheadHeight * (1 + delta), 6, 200);
  }
}
