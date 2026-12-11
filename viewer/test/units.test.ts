import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatArea, formatLength, formatQuantity, formatVolume, parseLength, scaleFromKnownLength } from '../src/units.ts';

test('lengths, areas and volumes read in metres, centimetres or millimetres', () => {
  assert.equal(formatLength(2.8571), '2.86 m');
  assert.equal(formatLength(0.296), '29.6 cm');
  assert.equal(formatLength(0.296, true, 'm'), '0.296 m');
  assert.equal(formatLength(0.296, true, 'mm'), '296.0 mm');
  assert.equal(formatArea(7.9), '7.90 m²');
  assert.equal(formatArea(0.0125), '125.0 cm²');
  assert.equal(formatArea(0.0125, true, 'm'), '0.01 m²');
  assert.equal(formatVolume(0.000512), '512.0 cm³');
  assert.equal(formatVolume(2.5), '2.500 m³');
  assert.equal(formatArea(3, false), '3.00 units²');
});

test('a scale turns model units into real units, and no scale keeps model units', () => {
  // A scan in arbitrary units where 1 unit is 25 cm.
  assert.equal(formatQuantity(2, 'length', { scale: 0.25, unit: 'auto' }), '50.0 cm');
  assert.equal(formatQuantity(4, 'area', { scale: 0.25, unit: 'auto' }), '2500.0 cm²');
  assert.equal(formatQuantity(8, 'volume', { scale: 0.25, unit: 'auto' }), '0.125 m³');
  assert.equal(formatQuantity(90, 'angle', { scale: 0.25, unit: 'auto' }), '90.0°');
  assert.equal(formatQuantity(2, 'length', { scale: null, unit: 'auto' }), '2.00 units');
});

test('typed lengths accept units, decimal commas and bare numbers', () => {
  assert.equal(parseLength('30 cm'), 0.3);
  assert.equal(parseLength('1,2 m'), 1.2);
  assert.equal(parseLength('450mm'), 0.45);
  assert.equal(parseLength('12'), 0.12); // centimetres by default
  assert.equal(parseLength('12', 'm'), 12);
  assert.equal(parseLength('2 metres'), 2);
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
