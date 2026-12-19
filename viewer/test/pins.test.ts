import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flightPoint, pinViewpoint } from '../src/pins.ts';

const close = (actual: number[], expected: number[]) =>
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual} vs ${expected}`));

test('the camera flies in front of the pin, keeping a quarter of the current direction', () => {
  // Normal +Z, camera now along +X: the blend (0.25, 0, 0.75) normalised, 2 units from the pin.
  const length = Math.hypot(0.25, 0.75);
  close(pinViewpoint([1, 1, 1], [0, 0, 1], [5, 0, 0], 2), [1 + (2 * 0.25) / length, 1, 1 + (2 * 0.75) / length]);
});

test('a pin without a normal keeps the current direction', () => {
  close(pinViewpoint([0, 0, 0], [0, 0, 0], [0, 3, 0], 2), [0, 2, 0]);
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
