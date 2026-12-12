import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fuzzyMatch, niceTicks } from '../src/lib/format.ts';

test('the palette matches every typed word anywhere in the text', () => {
  assert.ok(fuzzyMatch('Damaged Helmet', 'hel dam'));
  assert.ok(fuzzyMatch('Anything', '   '));
  assert.ok(!fuzzyMatch('Damaged Helmet', 'eagle'));
});

test('chart ticks are whole, round numbers that reach the maximum', () => {
  assert.deepEqual(niceTicks(0), [0, 1]);
  assert.deepEqual(niceTicks(3), [0, 1, 2, 3]);
  assert.deepEqual(niceTicks(7), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(23), [0, 5, 10, 15, 20, 25]);
});

