import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';
import { MeshBVH } from 'three-mesh-bvh';

import { crossesSurface, distanceToSurface } from '../src/collision.ts';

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

/** The search tree of the model's only mesh. */
function treesOf(root: THREE.Group) {
  const mesh = root.children[0] as THREE.Mesh;
  return new Map([[mesh, new MeshBVH(mesh.geometry)]]);
}

test('the nearest surface counts in every direction, in world units', () => {
  const root = boxModel();
  root.scale.setScalar(2); // The faces are 1 from the middle now.
  root.updateMatrixWorld(true);
  const trees = treesOf(root);
  assert.ok(Math.abs(distanceToSurface(trees, v(0, 0, 1.25)) - 0.25) < 1e-6);
  assert.ok(Math.abs(distanceToSurface(trees, v(0.3, 1.1, -0.4)) - 0.1) < 1e-6);
  assert.ok(Math.abs(distanceToSurface(trees, v(4, 5, 0)) - 5) < 1e-6); // An edge: 3 across, 4 up.
  assert.ok(Math.abs(distanceToSurface(trees, v(4, 5, 0), 5.1) - 5) < 1e-6);
  assert.equal(distanceToSurface(trees, v(4, 5, 0), 4.9), 4.9); // Nothing is that near.
  assert.equal(distanceToSurface(new Map(), v(4, 5, 0)), Infinity); // A point cloud has no meshes.
});

test('a part that is scaled to nothing has no surface', () => {
  const root = boxModel();
  root.scale.setScalar(0);
  root.updateMatrixWorld(true);
  assert.equal(distanceToSurface(treesOf(root), v(0, 0, 1), 5), 5);
});

test('on a part that is stretched one way the nearest surface never seems further than it is', () => {
  // The box stands on an edge and is pressed flat: a rhombus from x = -0.71 to 0.71 and y = -0.14 to 0.14.
  const root = boxModel();
  (root.children[0] as THREE.Mesh).geometry.rotateZ(Math.PI / 4);
  root.scale.set(1, 0.2, 1);
  root.updateMatrixWorld(true);
  const near = distanceToSurface(treesOf(root), v(0.5, 0.3, 0));
  const right = (0.5 * Math.SQRT2 + 1.5 * Math.SQRT2 - 1) / Math.sqrt(52); // To the line x / 0.71 + y / 0.14 = 1.
  assert.ok(near <= right && near > right / 2, `${near} against ${right}`);

  // The same where the part itself is turned and stretched: 0.3 above a plate that is 0.2 thick.
  const plate = boxModel();
  plate.scale.set(1, 0.2, 1);
  plate.rotation.z = Math.PI / 4;
  plate.updateMatrixWorld(true);
  const above = distanceToSurface(treesOf(plate), v(0, 0.4, 0).applyEuler(plate.rotation));
  assert.ok(Math.abs(above - 0.3) < 1e-6, `${above} above the plate`);
});
