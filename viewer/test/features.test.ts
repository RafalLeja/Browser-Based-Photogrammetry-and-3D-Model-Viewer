import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Annotation } from '../src/api.ts';
import { fuzzyMatch, niceTicks } from '../src/lib/format.ts';
import { citation, licenseBadge, reportOrder } from '../src/lib/museum.ts';

test('a citation leaves out what the record does not have', () => {
  const object = { id: 7, title: 'Amphora', created_at: '2026-11-26T10:00:00Z', record: { maker: 'Unknown potter', date: 'c. 450 BC', accession_number: '1987.12.4' } };
  const { text, bibtex } = citation(object, 'https://vitrine.example/objects/7', new Date('2026-11-26T12:00:00Z'));
  assert.equal(text, 'Unknown potter, “Amphora”, c. 450 BC, 1987.12.4. 3D model, Vitrine. https://vitrine.example/objects/7 (accessed 26 November 2026).');
  assert.match(bibtex, /^@misc\{vitrine-7,/);
  assert.match(bibtex, /year = \{450\}/);
  assert.match(bibtex, /note = \{3D model; accession number 1987.12.4\}/);
  const bare = citation({ ...object, record: {} }, 'u', new Date('2026-01-01'));
  assert.equal(bare.text, '“Amphora”. 3D model, Vitrine. u (accessed 1 January 2026).');
  assert.doesNotMatch(bare.bibtex, /author/);
});

test('licence badges are short', () => {
  assert.equal(licenseBadge('cc0'), 'CC0');
  assert.equal(licenseBadge('cc-by-nc'), 'CC BY-NC');
  assert.equal(licenseBadge('all-rights-reserved'), '©');
});

test('a condition report reads damage first, the most severe first', () => {
  const note = (id: number, category: Annotation['category'], severity: Annotation['severity'] = null) => ({ id, category, severity }) as Annotation;
  const ordered = reportOrder([note(1, 'note'), note(2, 'damage', 'slight'), note(3, 'detail'), note(4, 'damage', 'extreme'), note(5, 'repair')]);
  assert.deepEqual(
    ordered.map((n) => n.id),
    [4, 2, 5, 3, 1],
  );
});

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

