import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countText, hintFor, resultText, scaleText, shortcutFor, sizeText } from '../src/pages/viewer-text.ts';

const METRES = { scale: 1, unit: 'auto' } as const;

test('the hint says what to click next, and nothing for Move', () => {
  assert.equal(hintFor('move', 0), '');
  assert.equal(hintFor('distance', 0), 'Distance: click the first point. Esc cancels.');
  assert.equal(hintFor('distance', 1), 'Distance: click the second point. Esc cancels.');
  assert.equal(hintFor('angle', 0), 'Angle: click the first end. Esc cancels.');
  assert.equal(hintFor('angle', 1), 'Angle: click the corner. Esc cancels.');
  assert.equal(hintFor('angle', 2), 'Angle: click the other end. Esc cancels.');
  assert.equal(hintFor('height', 0), 'Height: click the low or the high point. Esc cancels.');
  assert.equal(hintFor('height', 1), 'Height: click the other point. Esc cancels.');
  assert.equal(hintFor('pin', 0), 'Pin: click the model to place a pin. Esc stops.');
  // Measuring works on the face of a cross-section, a pin does not.
  assert.equal(hintFor('pin', 0, true), 'Pin: click the surface, not the cut face. Esc stops.');
  assert.equal(hintFor('distance', 0, true), 'Distance: click the first point. Esc cancels.');
});

test('a result reads as one line, with the surface length only where it is longer', () => {
  assert.equal(resultText({ id: 1, kind: 'distance', length: 0.98, surface: 0.98 }, METRES), 'Distance 98.0 cm');
  assert.equal(resultText({ id: 2, kind: 'distance', length: 0.98, surface: null }, METRES), 'Distance 98.0 cm');
  assert.equal(
    resultText({ id: 3, kind: 'distance', length: 0.866, surface: 1.05 }, METRES),
    'Distance 86.6 cm straight, 1.05 m along the surface',
  );
  assert.equal(resultText({ id: 4, kind: 'angle', degrees: 90 }, METRES), 'Angle 90.0°');
  assert.equal(
    resultText({ id: 5, kind: 'height', height: 0.49, run: 0.98, slope: 26.565 }, METRES),
    'Height 49.0 cm high, 98.0 cm level, 26.6°',
  );
  assert.equal(resultText({ id: 6, kind: 'distance', length: 0.5, surface: null }, { scale: null, unit: 'auto' }), 'Distance 0.500 units');
});

test('the size reads width × height × depth', () => {
  assert.equal(sizeText([1, 0.5, 0.25], METRES), '1.00 m × 50.0 cm × 25.0 cm');
});

test('a model counts its triangles, a point cloud its points', () => {
  assert.equal(countText({ triangles: 15452, points: 0 }), '15,452 triangles');
  assert.equal(countText({ triangles: 0, points: 1000 }), '1,000 points');
  assert.equal(countText({ triangles: 0, points: 0 }), '0 triangles');
});

test('the scale line says where the real size comes from', () => {
  assert.equal(scaleText(1, null), 'From the file: 1 unit = 1.00 m');
  assert.equal(scaleText(null, null), 'Not set: lengths are in model units');
  assert.equal(scaleText(0.5, 0.49), 'Set from your 49.0 cm distance: 1 unit = 50.0 cm');
});

const key = (k: string, extra: Partial<Parameters<typeof shortcutFor>[0]> = {}) =>
  shortcutFor({ key: k, ctrlKey: false, metaKey: false, altKey: false, target: null, ...extra });

test('single keys pick tools and toggle the view, in either case', () => {
  assert.equal(key('v'), 'move');
  assert.equal(key('d'), 'distance');
  assert.equal(key('A'), 'angle');
  assert.equal(key('h'), 'height');
  assert.equal(key('p'), 'pin');
  assert.equal(key('r'), 'reset');
  assert.equal(key('t'), 'turn');
  assert.equal(key('f'), 'fullscreen');
  assert.equal(key('i'), 'panel');
  assert.equal(key('?'), 'help');
  assert.equal(key('Escape'), 'escape');
  assert.equal(key('x'), null);
});

test('keys with Ctrl, Cmd or Alt, and typing in a field, are left alone; Esc still works', () => {
  assert.equal(key('d', { ctrlKey: true }), null);
  assert.equal(key('r', { metaKey: true }), null);
  assert.equal(key('f', { altKey: true }), null);
  const field = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable }) as unknown as EventTarget;
  assert.equal(key('d', { target: field('INPUT') }), null);
  assert.equal(key('d', { target: field('TEXTAREA') }), null);
  assert.equal(key('d', { target: field('SELECT') }), null);
  assert.equal(key('d', { target: field('DIV', true) }), null);
  assert.equal(key('Escape', { target: field('INPUT') }), 'escape');
  assert.equal(key('d', { target: field('BUTTON') }), 'distance');
});

test('sliders, checkboxes and colour fields take no letters, so shortcuts work on them', () => {
  const input = (type: string) => ({ tagName: 'INPUT', type }) as unknown as EventTarget;
  for (const type of ['range', 'checkbox', 'color']) assert.equal(key('d', { target: input(type) }), 'distance', type);
  assert.equal(key('d', { target: input('text') }), null);
});
