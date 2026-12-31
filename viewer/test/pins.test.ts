import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Vec3 } from '../src/types.ts';
import { flightPoint, viewDirections } from '../src/pins.ts';

const close = (actual: number[], expected: number[]) =>
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual} vs ${expected}`));

test('the camera looks at a pin from the front, keeping a quarter of the current direction', () => {
  // Normal +Z, camera now along +X: the blend (0.25, 0, 0.75) normalised.
  const length = Math.hypot(0.25, 0.75);
  close(viewDirections([0, 0, 1], [5, 0, 0])[0], [0.25 / length, 0, 0.75 / length]);
});

test('a pin without a normal keeps the current direction', () => {
  close(viewDirections([0, 0, 0], [0, 3, 0])[0], [0, 1, 0]);
});

test('a flight starts and ends at the given camera positions', () => {
  close(flightPoint([0, 0, -2], [1, 0.5, 1.5], [0, 0, 0], 0), [0, 0, -2]);
  close(flightPoint([0, 0, -2], [1, 0.5, 1.5], [0, 0, 0], 1), [1, 0.5, 1.5]);
});

test('a flight turns around the centre while its distance changes evenly', () => {
  // A quarter turn from +X to +Z, 2 units out to 1: halfway is 45° round and 1.5 out.
  const half = 1.5 * Math.SQRT1_2;
  close(flightPoint([2, 0, 0], [0, 0, 1], [0, 0, 0], 0.5), [half, 0, half]);
});

test('a flight to the opposite side goes round the model at its height, never through it', () => {
  for (let t = 0; t <= 1; t += 0.05) {
    const p = flightPoint([0, 0, -2], [0, 0, 1.5], [0, 0, 0], t);
    assert.ok(Math.hypot(p[0], p[1], p[2]) >= 1.5 - 1e-9, `t=${t}: ${p} passes inside`);
    assert.ok(Math.abs(p[1]) < 1e-9, `t=${t}: ${p} leaves the level`);
  }
});

test('a flight between nearly opposite sides keeps between the heights of its ends', () => {
  // The shortest way from a little below the centre to the far side is straight under the model.
  const from: Vec3 = [0, -0.3, 2];
  const to: Vec3 = [0.1, 0.2, -2];
  for (let t = 0; t <= 1; t += 0.05) {
    const [, y] = flightPoint(from, to, [0, 0, 0], t);
    assert.ok(y >= -0.3 - 1e-9 && y <= 0.2 + 1e-9, `t=${t}: height ${y}`);
  }
});

test('a flight turns the short way round, also past the back', () => {
  // From 170 degrees to 190 degrees round the up axis: 20 degrees, not 340.
  const at = (degrees: number): Vec3 => [Math.sin((degrees * Math.PI) / 180), 0, Math.cos((degrees * Math.PI) / 180)];
  close(flightPoint(at(170), at(190), [0, 0, 0], 0.5), at(180));
  close(flightPoint(at(190), at(170), [0, 0, 0], 0.5), at(180));
});

test('a raised flight swings out in the middle and keeps its ends', () => {
  const from: Vec3 = [0, 0, -1];
  const to: Vec3 = [0, 0, 1];
  close(flightPoint(from, to, [0, 0, 0], 0, 0.5), from);
  close(flightPoint(from, to, [0, 0, 0], 1, 0.5), to);
  const middle = flightPoint(from, to, [0, 0, 0], 0.5, 0.5);
  assert.ok(Math.abs(Math.hypot(...middle) - 1.5) < 1e-9, `${middle} is not 0.5 further out`);
  // Further out than a level flight all the way, so what a level flight touches is left behind.
  for (let t = 0.05; t < 1; t += 0.05) {
    assert.ok(Math.hypot(...flightPoint(from, to, [0, 0, 0], t, 0.5)) > 1, `t=${t}`);
  }
});

test('the other directions to look at a pin from are in front of the surface, nearest first', () => {
  const normal: Vec3 = [0, 0, 1];
  const [best, ...others] = viewDirections(normal, [0, 0, 1]);
  const along = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(others.length > 20, `only ${others.length} directions`);
  others.forEach((direction, i) => {
    assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-9, `${direction} is not a unit vector`);
    assert.ok(along(direction, normal) > 0.1, `${direction} looks along or behind the surface`);
    if (i > 0) assert.ok(along(direction, best) <= along(others[i - 1], best) + 1e-12, 'the nearest come first');
  });
  // Wide enough to look out of a gap: from high above, from low down and from both sides.
  for (const side of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]] as Vec3[]) {
    assert.ok(others.some((direction) => along(direction, side) > 0.8), `none from ${side}`);
  }
});

test('without a normal every side counts as the front', () => {
  assert.ok(viewDirections([0, 0, 0], [0, 1, 0]).some((direction) => direction[1] < -0.9));
});
