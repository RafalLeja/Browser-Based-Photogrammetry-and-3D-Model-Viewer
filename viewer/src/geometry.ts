// Geometry of the measuring tools: lengths, heights, angles, circles, areas and bearings.
// Points are in the viewer's world frame (Y up, -Z north). No three import, so Node can test it.
import type { Vec3 } from './types';

const EPS = 1e-12;

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function times(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l > EPS ? times(a, 1 / l) : [0, 0, 0];
}

/** Length of each segment of a path through `points`. */
export function segmentLengths(points: Vec3[]): number[] {
  return points.slice(1).map((p, i) => length(sub(p, points[i])));
}

export function pathLength(points: Vec3[]): number {
  return segmentLengths(points).reduce((sum, l) => sum + l, 0);
}

/** How much higher `b` is than `a` (negative when lower). */
export function heightDifference(a: Vec3, b: Vec3): number {
  return b[1] - a[1];
}

/** Distance between `a` and `b` seen from above, ignoring height. */
export function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[2] - a[2]);
}

/** The angle at `vertex` between the lines to `a` and `c`, in degrees; NaN if a line has no length. */
export function angleAt(a: Vec3, vertex: Vec3, c: Vec3): number {
  const u = sub(a, vertex);
  const v = sub(c, vertex);
  const lengths = length(u) * length(v);
  if (!(lengths > EPS)) return Number.NaN;
  const cos = Math.min(1, Math.max(-1, dot(u, v) / lengths));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** The three angles of a triangle, at a, b and c. */
export function triangleAngles(a: Vec3, b: Vec3, c: Vec3): [number, number, number] {
  return [angleAt(c, a, b), angleAt(a, b, c), angleAt(b, c, a)];
}

/** The circle through three points, or null when they lie on one line. */
export function circleThrough(a: Vec3, b: Vec3, c: Vec3): { center: Vec3; radius: number; normal: Vec3 } | null {
  const u = sub(b, a);
  const v = sub(c, a);
  const w = cross(u, v);
  const w2 = dot(w, w);
  if (w2 < EPS * Math.max(dot(u, u), dot(v, v), 1)) return null;
  // Circumcentre: a + (|u|² (v × w) + |v|² (w × u)) / (2 |w|²).
  const offset = times(add(times(cross(v, w), dot(u, u)), times(cross(w, u), dot(v, v))), 1 / (2 * w2));
  return { center: add(a, offset), radius: length(offset), normal: normalize(w) };
}

/** Points on a circle, for drawing it. */
export function circlePoints(center: Vec3, radius: number, normal: Vec3, segments = 48): Vec3[] {
  const n = normalize(normal);
  // Any direction not along the normal gives the circle's first axis.
  const helper: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const x = normalize(cross(n, helper));
  const y = cross(n, x);
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = (i / segments) * Math.PI * 2;
    return add(center, add(times(x, Math.cos(t) * radius), times(y, Math.sin(t) * radius)));
  });
}

/** Twice the area vector of a closed polygon (Newell's method): works for any plane it lies in. */
function newell(points: Vec3[]): Vec3 {
  let n: Vec3 = [0, 0, 0];
  points.forEach((p, i) => {
    n = add(n, cross(p, points[(i + 1) % points.length]));
  });
  return n;
}

/**
 * Area of the polygon through `points`, closed back to the first. For points that are not quite in
 * one plane (clicks on a curved surface) it is the area of the best-fitting flat polygon.
 */
export function polygonArea(points: Vec3[]): number {
  return points.length < 3 ? 0 : length(newell(points)) / 2;
}

export function perimeter(points: Vec3[]): number {
  return points.length < 2 ? 0 : pathLength([...points, points[0]]);
}

export function centroid(points: Vec3[]): Vec3 {
  if (points.length === 0) return [0, 0, 0];
  return times(points.reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3), 1 / points.length);
}

/**
 * The bearing from `from` to `to`, clockwise from north (-Z) through east (+X), in degrees from 0
 * up to 360. Null when `to` lies straight above or below `from`.
 */
export function azimuth(from: Vec3, to: Vec3): number | null {
  const east = to[0] - from[0];
  const north = from[2] - to[2];
  if (Math.hypot(east, north) < 1e-9) return null;
  const degrees = (Math.atan2(east, north) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

/**
 * Where a triangle crosses a plane (through `origin`, facing `normal`): the segment between the two
 * crossings, or null when the triangle lies on one side.
 */
export function sliceTriangle(p0: Vec3, p1: Vec3, p2: Vec3, origin: Vec3, normal: Vec3): [Vec3, Vec3] | null {
  const points = [p0, p1, p2];
  const side = points.map((p) => dot(sub(p, origin), normal));
  const crossings: Vec3[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const [a, b] = [side[i], side[j]];
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) {
      const t = a / (a - b);
      crossings.push(add(points[i], times(sub(points[j], points[i]), t)));
    }
  }
  return crossings.length === 2 ? [crossings[0], crossings[1]] : null;
}

/** The compass point nearest a bearing: N, NE, E, … */
export function compassPoint(degrees: number): string {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return names[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
}
