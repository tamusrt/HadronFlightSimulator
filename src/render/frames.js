// Pad frame (X up, Y north, Z west) <-> three.js world (Y up).
// Same mapping as the Hadron visualizer: (X, Y, Z) -> (Y, X, -Z), so world
// +x is north, +y is up and +z is east.  It is a proper rotation (180 deg
// about (1,1,0)), so quaternion vector parts map the same way.
import * as THREE from 'three';

export const PAD_TO_WORLD = new THREE.Quaternion(Math.SQRT1_2, Math.SQRT1_2, 0, 0);

export const padToWorld = (p, out = new THREE.Vector3()) => out.set(p[1], p[0], -p[2]);
export const worldToPad = (v) => [v.y, v.x, -v.z];

/** Body->pad quaternion [w, x, y, z] -> three.js quaternion in pad coordinates. */
export const padQuat = (q, out = new THREE.Quaternion()) => out.set(q[1], q[2], q[3], q[0]);
