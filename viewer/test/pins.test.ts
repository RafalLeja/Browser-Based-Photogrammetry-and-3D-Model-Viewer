import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pinViewpoint } from '../src/pins.ts';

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
