import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boxPlanes, cameraPathView, clipBoxBounds, deadZone, distance, easeInOutCubic, isViewState, keptByBox, lerpVec3, photoFov, sectionPlane } from '../src/measure.ts';
import type { ViewState } from '../src/types.ts';
import { formatLength } from '../src/units.ts';

test('a known-size cube gives the correct distances (1 unit = 1 m)', () => {
  // Corners of a 0.25 m cube: edge, face diagonal and space diagonal.
  assert.equal(distance([0, 0, 0], [0.25, 0, 0]), 0.25);
  assert.ok(Math.abs(distance([0, 0, 0], [0.25, 0.25, 0]) - 0.25 * Math.SQRT2) < 1e-12);
  assert.ok(Math.abs(distance([0, 0, 0], [0.25, 0.25, 0.25]) - 0.25 * Math.sqrt(3)) < 1e-12);
  assert.equal(formatLength(distance([0, 0, 0], [0.25, 0, 0])), '25.0 cm');
});

test('formatLength picks millimetres, centimetres or metres', () => {
  assert.equal(formatLength(0.0042), '4.2 mm');
  assert.equal(formatLength(0.125), '12.5 cm');
  assert.equal(formatLength(1.5), '1.50 m');
  assert.equal(formatLength(0.5, false), '0.500 units');
  assert.equal(formatLength(Number.NaN), '–');
});

test('easeInOutCubic starts and ends still and is symmetric', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(1), 1);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(-1), 0);
  assert.equal(easeInOutCubic(2), 1);
  assert.ok(Math.abs(easeInOutCubic(0.25) + easeInOutCubic(0.75) - 1) < 1e-12);
});

test('lerpVec3 blends component-wise', () => {
  assert.deepEqual(lerpVec3([0, 0, 0], [2, 4, -6], 0.5), [1, 2, -3]);
});

test('isViewState accepts only finite, distinct camera and target points', () => {
  assert.equal(isViewState({ position: [1, 2, 3], target: [0, 0, 0] }), true);
  assert.equal(isViewState({ position: [1, 2, 3], target: [1, 2, 3] }), false);
  assert.equal(isViewState({ position: [1, 2], target: [0, 0, 0] }), false);
  assert.equal(isViewState({ position: [1, 2, Number.POSITIVE_INFINITY], target: [0, 0, 0] }), false);
  assert.equal(isViewState({ position: ['1', 2, 3], target: [0, 0, 0] }), false);
  assert.equal(isViewState(null), false);
});

test('sectionPlane keeps the low side by default and the high side when flipped', () => {
  const keep = (plane: { normal: number[]; constant: number }, p: number[]) =>
    plane.normal[0] * p[0] + plane.normal[1] * p[1] + plane.normal[2] * p[2] + plane.constant >= 0;
  const plane = sectionPlane([0, 0, 0], [2, 4, 2], 'y', 0.25, false); // cut at y = 1
  assert.equal(keep(plane, [0, 0.5, 0]), true);
  assert.equal(keep(plane, [0, 1.5, 0]), false);
  const flipped = sectionPlane([0, 0, 0], [2, 4, 2], 'y', 0.25, true);
  assert.equal(keep(flipped, [0, 0.5, 0]), false);
  assert.equal(keep(flipped, [0, 1.5, 0]), true);
  const x = sectionPlane([-1, 0, 0], [1, 1, 1], 'x', 2, false); // position clamps to 1 -> x = 1
  assert.equal(keep(x, [0.99, 0, 0]), true);
});

test('a clip box keeps its inside, or cuts it away, on the right side of each plane', () => {
  // The middle half of a 4 × 2 × 2 model on x, all of y, from the back to the middle on z (to before from).
  const { min, max } = clipBoxBounds([-2, 0, -1], [2, 2, 1], [0.25, 0, 0.5], [0.75, 1, 0]);
  assert.deepEqual(min, [-1, 0, -1]);
  assert.deepEqual(max, [1, 2, 0]);
  const keeps = (planes: { normal: [number, number, number]; constant: number }[], p: [number, number, number]) =>
    planes.map((pl) => pl.normal[0] * p[0] + pl.normal[1] * p[1] + pl.normal[2] * p[2] + pl.constant >= 0);
  // Inside: a point in the box is kept by all six planes, one outside fails at least one.
  assert.ok(keeps(boxPlanes(min, max, 'inside'), [0, 1, -0.5]).every(Boolean));
  assert.ok(!keeps(boxPlanes(min, max, 'inside'), [1.5, 1, -0.5]).every(Boolean));
  // Outside (clipIntersection): a point is cut only when all six planes cut it, so only inside the box.
  assert.ok(keeps(boxPlanes(min, max, 'outside'), [0, 1, -0.5]).every((kept) => !kept));
  assert.ok(keeps(boxPlanes(min, max, 'outside'), [1.5, 1, -0.5]).some(Boolean));
  assert.equal(keptByBox([0, 1, -0.5], min, max, 'inside'), true);
  assert.equal(keptByBox([0, 1, -0.5], min, max, 'outside'), false);
  assert.equal(keptByBox([0, 1, 0.5], min, max, 'outside'), true);
});

test('a game controller stick rests at zero and reaches one at full tilt', () => {
  assert.equal(deadZone(0.1), 0);
  assert.equal(deadZone(-0.14), 0);
  assert.equal(deadZone(1), 1);
  assert.equal(deadZone(-1), -1);
  assert.ok(Math.abs(deadZone(0.575) - 0.5) < 1e-12);
  assert.equal(deadZone(1.2), 1); // some controllers overshoot
});

test('a camera path passes through every keyframe and runs smoothly between them', () => {
  const view = (x: number, y = 1): ViewState => ({ position: [x, y, 5], target: [x, 0, 0] });
  const path = [view(0), view(2), view(4, 3), view(6)];
  assert.deepEqual(cameraPathView(path, 0), path[0]);
  assert.deepEqual(cameraPathView(path, 1), path[3]);
  // Three legs: each keyframe at a third of the way.
  const close = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));
  close(cameraPathView(path, 1 / 3).position, path[1].position);
  close(cameraPathView(path, 2 / 3).position, path[2].position);
  // Between keyframes the camera is between them, without jumps.
  const mid = cameraPathView(path, 0.5).position;
  assert.ok(mid[0] > 2 && mid[0] < 4);
  assert.deepEqual(cameraPathView([view(1)], 0.7), view(1));
  assert.deepEqual(cameraPathView(path, -1), path[0]);
  assert.deepEqual(cameraPathView(path, 2), path[3]);
});

test('a photo is shown whole: a wider view keeps its height, a narrower one its width', () => {
  assert.equal(photoFov(50, 1.5, 2), 50);
  const half = Math.tan((photoFov(50, 1.5, 1) * Math.PI) / 360);
  assert.ok(Math.abs(half - Math.tan((25 * Math.PI) / 180) * 1.5) < 1e-12);
});
