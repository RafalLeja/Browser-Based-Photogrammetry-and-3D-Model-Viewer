import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Annotation } from '../src/api.ts';
import { fuzzyMatch, niceTicks } from '../src/lib/format.ts';
import { nextPhase } from '../src/lib/kiosk.ts';
import { citation, identifierUrl, licenseBadge, parseCoordinates, reportOrder, reuseGrade } from '../src/lib/museum.ts';
import { NO_ZOOM, clampZoom, zoomAbout } from '../src/lib/photo-zoom.ts';
import {
  assessPhotos,
  differenceHash,
  exposure,
  grayscale,
  hammingDistance,
  laplacianVariance,
  type PhotoMeasure,
} from '../src/lib/photo-quality.ts';
import { frameTimes, isVideo } from '../src/lib/video-frames.ts';

const W = 96;
const H = 72;

/** A greyscale test card: an 8-pixel checkerboard, optionally box-blurred, at a given contrast. */
function card({ blur = 0, low = 30, high = 220, shift = 0 } = {}): Float32Array {
  let gray = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) gray[y * W + x] = (Math.floor((x + shift) / 8) + Math.floor(y / 8)) % 2 ? high : low;
  for (let pass = 0; pass < blur; pass++) {
    const next = new Float32Array(gray);
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += gray[(y + dy) * W + x + dx];
        next[y * W + x] = sum / 9;
      }
    gray = next;
  }
  return gray;
}

function measure(gray: Float32Array, megapixels = 12): PhotoMeasure {
  return { sharpness: laplacianVariance(gray, W, H), ...exposure(gray), hash: differenceHash(gray, W, H), megapixels };
}

test('greyscale follows Rec. 601 luma', () => {
  const gray = grayscale([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], 3, 1);
  assert.deepEqual([...gray].map((v) => Math.round(v)), [76, 150, 29]);
});

test('blur lowers the Laplacian variance a lot', () => {
  const sharp = laplacianVariance(card(), W, H);
  const blurred = laplacianVariance(card({ blur: 3 }), W, H);
  assert.ok(blurred < sharp * 0.2, `sharp ${sharp}, blurred ${blurred}`);
});

test('identical photos hash the same and a different photo does not', () => {
  assert.equal(hammingDistance(differenceHash(card(), W, H), differenceHash(card(), W, H)), 0);
  assert.ok(hammingDistance(differenceHash(card(), W, H), differenceHash(card({ shift: 4 }), W, H)) > 8);
  assert.equal(hammingDistance(0b1011n, 0b0001n), 2);
  assert.equal(hammingDistance(2n ** 64n - 1n, 0n), 64);
  assert.equal(hammingDistance(1n << 63n, 1n << 31n), 2);
});

test('checking a full set of 500 photos for duplicates stays fast', () => {
  // The upload page runs this after every photo it checks; it took half a second a time at 500.
  let seed = 1;
  const random32 = () => BigInt((seed = Math.imul(seed, 48271) >>> 0));
  const set = Array.from({ length: 500 }, () => ({ ...measure(card()), hash: (random32() << 32n) | random32() }));
  const start = performance.now();
  assessPhotos(set);
  const ms = performance.now() - start;
  assert.ok(ms < 150, `took ${ms.toFixed(0)} ms`);
});

test('a photo set flags the blurry, the dark, the duplicate and the small photo, and passes the rest', () => {
  const set = [
    measure(card()),
    measure(card({ shift: 2 })),
    measure(card({ shift: 4 })),
    measure(card({ blur: 3, shift: 6 })),
    measure(card({ low: 0, high: 20, shift: 1 })),
    measure(card()), // the same photo twice
    measure(card({ shift: 3 }), 1.2),
  ];
  const issues = assessPhotos(set);
  assert.deepEqual(issues[0], []);
  assert.deepEqual(issues[1], []);
  assert.ok(issues[3].includes('blurry'));
  assert.ok(issues[4].includes('dark'));
  assert.ok(issues[5].includes('duplicate'));
  assert.ok(issues[6].includes('small'));
});

test('a video gives two slots a second, at most 60, each sampled strictly inside the clip', () => {
  assert.equal(frameTimes(10).length, 20);
  assert.equal(frameTimes(30).length, 60);
  assert.equal(frameTimes(45).length, 60);
  assert.equal(frameTimes(0.2).length, 1);
  const times = frameTimes(45).flat();
  assert.ok(times.every((time, i) => time > 0 && time < 45 && (i === 0 || time > times[i - 1])));
  assert.ok(isVideo({ name: 'vase.MOV', size: 1, type: '' }) && isVideo({ name: 'x', size: 1, type: 'video/mp4' }));
  assert.ok(!isVideo({ name: 'vase.jpg', size: 1, type: 'image/jpeg' }));
});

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

test('a persistent identifier and the scan team go into the citation', () => {
  const object = { id: 7, title: 'Amphora', created_at: '2026-11-26T10:00:00Z', record: { identifier: 'doi:10.26301/abcd-1234', captured_by: 'Vitrine team' } };
  const { text, bibtex } = citation(object, 'https://vitrine.example/objects/7', new Date('2026-11-26T12:00:00Z'));
  assert.equal(text, '“Amphora”. 3D model by Vitrine team, Vitrine. https://doi.org/10.26301/abcd-1234 (accessed 26 November 2026).');
  assert.match(bibtex, /doi = \{10.26301\/abcd-1234\}/);
  assert.match(bibtex, /howpublished = \{\\url\{https:\/\/doi.org\/10.26301\/abcd-1234\}\}/);
});

test('identifiers become links and only real coordinates become a place', () => {
  assert.equal(identifierUrl('10.26301/abcd-1234'), 'https://doi.org/10.26301/abcd-1234');
  assert.equal(identifierUrl('ark:/13030/tf5p30086k'), 'https://n2t.net/ark:/13030/tf5p30086k');
  assert.equal(identifierUrl('hdl:1839/00-0000-0000-0001'), 'https://hdl.handle.net/1839/00-0000-0000-0001');
  assert.equal(identifierUrl('https://example.org/x'), 'https://example.org/x');
  assert.equal(identifierUrl('inventory 12'), null);
  assert.deepEqual(parseCoordinates('51.1079, 17.0385'), [51.1079, 17.0385]);
  assert.deepEqual(parseCoordinates('-33.9 18.4'), [-33.9, 18.4]);
  assert.equal(parseCoordinates('91, 0'), null);
  assert.equal(parseCoordinates('Wrocław'), null);
});

test('the reuse grade counts what others need to reuse a scan', () => {
  const bare = { record: {}, downloadable: false, unit_scale: null, alt_text: null };
  assert.deepEqual(reuseGrade(bare), { grade: 'D', missing: ['an open licence', 'the real size', 'a persistent identifier', 'the object record', 'who captured it', 'a text description'] });
  const full = { record: { identifier: '10.1/x', maker: 'M', captured_by: 'T' }, downloadable: true, unit_scale: 1, alt_text: 'A vase' };
  assert.deepEqual(reuseGrade(full), { grade: 'A', missing: [] });
  assert.equal(reuseGrade({ ...full, alt_text: null, unit_scale: null }).grade, 'B');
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

test('the kiosk loop turns the object, tours its notes, then moves on', () => {
  assert.deepEqual(nextPhase({ kind: 'turn' }, 2), { kind: 'note', index: 0 });
  assert.deepEqual(nextPhase({ kind: 'note', index: 0 }, 2), { kind: 'note', index: 1 });
  assert.equal(nextPhase({ kind: 'note', index: 1 }, 2), 'next-object');
  assert.equal(nextPhase({ kind: 'turn' }, 0), 'next-object');
});

test('zooming into a photo keeps the point under the pointer and the stage covered', () => {
  const zoomed = zoomAbout(NO_ZOOM, 2, 100, 50, 400, 300);
  assert.deepEqual(zoomed, { scale: 2, x: -100, y: -50 }); // (100, 50) stays under the pointer
  assert.deepEqual(zoomAbout(zoomed, 0.25, 0, 0, 400, 300), NO_ZOOM); // never below the whole picture
  assert.deepEqual(clampZoom(2, 50, -1000, 400, 300), { scale: 2, x: 0, y: -300 }); // no edge pulled inside
});
