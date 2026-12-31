import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';
import { MeshBVH } from 'three-mesh-bvh';

import { crossesSurface } from '../src/collision.ts';
import { fillCut, firstVisible, sectionPlane } from '../src/section.ts';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Keeps x < 0 of a model around the origin. */
const LEFT_HALF = new THREE.Plane(v(-1, 0, 0), 0);

const box = (size: number) => new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial());

/** The meshes in a group like a loaded model, drawn from both sides as while they are cut. */
function model(...meshes: THREE.Object3D[]): THREE.Group {
  const root = new THREE.Group();
  root.add(...meshes);
  root.updateMatrixWorld(true);
  fillCut(root, true);
  return root;
}

/** A box with walls 0.2 thick around an empty space of 0.6. */
function hollowBox(): THREE.Group {
  const space = box(0.6);
  space.geometry.scale(-1, 1, 1); // Turns the faces round, so they look into the empty space.
  return model(box(1), space);
}

function look(root: THREE.Object3D, from: THREE.Vector3, direction: THREE.Vector3, cut: THREE.Plane | null) {
  const seen = firstVisible(new THREE.Raycaster(from, direction), [root], cut);
  return seen && { point: seen.point.toArray().map((value) => Math.round(value * 1e6) / 1e6 + 0), onCut: seen.hit === null };
}

test('a cross-section keeps the part up to its position, or the other one', () => {
  const bounds = new THREE.Box3(v(0, 10, -8), v(4, 12, -4));
  for (const axis of ['x', 'y', 'z'] as const) {
    const point = (share: number) => bounds.getCenter(v(0, 0, 0)).setComponent(
      { x: 0, y: 1, z: 2 }[axis],
      THREE.MathUtils.lerp(bounds.min[axis], bounds.max[axis], share),
    );
    const plane = sectionPlane(bounds, { axis, position: 0.25 });
    assert.ok(plane.distanceToPoint(point(0.24)) > 0, `${axis}: below stays`);
    assert.ok(plane.distanceToPoint(point(0.26)) < 0, `${axis}: above goes`);
    const other = sectionPlane(bounds, { axis, position: 0.25, flip: true });
    assert.ok(other.distanceToPoint(point(0.24)) < 0, `${axis} flipped: below goes`);
    assert.ok(other.distanceToPoint(point(0.26)) > 0, `${axis} flipped: above stays`);
  }
});

test('at its two ends a cross-section leaves all or nothing, the outermost faces included', () => {
  const bounds = new THREE.Box3(v(-1, 0, 5), v(1, 3, 6));
  for (const axis of ['x', 'y', 'z'] as const) {
    for (const [position, flip, stays] of [[1, false, true], [0, false, false], [0, true, true], [1, true, false]] as const) {
      const plane = sectionPlane(bounds, { axis, position, flip });
      for (const corner of [bounds.min, bounds.max]) {
        // Clearly on one side: a face exactly in the plane would flicker.
        const distance = plane.distanceToPoint(corner);
        assert.ok(stays ? distance > 1e-4 : distance < -1e-4, `${axis} at ${position}, flip ${flip}: ${distance}`);
      }
    }
  }
});

test('a ray through the cut-away part ends on the cut face of a solid', () => {
  assert.deepEqual(look(model(box(1)), v(3, 0.1, 0.2), v(-1, 0, 0), LEFT_HALF), { point: [0, 0.1, 0.2], onCut: true });
  // Without a cut it is the outside.
  assert.deepEqual(look(model(box(1)), v(3, 0.1, 0.2), v(-1, 0, 0), null), { point: [0.5, 0.1, 0.2], onCut: false });
});

test('a ray into a cut hollow goes past the wall to the surface inside', () => {
  const pot = hollowBox();
  assert.deepEqual(look(pot, v(3, 0.4, 0), v(-1, 0, 0), LEFT_HALF), { point: [0, 0.4, 0], onCut: true }, 'the wall is cut');
  assert.deepEqual(look(pot, v(3, 0, 0), v(-1, 0, 0), LEFT_HALF), { point: [-0.3, 0, 0], onCut: false }, 'the space is open');
});

test('a ray meets only what the cut has left', () => {
  const root = model(box(1));
  const down = v(0, -1, 0);
  assert.deepEqual(look(root, v(-0.25, 3, 0), down, LEFT_HALF), { point: [-0.25, 0.5, 0], onCut: false }, 'the half that stays');
  assert.equal(look(root, v(0.25, 3, 0), down, LEFT_HALF), null, 'the half that is gone');
  assert.equal(look(root, v(3, 0, 0), v(1, 0, 0), LEFT_HALF), null, 'away from the model');
  const slope = v(1, -1, 0).normalize();
  assert.deepEqual(look(root, v(-0.1, 0.8, 0), slope, null), { point: [0.2, 0.5, 0], onCut: false });
  assert.equal(look(root, v(-0.1, 0.8, 0), slope, LEFT_HALF), null, 'from the side that stays to the half that is gone');
});

test('a mirrored part of a model has a cut face too', () => {
  const mirrored = box(1);
  mirrored.scale.x = -1;
  assert.deepEqual(look(model(mirrored), v(3, 0, 0), v(-1, 0, 0), LEFT_HALF), { point: [0, 0, 0], onCut: true });
});

test('a turned copy has a cut face too', () => {
  const copies = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
  copies.setMatrixAt(0, new THREE.Matrix4().makeRotationY(Math.PI));
  assert.deepEqual(look(model(copies), v(3, 0, 0), v(-1, 0, 0), LEFT_HALF), { point: [0, 0, 0], onCut: true });
});

test('a turned part in a stretched one is met where it is, also with its search tree', () => {
  const turned = box(1);
  turned.rotation.y = Math.PI / 4;
  const stretched = new THREE.Group().add(turned);
  stretched.scale.set(1, 1, 0.4);
  const root = model(stretched);
  const tree = new MeshBVH(turned.geometry);
  turned.raycast = (raycaster, hits) => void tree.raycastObject3D(turned, raycaster, hits);
  // The front edges run from x = 0, z = 0.28 to x = 0.71, z = 0. Along the ray, x and z change alike.
  const slope = v(-1, 0, -0.2).normalize();
  assert.deepEqual(look(root, v(3, 0, 0.6), slope, LEFT_HALF), { point: [0, 0, 0], onCut: true });
  // Just before the surface, just behind it, and far behind it.
  const [from, at] = [v(0.3, 0, 3), 0.4 * (Math.SQRT1_2 - 0.3)];
  const crosses = (z: number) => crossesSurface(root, from, v(0.3, 0, z), 0, new THREE.Raycaster());
  assert.deepEqual([crosses(at + 0.01), crosses(at - 0.01), crosses(-3)], [false, true, true]);
});

test('the cut-away points of a point cloud are not in the way', () => {
  const geometry = new THREE.BufferGeometry().setFromPoints([v(1, 0, 0), v(-1, 0, 0), v(-2, 0, 0)]);
  const cloud = model(new THREE.Points(geometry, new THREE.PointsMaterial()));
  assert.deepEqual(look(cloud, v(3, 0, 0), v(-1, 0, 0), null), { point: [1, 0, 0], onCut: false });
  assert.deepEqual(look(cloud, v(3, 0, 0), v(-1, 0, 0), LEFT_HALF), { point: [-1, 0, 0], onCut: false });
});

test('looking along a cut leaves the range of the raycaster as it was', () => {
  const raycaster = new THREE.Raycaster(v(3, 0, 0), v(-1, 0, 0), 0.5, 42);
  firstVisible(raycaster, [model(box(1))], LEFT_HALF);
  assert.deepEqual([raycaster.near, raycaster.far, raycaster.ray.origin], [0.5, 42, v(3, 0, 0)]);
});

test('the camera may go where the model is cut away, but not through the cut face', () => {
  const root = model(box(1));
  const crosses = (from: THREE.Vector3, to: THREE.Vector3, margin = 0) =>
    crossesSurface(root, from, to, margin, new THREE.Raycaster(), LEFT_HALF);
  assert.equal(crosses(v(3, 0, 0), v(0.2, 0, 0)), false, 'into the cut-away half');
  assert.equal(crosses(v(3, 0, 0), v(0.05, 0, 0), 0.1), true, 'closer to the cut face than the margin');
  assert.equal(crosses(v(3, 0, 0), v(-0.2, 0, 0)), true, 'through the cut face');
  assert.equal(crosses(v(0.2, 3, 0), v(0.2, -3, 0)), false, 'along the cut face');
  assert.equal(crosses(v(-3, 0, 0), v(-0.4, 0, 0)), true, 'into the half that stays');
  assert.equal(crosses(v(3, 0.8, 0), v(-3, 0.8, 0)), false, 'over the model');

  const pot = hollowBox();
  const intoPot = (x: number) => crossesSurface(pot, v(3, 0, 0), v(x, 0, 0), 0.1, new THREE.Raycaster(), LEFT_HALF);
  assert.equal(intoPot(-0.15), false, 'through the cut into the empty space');
  assert.equal(intoPot(-0.25), true, 'as far as its wall');
});

test('filling the cut shows both sides, and gives every material its own side back', () => {
  const glass = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const stone = new THREE.MeshStandardMaterial();
  const root = new THREE.Group();
  // The stone is shared by two meshes, one of which has two materials.
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), stone), new THREE.Mesh(new THREE.BoxGeometry(), [stone, glass]));
  fillCut(root, true);
  fillCut(root, true); // Again for every move of the cut: what it finds then is not the material's own side.
  assert.deepEqual([stone.side, glass.side], [THREE.DoubleSide, THREE.DoubleSide]);
  fillCut(root, false);
  assert.deepEqual([stone.side, glass.side], [THREE.FrontSide, THREE.DoubleSide]);
});
