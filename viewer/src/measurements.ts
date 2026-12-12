// What each measuring tool computes from its points, how it reads, and how measurements are saved
// as CSV, GeoJSON or DXF. No three import, so Node can test it.
import {
  azimuth,
  centroid,
  circlePoints,
  circleThrough,
  compassPoint,
  heightDifference,
  horizontalDistance,
  pathLength,
  perimeter,
  polygonArea,
  segmentLengths,
  triangleAngles,
} from './geometry.ts'; // the extensions let Node tests load this module
import type { MeasureKind, MeasureResult, Measurement, ProfileSegment, Vec3 } from './types';
import { formatQuantity, type Units } from './units.ts';

/** Points each tool takes; Infinity for the tools finished by hand (Enter or a double-click). */
export const POINTS_NEEDED: Record<MeasureKind, number> = {
  point: 1,
  distance: 2,
  height: 2,
  azimuth: 2,
  profile: 2,
  angle: 3,
  circle: 3,
  path: Number.POSITIVE_INFINITY,
  area: Number.POSITIVE_INFINITY,
};

/** The fewest points that make a measurement. */
export const MIN_POINTS: Record<MeasureKind, number> = { ...POINTS_NEEDED, path: 2, area: 3 };

export const MEASURE_KINDS: { value: MeasureKind; label: string; hint: string }[] = [
  { value: 'distance', label: 'Distance', hint: 'Click two points.' },
  { value: 'path', label: 'Path', hint: 'Click points along a line, then press Enter or double-click to finish.' },
  { value: 'height', label: 'Height', hint: 'Click two points: the vertical difference between them.' },
  { value: 'angle', label: 'Angle', hint: 'Click three points; the angle is at the middle one.' },
  { value: 'area', label: 'Area', hint: 'Click around a surface, then press Enter or double-click to close it.' },
  { value: 'circle', label: 'Circle', hint: 'Click three points on a rim or an arch: centre, radius and circumference.' },
  { value: 'point', label: 'Point', hint: 'Click a point to read its position.' },
  { value: 'azimuth', label: 'Bearing', hint: 'Click two points: the direction from the first to the second, clockwise from north.' },
  { value: 'profile', label: 'Profile', hint: 'Click two points: the cross-section of the surface between them, drawn as a chart.' },
];

const length = (name: string, value: number): MeasureResult => ({ name, value, quantity: 'length' });
const angle = (name: string, value: number): MeasureResult => ({ name, value, quantity: 'angle' });

/**
 * The results of a measurement, from its points in the world frame (Y up, -Z north), in model units
 * and degrees. The first result is the main one. Null when the points make no such measurement
 * (three points on one line for a circle, two points straight above each other for a bearing).
 */
export function measureResults(kind: MeasureKind, points: Vec3[]): { results: MeasureResult[]; center?: Vec3 } | null {
  if (points.length < MIN_POINTS[kind] || points.length > POINTS_NEEDED[kind]) return null;
  const [a, b, c] = points;
  switch (kind) {
    case 'point':
      return { results: [length('X', a[0]), length('Height (Y)', a[1]), length('Z', a[2])] };
    case 'distance':
      return {
        results: [length('Distance', pathLength(points)), length('Height difference', Math.abs(heightDifference(a, b))), length('Horizontal', horizontalDistance(a, b))],
      };
    case 'path':
      return {
        results: [length('Total', pathLength(points)), ...segmentLengths(points).map((l, i) => length(`Segment ${i + 1}`, l))],
      };
    case 'height':
      return {
        results: [length('Height', Math.abs(heightDifference(a, b))), length('Horizontal', horizontalDistance(a, b)), length('Straight line', pathLength(points))],
      };
    case 'angle': {
      const [atA, atB, atC] = triangleAngles(a, b, c);
      if (!Number.isFinite(atB)) return null;
      return { results: [angle('Angle', atB), angle('At the first point', atA), angle('At the last point', atC)] };
    }
    case 'area': {
      const area = polygonArea(points);
      if (!(area > 0)) return null;
      return { results: [{ name: 'Area', value: area, quantity: 'area' }, length('Perimeter', perimeter(points))] };
    }
    case 'circle': {
      const circle = circleThrough(a, b, c);
      if (!circle) return null;
      return {
        results: [length('Radius', circle.radius), length('Diameter', circle.radius * 2), length('Circumference', 2 * Math.PI * circle.radius)],
        center: circle.center,
      };
    }
    case 'azimuth': {
      const bearing = azimuth(a, b);
      if (bearing === null) return null;
      return { results: [angle('Bearing', bearing), length('Horizontal', horizontalDistance(a, b)), length('Height difference', heightDifference(a, b))] };
    }
    case 'profile': {
      if (!(horizontalDistance(a, b) > 0)) return null; // A vertical line has no cross-section to draw.
      return { results: [length('Length', horizontalDistance(a, b)), length('Height difference', heightDifference(a, b))] };
    }
  }
}

/** One result as text, in real units when the scale is known. */
export function formatResult(result: MeasureResult, units: Units): string {
  return formatQuantity(result.value, result.quantity, units);
}

/** The short label shown on the model. */
export function measurementLabel(m: Pick<Measurement, 'kind' | 'results'>, units: Units): string {
  const main = m.results[0];
  if (!main) return '';
  if (m.kind === 'point') return m.results.map((r) => formatResult(r, units)).join(' · ');
  if (m.kind === 'azimuth') return `${formatResult(main, units)} ${compassPoint(main.value)}`;
  if (m.kind === 'circle') return `r ${formatResult(main, units)}`;
  return formatResult(main, units);
}

/** What to draw for a measurement, in world points: lines, labels and the clicked points. */
export interface MeasureShapes {
  /** `guide` lines are drawn dashed and lighter: a construction line, not the measured one. */
  lines: { a: Vec3; b: Vec3; label: string; guide?: boolean }[];
  labels: { at: Vec3; text: string }[];
  dots: Vec3[];
}

export function measurementShapes(m: Pick<Measurement, 'kind' | 'world' | 'center' | 'results'>, units: Units): MeasureShapes {
  const p = m.world;
  const label = measurementLabel(m, units);
  const line = (a: Vec3, b: Vec3, text = '', guide = false) => ({ a, b, label: text, guide });
  const chain = (points: Vec3[], labels: string[] = []) => points.slice(1).map((q, i) => line(points[i], q, labels[i] ?? ''));
  switch (m.kind) {
    case 'point':
      return { lines: [], labels: [{ at: p[0], text: label }], dots: p };
    case 'distance':
      return { lines: [line(p[0], p[1], label)], labels: [], dots: p };
    case 'path':
      return {
        lines: chain(p, m.results.slice(1).map((r) => formatResult(r, units))),
        labels: [{ at: p[p.length - 1], text: `Total ${label}` }],
        dots: p,
      };
    case 'height': {
      // Straight up from the lower point to the higher one's height, then across to it.
      const [low, high] = p[0][1] <= p[1][1] ? [p[0], p[1]] : [p[1], p[0]];
      const corner: Vec3 = [low[0], high[1], low[2]];
      return { lines: [line(low, corner, label), line(corner, high, '', true)], labels: [], dots: p };
    }
    case 'angle':
      return { lines: [line(p[1], p[0]), line(p[1], p[2])], labels: [{ at: p[1], text: label }], dots: p };
    case 'area':
      return { lines: chain([...p, p[0]]), labels: [{ at: centroid(p), text: label }], dots: p };
    case 'circle': {
      const circle = circleThrough(p[0], p[1], p[2]);
      const ring = circle ? chain(circlePoints(circle.center, circle.radius, circle.normal)) : [];
      return { lines: ring, labels: circle ? [{ at: circle.center, text: label }] : [], dots: circle ? [...p, circle.center] : p };
    }
    case 'profile':
      return { lines: [line(p[0], p[1], label)], labels: [], dots: p };
    case 'azimuth': {
      // A line pointing north from the first point, as long as the bearing line is across.
      const north: Vec3 = [p[0][0], p[0][1], p[0][2] - Math.max(horizontalDistance(p[0], p[1]), 1e-6)];
      return { lines: [line(p[0], p[1], label), line(p[0], north, 'N', true)], labels: [], dots: p };
    }
  }
}

/** Where the label of a measurement sits, for saved drawings. */
export function labelPoint(m: Pick<Measurement, 'kind' | 'world' | 'center' | 'results'>): Vec3 {
  const shapes = measurementShapes(m, { scale: 1, unit: 'auto' });
  if (shapes.labels[0]) return shapes.labels[0].at;
  const first = shapes.lines[0];
  return first ? centroid([first.a, first.b]) : m.world[0];
}

// ---------- Profiles ----------

/** The part of a cut between the two ends of the profile line, 0 to `length` along it; null when outside. */
export function clipProfileSegment(s: ProfileSegment, length: number): ProfileSegment | null {
  const lo = Math.max(0, Math.min(s.t0, s.t1));
  const hi = Math.min(length, Math.max(s.t0, s.t1));
  if (lo > hi) return null;
  const y = (t: number) => (s.t1 === s.t0 ? s.y0 : s.y0 + ((s.y1 - s.y0) * (t - s.t0)) / (s.t1 - s.t0));
  return { t0: lo, y0: y(lo), t1: hi, y1: y(hi) };
}

/** The extent of a profile, for drawing its chart. */
export function profileBounds(segments: ProfileSegment[]): { t0: number; t1: number; y0: number; y1: number } | null {
  if (segments.length === 0) return null;
  const ts = segments.flatMap((s) => [s.t0, s.t1]);
  const ys = segments.flatMap((s) => [s.y0, s.y1]);
  return { t0: Math.min(...ts), t1: Math.max(...ts), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** A profile as CSV: one row per segment end, distance along the line and height, in metres when known. */
export function profileToCsv(segments: ProfileSegment[], units: Units): string {
  const k = units.scale ?? 1;
  const unit = units.scale === null ? 'units' : 'm';
  const rows = [`segment,distance_${unit},height_${unit}`];
  segments.forEach((s, i) => {
    rows.push(`${i + 1},${round(s.t0 * k)},${round(s.y0 * k)}`, `${i + 1},${round(s.t1 * k)},${round(s.y1 * k)}`);
  });
  return rows.join('\n') + '\n';
}

/** A profile as a 2D DXF drawing: one line per segment, x along the profile, y up. */
export function profileToDxf(segments: ProfileSegment[], units: Units): string {
  const k = units.scale ?? 1;
  const out: (string | number)[] = [0, 'SECTION', 2, 'ENTITIES'];
  for (const s of segments) out.push(0, 'LINE', 8, 'PROFILE', 10, round(s.t0 * k), 20, round(s.y0 * k), 30, 0, 11, round(s.t1 * k), 21, round(s.y1 * k), 31, 0);
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}

// ---------- Saving ----------

const UNIT_NAMES = { length: 'm', area: 'm²', volume: 'm³', angle: '°' } as const;

function scaled(value: number, quantity: MeasureResult['quantity'], scale: number): number {
  if (quantity === 'angle') return value;
  const power = quantity === 'area' ? 2 : quantity === 'volume' ? 3 : 1;
  return value * scale ** power;
}

function round(value: number): number {
  return Number(value.toPrecision(8));
}

/** World point in metres, turned Z up (x east, y north, z up), as GIS and CAD programs expect. */
function zUp(point: Vec3, scale: number): Vec3 {
  return [round(point[0] * scale), round(-point[2] * scale), round(point[1] * scale)];
}

function csvCell(value: string | number): string {
  const text = String(value);
  // Quotes keep commas and quotes apart; a leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * The measurements as CSV: one row per result, then one per point (x east, y north, z up). Values
 * are in metres, square metres and degrees when the scale is known, in model units otherwise.
 */
export function measurementsToCsv(measurements: Measurement[], units: Units): string {
  const k = units.scale ?? 1;
  const unitOf = (q: MeasureResult['quantity']) => (units.scale === null && q !== 'angle' ? `units${q === 'area' ? '²' : q === 'volume' ? '³' : ''}` : UNIT_NAMES[q]);
  const rows: (string | number)[][] = [['measurement', 'tool', 'what', 'value', 'unit', 'x', 'y', 'z']];
  measurements.forEach((m, index) => {
    const name = `${index + 1}`;
    for (const r of m.results) rows.push([name, m.kind, r.name, round(scaled(r.value, r.quantity, k)), unitOf(r.quantity), '', '', '']);
    m.world.forEach((point, i) => rows.push([name, m.kind, `point ${i + 1}`, '', unitOf('length'), ...zUp(point, k)]));
  });
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

/** The measurements as GeoJSON in local metres (x east, y north, z up), for GIS programs. */
export function measurementsToGeoJson(measurements: Measurement[], units: Units): string {
  const k = units.scale ?? 1;
  const features = measurements.map((m, index) => {
    const coordinates = m.world.map((p) => zUp(p, k));
    const geometry =
      m.kind === 'point'
        ? { type: 'Point', coordinates: coordinates[0] }
        : m.kind === 'area'
          ? { type: 'Polygon', coordinates: [[...coordinates, coordinates[0]]] }
          : { type: 'LineString', coordinates };
    const results = Object.fromEntries(m.results.map((r) => [r.name, round(scaled(r.value, r.quantity, k))]));
    return {
      type: 'Feature',
      geometry,
      properties: { name: `${index + 1}`, tool: m.kind, ...results, ...(m.center ? { centre: zUp(m.center, k) } : {}) },
    };
  });
  return JSON.stringify(
    { type: 'FeatureCollection', properties: { units: units.scale === null ? 'model units' : 'metres', frame: 'local: x east, y north, z up' }, features },
    null,
    2,
  );
}

/**
 * The measurements as a DXF drawing (AutoCAD R12, readable by every CAD program): a 3D polyline
 * per measurement on a layer named after its tool, with its label as text. Metres, Z up.
 */
export function measurementsToDxf(measurements: Measurement[], units: Units): string {
  const k = units.scale ?? 1;
  const out: (string | number)[] = [0, 'SECTION', 2, 'ENTITIES'];
  const vertex = (p: Vec3, layer: string, flags = 32) => out.push(0, 'VERTEX', 8, layer, 10, p[0], 20, p[1], 30, p[2], 70, flags);
  measurements.forEach((m) => {
    const layer = m.kind.toUpperCase();
    const points = m.world.map((p) => zUp(p, k));
    if (m.kind === 'point') {
      out.push(0, 'POINT', 8, layer, 10, points[0][0], 20, points[0][1], 30, points[0][2]);
    } else {
      out.push(0, 'POLYLINE', 8, layer, 66, 1, 10, 0, 20, 0, 30, 0, 70, m.kind === 'area' ? 9 : 8);
      for (const p of points) vertex(p, layer);
      out.push(0, 'SEQEND', 8, layer);
    }
    const at = zUp(labelPoint(m), k);
    const size = Math.max(...m.results.filter((r) => r.quantity === 'length').map((r) => Math.abs(r.value) * k), 0.01) * 0.05;
    out.push(0, 'TEXT', 8, layer, 10, at[0], 20, at[1], 30, at[2], 40, round(size), 1, measurementLabel(m, units));
  });
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}
