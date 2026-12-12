import assert from 'node:assert/strict';
import { test } from 'node:test';

import { errorMessage } from '../src/api.ts';
import { escapeHtml, formatBytes, formatCount, formatDimensions, formatDuration, formatRelative, initials, safeNext } from '../src/lib/format.ts';

test('formatters read like a person would write them', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2.2 * 1024 * 1024), '2.2 MB');
  assert.equal(formatBytes(null), '–');
  assert.equal(formatCount(299981), '300 k');
  assert.equal(formatCount(3_220_819), '3.2 M');
  assert.equal(formatCount(1234), '1,234');
  assert.equal(formatDuration(0.4), '<1 s');
  assert.equal(formatDuration(75), '1 min 15 s');
  assert.equal(formatDuration(3720), '1 h 2 min');
  assert.equal(formatDimensions([245, 180, 120]), '24.5 × 18.0 × 12.0 cm');
  assert.equal(formatDimensions([1500, 800, 600]), '1.5 × 0.8 × 0.6 m');
  assert.equal(formatDimensions(null), '–');
  assert.equal(initials('Mara Chen'), 'MC');
  assert.equal(initials('curator'), 'CU');
});

test('formatRelative counts back from now', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  assert.equal(formatRelative('2026-11-26T11:59:40Z', now), 'just now');
  assert.equal(formatRelative('2026-11-26T11:30:00Z', now), '30 min ago');
  assert.equal(formatRelative('2026-11-25T12:00:00Z', now), 'yesterday');
  assert.equal(formatRelative('not a date', now), '–');
});

test('safeNext only follows same-site paths after login', () => {
  assert.equal(safeNext('/create'), '/create');
  assert.equal(safeNext('//evil.example'), '/collection');
  assert.equal(safeNext('/\\evil.example'), '/collection');
  assert.equal(safeNext('https://evil.example'), '/collection');
  assert.equal(safeNext(null), '/collection');
});

test('errorMessage reads FastAPI errors and falls back to plain words', () => {
  assert.equal(errorMessage(401, { detail: 'Wrong login or password.' }), 'Wrong login or password.');
  assert.equal(errorMessage(422, { detail: [{ loc: ['body', 'title'], msg: 'Field required' }] }), 'title: Field required');
  assert.match(errorMessage(0, null), /Cannot reach the server/);
  assert.match(errorMessage(502, null), /server had a problem/);
});

test('an embed code cannot be broken or hijacked by a title', () => {
  assert.equal(escapeHtml('The "Thinker" & <friends>'), 'The &quot;Thinker&quot; &amp; &lt;friends&gt;');
  assert.equal(escapeHtml(`x" onload="alert(1)`), 'x&quot; onload=&quot;alert(1)');
  assert.equal(escapeHtml("Rodin's"), 'Rodin&#39;s');
});

