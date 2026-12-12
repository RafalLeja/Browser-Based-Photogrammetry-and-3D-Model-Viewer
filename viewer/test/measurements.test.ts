import assert from 'node:assert/strict';
import { test } from 'node:test';

import { azimuth, circleThrough, compassPoint, angleAt, polygonArea, sliceTriangle, triangleAngles } from '../src/geometry.ts';
import {
  clipProfileSegment,
  measureResults,
  measurementLabel,
  measurementShapes,
  measurementsToCsv,
  measurementsToDxf,
  measurementsToGeoJson,
  profileBounds,
  profileToCsv,
  profileToDxf,
} from '../src/measurements.ts';
import type { Measurement, MeasureKind, Vec3 } from '../src/types.ts';

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('angles, circles, areas and bearings come out right on known shapes', () => {
  close(angleAt([1, 0, 0], [0, 0, 0], [0, 0, 1]), 90);
  const angles = triangleAngles([0, 0, 0], [1, 0, 0], [0, 1, 0]);
  close(angles[0] + angles[1] + angles[2], 180);
  // Three points on a circle of radius 2 around (1, 1, 1), in a tilted plane.
  const circle = circleThrough([3, 1, 1], [1, 3, 1], [1, 1, 3]);
  assert.ok(circle);
  const d = (p: Vec3) => Math.hypot(p[0] - circle.center[0], p[1] - circle.center[1], p[2] - circle.center[2]);
  close(d([3, 1, 1]), circle.radius);
  close(d([1, 3, 1]), circle.radius);
  assert.equal(circleThrough([0, 0, 0], [1, 1, 1], [2, 2, 2]), null);
  // A 2 m × 3 m rectangle standing upright has 6 m², whatever plane it is in.
  close(polygonArea([[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0]]), 6);
  close(polygonArea([[0, 0, 0], [0, 0, 2], [0, 3, 2], [0, 3, 0]]), 6);
  // North is -Z, east is +X.
  close(azimuth([0, 0, 0], [0, 5, -1])!, 0);
  close(azimuth([0, 0, 0], [1, 0, 0])!, 90);
  close(azimuth([0, 0, 0], [0, 0, 1])!, 180);
  close(azimuth([0, 0, 0], [-1, 0, -1])!, 315);
  assert.equal(azimuth([0, 0, 0], [0, 4, 0]), null);
  assert.equal(compassPoint(193.48), 'S');
  assert.equal(compassPoint(359), 'N');
});

function measurement(kind: MeasureKind, world: Vec3[]): Measurement {
  const computed = measureResults(kind, world);
  assert.ok(computed, kind);
  return { id: kind, kind, points: world, world, start: world[0], end: world.at(-1)!, distance: 0, value: computed.results[0].value, ...computed };
}

test('each tool gives its main result first', () => {
  const units = { scale: 1, unit: 'auto' as const };
  assert.equal(measurementLabel(measurement('distance', [[0, 0, 0], [3, 4, 0]]), units), '5.00 m');
  assert.equal(measurementLabel(measurement('height', [[0, 0.2, 0], [5, 3.16, 0]]), units), '2.96 m');
  assert.equal(measurementLabel(measurement('path', [[0, 0, 0], [1, 0, 0], [1, 1, 0]]), units), '2.00 m');
  assert.equal(measurementLabel(measurement('angle', [[1, 0, 0], [0, 0, 0], [0, 0, 1]]), units), '90.0°');
  assert.equal(measurementLabel(measurement('circle', [[1, 0, 0], [0, 0, 1], [-1, 0, 0]]), units), 'r 1.00 m');
  assert.equal(measurementLabel(measurement('area', [[0, 0, 0], [2, 0, 0], [2, 0, -3.95], [0, 0, -3.95]]), units), '7.90 m²');
  assert.equal(measurementLabel(measurement('azimuth', [[0, 0, 0], [-0.23, 0, 1]]), units), '193.0° S');
  assert.equal(measureResults('circle', [[0, 0, 0], [1, 0, 0], [2, 0, 0]]), null);
  assert.equal(measureResults('distance', [[0, 0, 0]]), null);
  const segments = measurement('path', [[0, 0, 0], [1, 0, 0], [1, 2, 0]]).results.map((r) => r.value);
  assert.deepEqual(segments, [3, 1, 2]);
});

test('saved measurements are in metres, Z up, and safe to open in a spreadsheet', () => {
  const units = { scale: 0.5, unit: 'auto' as const };
  const list = [measurement('distance', [[0, 0, 0], [0, 2, -4]]), measurement('area', [[0, 0, 0], [2, 0, 0], [2, 0, -2]])];
  const csv = measurementsToCsv(list, units).trim().split('\n');
  assert.equal(csv[0], 'measurement,tool,what,value,unit,x,y,z');
  assert.ok(csv.includes('1,distance,Distance,2.236068,m,,,'));
  assert.ok(csv.includes('1,distance,point 2,,m,0,2,1')); // y north = -z, z up = y, halved
  assert.ok(csv.some((row) => row.startsWith('2,area,Area,0.5,m²')));
  const geo = JSON.parse(measurementsToGeoJson(list, units));
  assert.equal(geo.features[1].geometry.type, 'Polygon');
  assert.deepEqual(geo.features[1].geometry.coordinates[0].at(-1), geo.features[1].geometry.coordinates[0][0]);
  const dxf = measurementsToDxf(list, units);
  assert.ok(dxf.startsWith('0\nSECTION\n2\nENTITIES\n'));
  assert.ok(dxf.trim().endsWith('0\nEOF'));
  assert.equal(dxf.split('\nPOLYLINE\n').length, 3);
  const unscaled = measurementsToCsv(list, { scale: null, unit: 'auto' });
  assert.ok(unscaled.includes(',units,'));
});

test('each tool draws what it measured: a vertical for height, a ring for a circle, north for a bearing', () => {
  const units = { scale: 1, unit: 'auto' as const };
  const height = measurementShapes(measurement('height', [[1, 3, 0], [0, 1, 0]]), units);
  assert.deepEqual(height.lines[0], { a: [0, 1, 0], b: [0, 3, 0], label: '2.00 m', guide: false });
  assert.equal(height.lines[1].guide, true);
  const circle = measurementShapes(measurement('circle', [[1, 0, 0], [0, 0, 1], [-1, 0, 0]]), units);
  assert.equal(circle.lines.length, 48);
  assert.equal(circle.dots.length, 4); // the three clicks and the centre
  assert.deepEqual(circle.labels[0].text, 'r 1.00 m');
  const bearing = measurementShapes(measurement('azimuth', [[0, 0, 0], [3, 0, 0]]), units);
  assert.deepEqual(bearing.lines[1], { a: [0, 0, 0], b: [0, 0, -3], label: 'N', guide: true });
  const path = measurementShapes(measurement('path', [[0, 0, 0], [1, 0, 0], [1, 0.5, 0]]), units);
  assert.deepEqual(path.lines.map((l) => l.label), ['1.00 m', '50.0 cm']);
  assert.equal(path.labels[0].text, 'Total 1.50 m');
});

test('a profile cuts the surface with a vertical plane and keeps only the part between the two points', () => {
  // A triangle standing across the plane x = 0, apex on it: the cut runs from (0, 0, 0) up to (0, 2, 0).
  const piece = sliceTriangle([-1, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 0], [1, 0, 0]);
  assert.ok(piece);
  const ys = piece.map((p) => p[1]).sort();
  close(ys[0], 0);
  close(ys[1], 2);
  piece.forEach((p) => close(p[0], 0));
  assert.equal(sliceTriangle([1, 0, 0], [2, 0, 0], [1, 1, 0], [0, 0, 0], [1, 0, 0]), null);

  // A cut from 2 before the start to 6 along a line 4 long, rising 1 per unit.
  const clipped = clipProfileSegment({ t0: -2, y0: 0, t1: 6, y1: 8 }, 4);
  assert.deepEqual(clipped, { t0: 0, y0: 2, t1: 4, y1: 6 });
  assert.equal(clipProfileSegment({ t0: 5, y0: 0, t1: 6, y1: 1 }, 4), null);
  assert.deepEqual(profileBounds([clipped!]), { t0: 0, t1: 4, y0: 2, y1: 6 });
  assert.equal(profileBounds([]), null);

  const csv = profileToCsv([clipped!], { scale: 0.5, unit: 'auto' });
  assert.equal(csv, 'segment,distance_m,height_m\n1,0,1\n1,2,3\n');
  assert.match(profileToCsv([clipped!], { scale: null, unit: 'auto' }), /^segment,distance_units,height_units/);
  const dxf = profileToDxf([clipped!], { scale: 0.5, unit: 'auto' }).split('\n');
  assert.equal(dxf[dxf.indexOf('LINE') + 2], 'PROFILE');
  assert.equal(dxf.at(-2), 'EOF');
});
