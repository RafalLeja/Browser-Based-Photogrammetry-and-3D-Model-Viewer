import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';

import { crossesSurface } from '../src/collision.ts';

/** A 1 × 1 × 1 box around the origin, inside a group like a loaded model. */
function boxModel(): THREE.Group {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  root.updateMatrixWorld(true);
  return root;
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

test('a camera move through the box crosses its surface', () => {
  assert.equal(crossesSurface(boxModel(), v(0, 0, 3), v(0, 0, 0), 0, new THREE.Raycaster()), true);
});

test('a camera move that stops short of the surface does not', () => {
  // Ends at z = 1; the face is at z = 0.5, farther than the 0.1 margin.
  assert.equal(crossesSurface(boxModel(), v(0, 0, 3), v(0, 0, 1), 0.1, new THREE.Raycaster()), false);
});

test('the margin counts past the end of the move', () => {
  // Ends 0.05 in front of the face at z = 0.5, closer than the 0.1 margin.
  assert.equal(crossesSurface(boxModel(), v(0, 0, 3), v(0, 0, 0.55), 0.1, new THREE.Raycaster()), true);
});

test('a point cloud is not solid', () => {
  const root = new THREE.Group();
  root.add(new THREE.Points(new THREE.BoxGeometry(1, 1, 1), new THREE.PointsMaterial()));
  root.updateMatrixWorld(true);
  assert.equal(crossesSurface(root, v(0, 0, 3), v(0, 0, 0), 0, new THREE.Raycaster()), false);
});

test('the raycaster keeps its own range', () => {
  const raycaster = new THREE.Raycaster();
  raycaster.far = 42;
  crossesSurface(boxModel(), v(0, 0, 3), v(0, 0, 0), 0, raycaster);
  assert.equal(raycaster.far, 42);
});
