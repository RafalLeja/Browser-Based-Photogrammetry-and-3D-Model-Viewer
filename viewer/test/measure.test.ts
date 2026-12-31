import assert from 'node:assert/strict';
import { test } from 'node:test';

import { angleAt, distance, formatAngle, formatLength, formatModelLength, heightAndRun, parseLength, scaleFromKnownLength } from '../src/measure.ts';

test('a known-size cube gives the correct distances (1 unit = 1 m)', () => {
  // Corners of a 0.25 m cube: edge, face diagonal and space diagonal.
  assert.equal(distance([0, 0, 0], [0.25, 0, 0]), 0.25);
  assert.ok(Math.abs(distance([0, 0, 0], [0.25, 0.25, 0]) - 0.25 * Math.SQRT2) < 1e-12);
  assert.ok(Math.abs(distance([0, 0, 0], [0.25, 0.25, 0.25]) - 0.25 * Math.sqrt(3)) < 1e-12);
  assert.equal(formatLength(distance([0, 0, 0], [0.25, 0, 0])), '25.0 cm');
});

test('lengths read in millimetres, centimetres or metres', () => {
  assert.equal(formatLength(0.0042), '4.2 mm');
  assert.equal(formatLength(0.296), '29.6 cm');
  assert.equal(formatLength(2.8571), '2.86 m');
  assert.equal(formatLength(0.296, true, 'm'), '0.296 m');
  assert.equal(formatLength(0.296, true, 'mm'), '296.0 mm');
  assert.equal(formatLength(0.5, false), '0.500 units');
  assert.equal(formatLength(1.1e-16, false), '0.00 units');
  assert.equal(formatLength(1234.4, false), '1234 units');
  assert.equal(formatLength(999.4, false), '999 units');
  assert.equal(formatLength(999.6, false), '1000 units');
  assert.equal(formatLength(Number.NaN), '–');
});

test('a scale turns model units into real units, and no scale keeps model units', () => {
  // A scan in arbitrary units where 1 unit is 25 cm.
  assert.equal(formatModelLength(2, 0.25), '50.0 cm');
  assert.equal(formatModelLength(2, 0.25, 'mm'), '500.0 mm');
  assert.equal(formatModelLength(2, null), '2.00 units');
});

test('typed lengths accept units, decimal commas and bare numbers', () => {
  assert.equal(parseLength('30 cm'), 0.3);
  assert.equal(parseLength('1,2 m'), 1.2);
  assert.equal(parseLength('450mm'), 0.45);
  assert.equal(parseLength('12'), 0.12); // centimetres by default
  assert.equal(parseLength('12', 'm'), 12);
  for (const [part, metres] of [['', 2], ['centi', 0.02], ['milli', 0.002]] as const) {
    for (const word of ['metre', 'metres', 'meter', 'meters']) assert.equal(parseLength(`2 ${part}${word}`), metres);
  }
  assert.equal(parseLength('0 cm'), null);
  assert.equal(parseLength('-3 cm'), null);
  assert.equal(parseLength('3 ft'), null);
  assert.equal(parseLength('abc'), null);
});

test('a known length calibrates the scale', () => {
  // The ruler read 0.8 units across a 20 cm tile: 1 unit is 25 cm.
  assert.equal(scaleFromKnownLength(0.8, 0.2), 0.25);
  assert.equal(scaleFromKnownLength(0, 0.2), null);
  assert.equal(scaleFromKnownLength(0.8, Number.NaN), null);
});

test('the angle at the corner between two arms', () => {
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
  near(angleAt([1, 0, 0], [0, 0, 0], [0, 1, 0]), 90); // A box corner.
  near(angleAt([1, 0, 0], [0, 0, 0], [1, 1, 0]), 45);
  near(angleAt([1, 0, 0], [0, 0, 0], [-2, 0, 0]), 180); // A straight line.
  near(angleAt([2, 0, 0], [0, 0, 0], [5, 0, 0]), 0);
  near(angleAt([0, 0, 1], [0, 0, 0], [1, 0, 1]), 45); // Any plane, not only the floor.
  // The corner of an equilateral triangle, tilted in space: 60°.
  near(angleAt([1, 0, 0], [0, 1, 0], [0, 0, 1]), 60);
  near(angleAt([4, -2, 5], [3, -1, 5], [3, -2, 6]), 60); // The same, away from the origin.
  // Exact near 0°, where acos of the dot product would lose the answer.
  near(angleAt([1, 0, 0], [0, 0, 0], [1, 1e-7, 0]), (1e-7 * 180) / Math.PI);
  assert.ok(Number.isNaN(angleAt([0, 0, 0], [0, 0, 0], [1, 0, 0]))); // An arm without length.
});

test('an angle does not change with the model scale, so it needs no calibration', () => {
  const a: [number, number, number] = [0.3, 0.1, -0.2];
  const b: [number, number, number] = [0, 0, 0];
  const c: [number, number, number] = [-0.1, 0.4, 0.25];
  const scaled = (p: [number, number, number]): [number, number, number] => [p[0] * 37, p[1] * 37, p[2] * 37];
  assert.ok(Math.abs(angleAt(a, b, c) - angleAt(scaled(a), b, scaled(c))) < 1e-9);
  assert.equal(formatAngle(47.25), '47.3°');
  assert.equal(formatAngle(Number.NaN), '–');
});

test('height is the length times the sine of the slope, the level run its cosine', () => {
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
  // A 2 m ramp rising at 30°: 1 m high, 1.73 m along the floor.
  const slope = (30 * Math.PI) / 180;
  const ramp = heightAndRun([0, 0, 0], [2 * Math.cos(slope), 2 * Math.sin(slope), 0], [0, 1, 0]);
  near(ramp.height, 2 * Math.sin(slope));
  near(ramp.run, 2 * Math.cos(slope));
  near(ramp.slope, 30);
  // Downhill reads the same height: how high, not which way.
  near(heightAndRun([3, 1, 2], [3, 0.25, 2], [0, 1, 0]).height, 0.75);
  // Straight up: all height, no run. Level: no height.
  const pole = heightAndRun([1, 0, 1], [1, 4, 1], [0, 1, 0]);
  near(pole.run, 0);
  near(pole.slope, 90);
  const level = heightAndRun([0, 2, 0], [3, 2, 4], [0, 1, 0]);
  assert.equal(level.height, 0);
  near(level.run, 5);
});

test('height follows the given up, of any length, and splits the length exactly', () => {
  const a: [number, number, number] = [0.2, -0.5, 0.1];
  const b: [number, number, number] = [0.6, -1.3, 0.4];
  const flipped = heightAndRun(a, b, [0, -2, 0]); // A scan whose up is -Y.
  assert.ok(Math.abs(flipped.height - 0.8) < 1e-9);
  assert.ok(Math.abs(flipped.height ** 2 + flipped.run ** 2 - distance(a, b) ** 2) < 1e-9);
});
