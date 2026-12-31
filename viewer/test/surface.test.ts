import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';

import { distance, pathLength } from '../src/measure.ts';
import { surfacePath } from '../src/surface.ts';

const R = 0.1; // A 10 cm cylinder radius, so lengths are easy to check by hand.

const FRONT = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

function cylinder(): THREE.Group {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.4, 512), new THREE.MeshBasicMaterial()));
  return root;
}

/** A point on the cylinder's side at `degrees` from the side facing +Z. */
function onSide(degrees: number): THREE.Vector3 {
  const a = THREE.MathUtils.degToRad(degrees);
  return new THREE.Vector3(R * Math.sin(a), 0, R * Math.cos(a));
}

const toVec3 = (v: THREE.Vector3): [number, number, number] => [v.x, v.y, v.z];

test('around a cylinder the surface path is the arc, and the straight line the chord', () => {
  const start = onSide(-60);
  const end = onSide(60);
  const path = surfacePath(cylinder(), start, end, FRONT, 64);
  assert.ok(path);
  const surface = pathLength(path.map(toVec3));
  const arc = R * THREE.MathUtils.degToRad(120); // 20.94 cm
  const chord = 2 * R * Math.sin(THREE.MathUtils.degToRad(60)); // 17.32 cm
  assert.ok(Math.abs(distance(toVec3(start), toVec3(end)) - chord) < 1e-12);
  // The stiff-tape smoothing cuts a curve by a hair: a little short, never long.
  assert.ok(surface <= arc && surface > arc * 0.998, `surface ${surface} vs arc ${arc}`);
  // Every point lies on the surface (within 0.5 mm), none in the air.
  for (const p of path) assert.ok(Math.abs(Math.hypot(p.x, p.z) - R) < 5e-4, `off the surface: ${p.toArray()}`);
});

test('half way round, between the two sides, the surface path is half the circumference', () => {
  const path = surfacePath(cylinder(), onSide(-90), onSide(90), FRONT, 64);
  assert.ok(path);
  const half = Math.PI * R;
  const surface = pathLength(path.map(toVec3));
  // Rays graze the sides here, so the smoothing cuts the most: 0.4% short.
  assert.ok(surface <= half && surface > half * 0.995, `surface ${surface} vs ${half}`);
});

test('a morph part without positions, as in a broken file, does not stop the ruler', () => {
  const root = cylinder();
  const empty = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  empty.morphTargetInfluences = [0];
  root.add(empty);
  assert.ok(surfacePath(root, onSide(-60), onSide(60), FRONT, 64));
});

test('on a flat face the surface path adds nothing to the straight line', () => {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5, 7, 7, 7), new THREE.MeshBasicMaterial()));
  const start = new THREE.Vector3(-0.2, -0.1, 0.25);
  const end = new THREE.Vector3(0.15, 0.2, 0.25);
  const path = surfacePath(root, start, end, FRONT, 64);
  assert.ok(path);
  const straight = distance(toVec3(start), toVec3(end));
  assert.ok(Math.abs(pathLength(path.map(toVec3)) - straight) < 1e-9);
});

test('a scaled model is followed in world space', () => {
  const root = cylinder();
  root.scale.setScalar(2); // Radius 20 cm in the world.
  const start = onSide(-45).multiplyScalar(2);
  const end = onSide(45).multiplyScalar(2);
  const path = surfacePath(root, start, end, FRONT, 64);
  assert.ok(path);
  const arc = 2 * R * THREE.MathUtils.degToRad(90);
  assert.ok(Math.abs(pathLength(path.map(toVec3)) - arc) / arc < 0.003);
});

test('a morph is followed where it is drawn', () => {
  const root = cylinder();
  const { geometry } = root.children[0] as THREE.Mesh;
  geometry.morphAttributes.position = [geometry.attributes.position.clone()]; // Added once: twice as large.
  geometry.morphTargetsRelative = true;
  const mesh = root.children[0] as THREE.Mesh;
  mesh.updateMorphTargets();
  mesh.morphTargetInfluences![0] = 1;
  const path = surfacePath(root, onSide(-45).multiplyScalar(2), onSide(45).multiplyScalar(2), FRONT, 64);
  assert.ok(path);
  const arc = 2 * R * THREE.MathUtils.degToRad(90);
  assert.ok(Math.abs(pathLength(path.map(toVec3)) - arc) / arc < 0.003);
});

/** A 1 m floor at height 0, facing up. */
function floor(): THREE.Mesh {
  return new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 8, 8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
}

test('a surface above the line that is not part of it is not counted', () => {
  // A shelf floats 5 cm over the middle of the floor line: a tape on the floor runs under it.
  const root = new THREE.Group().add(floor());
  const shelf = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
  shelf.position.y = 0.05;
  root.add(shelf);
  const path = surfacePath(root, new THREE.Vector3(-0.4, 0, 0), new THREE.Vector3(0.4, 0, 0), UP, 64);
  assert.ok(path);
  assert.ok(Math.abs(pathLength(path.map(toVec3)) - 0.8) < 1e-9);
});

test('from a side that leans inwards the path leads over the top, not down and round the back', () => {
  // A pot, narrower at the bottom. The first point is on its side just below the edge, the other one on its top.
  const pot = new THREE.Group().add(new THREE.Mesh(new THREE.CylinderGeometry(1, 0.4, 2, 512), new THREE.MeshBasicMaterial()));
  const side = new THREE.Vector3(0.94, 0.8, 0);
  const top = new THREE.Vector3(-0.9, 1, 0);
  const up = new THREE.Vector3(1, -0.3, 0).normalize().add(UP); // The two normals together.
  const taped = Math.hypot(0.06, 0.2) + 1.9; // Up to the edge, then over the top.
  for (const [start, end] of [[side, top], [top, side]]) {
    const path = surfacePath(pot, start, end, up, 64);
    assert.ok(path);
    assert.deepEqual([path[0], path.at(-1)], [start, end]);
    const surface = pathLength(path.map(toVec3));
    // The edge stands out beyond the first point, where no ray runs: the path cuts that corner.
    assert.ok(surface <= taped && surface > taped * 0.94, `surface ${surface} vs ${taped}`);
  }
});

test('a hole is spanned straight, never longer', () => {
  // A 20 cm gap between two floor pieces, with a pit floor 30 cm below it.
  const left = floor().translateX(-0.6);
  const right = floor().translateX(0.6);
  const pit = floor().translateY(-0.3);
  const root = new THREE.Group().add(left, right, pit);
  const path = surfacePath(root, new THREE.Vector3(-0.4, 0, 0), new THREE.Vector3(0.4, 0, 0), UP, 64);
  assert.ok(path);
  assert.ok(Math.abs(pathLength(path.map(toVec3)) - 0.8) < 1e-9);
});

test('on a cut model the path runs over the cut face, not over the part that is gone', () => {
  const cut = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.8 * R); // The front beyond 0.8 R is gone.
  const path = surfacePath(cylinder(), onSide(-60), onSide(60), FRONT, 64, cut);
  assert.ok(path);
  for (const p of path) assert.ok(cut.distanceToPoint(p) > -1e-9, `in the part that is gone: ${p.toArray()}`);
  // An arc from 60 degrees down to acos(0.8) on each side, and the flat face between them.
  const taped = 2 * R * (THREE.MathUtils.degToRad(60) - Math.acos(0.8)) + 1.2 * R;
  const surface = pathLength(path.map(toVec3));
  // The stiff tape rounds the two edges of the cut: a little short, never long.
  assert.ok(surface <= taped && surface > taped * 0.99, `surface ${surface} vs ${taped}`);
});

test('a cut elsewhere on the model changes nothing', () => {
  const away = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.1); // Below the line, the bottom is gone.
  const path = surfacePath(cylinder(), onSide(-60), onSide(60), FRONT, 64, away);
  assert.deepEqual(path, surfacePath(cylinder(), onSide(-60), onSide(60), FRONT, 64));
});

test('an up direction along the line gives no surface path', () => {
  assert.equal(surfacePath(cylinder(), onSide(0), onSide(0).add(FRONT), FRONT, 64), null);
});

test('a point cloud gives no surface path', () => {
  const geometry = new THREE.BufferGeometry().setFromPoints([onSide(-30), onSide(30)]);
  const root = new THREE.Group().add(new THREE.Points(geometry));
  assert.equal(surfacePath(root, onSide(-30), onSide(30), FRONT, 64), null);
});

test('scan noise does not lengthen the surface path', () => {
  // A floor with 2 mm of random roughness every 5 mm: a tape over 80 cm reads about 80 cm.
  const geometry = new THREE.PlaneGeometry(1, 1, 200, 200).rotateX(-Math.PI / 2);
  const position = geometry.getAttribute('position');
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let i = 0; i < position.count; i += 1) position.setY(i, random() * 0.004);
  const root = new THREE.Group().add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()));
  const path = surfacePath(root, new THREE.Vector3(-0.4, 0, 0), new THREE.Vector3(0.4, 0, 0), UP, 64);
  assert.ok(path);
  const surface = pathLength(path.map(toVec3));
  assert.ok(surface < 0.8 * 1.005, `noise added ${((surface / 0.8 - 1) * 100).toFixed(2)}%`);
});

test('a path is the sum of its pieces', () => {
  assert.equal(pathLength([[0, 0, 0], [3, 0, 0], [3, 4, 0]]), 7);
  assert.equal(pathLength([[1, 2, 3]]), 0);
});
