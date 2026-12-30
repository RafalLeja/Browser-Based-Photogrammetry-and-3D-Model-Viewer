// Ruler maths and real units: distances, lengths as people write them, and the scale that turns
// model units into metres. No three import, so Node can test it.
import type { LengthUnit, Vec3 } from './types';

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Length of a path through the points in order: a tape laid over the surface. */
export function pathLength(points: Vec3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += distance(points[i - 1], points[i]);
  return total;
}

/**
 * The angle at corner `b` between the arms to `a` and `c`, in degrees (0 to 180). NaN when an
 * arm has no length. A uniform scale changes no angle, so this needs no calibration.
 */
export function angleAt(a: Vec3, b: Vec3, c: Vec3): number {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  if (!(Math.hypot(u[0], u[1], u[2]) > 0) || !(Math.hypot(v[0], v[1], v[2]) > 0)) return Number.NaN;
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  // atan2 stays exact near 0° and 180°, where acos of the dot product loses digits.
  return (Math.atan2(cross, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) * 180) / Math.PI;
}

/**
 * How high `b` is above or below `a`, and how far apart they are on the level, along the
 * vertical `up` (any length): the line's length times the sine and the cosine of its slope.
 * All three are positive; `slope` is in degrees above level.
 */
export function heightAndRun(a: Vec3, b: Vec3, up: Vec3): { height: number; run: number; slope: number } {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const u = Math.hypot(up[0], up[1], up[2]);
  const height = Math.abs((d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / u);
  const run = Math.sqrt(Math.max(0, d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - height * height));
  return { height, run, slope: (Math.atan2(height, run) * 180) / Math.PI };
}

export function formatAngle(degrees: number): string {
  return Number.isFinite(degrees) ? `${degrees.toFixed(1)}°` : '–';
}

type Fixed = Exclude<LengthUnit, 'auto'>;
const PER_METRE: Record<Fixed, number> = { m: 1, cm: 100, mm: 1000 };

/**
 * A length in metres as people read it: millimetres below 1 cm, centimetres below 1 m, metres
 * above, or always the given unit. `trueScale` false means the model has no real size yet.
 */
export function formatLength(metres: number, trueScale = true, unit: LengthUnit = 'auto'): string {
  if (!Number.isFinite(metres)) return '–';
  const abs = Math.abs(metres);
  if (!trueScale) {
    // toPrecision writes 1234 as "1.23e+3", and 999.5 as "1.00e+3"; from there up whole units are
    // precise enough. Two points at one height differ by a rounding error such as 1.11e-16.
    return `${abs >= 999.5 ? Math.round(metres) : abs < 1e-6 ? '0.00' : metres.toPrecision(3)} units`;
  }
  const u: Fixed = unit !== 'auto' ? unit : abs < 0.01 ? 'mm' : abs < 1 ? 'cm' : 'm';
  // Metres chosen by hand keep millimetres; chosen by size, centimetres are enough.
  const digits = u === 'm' ? (unit === 'auto' ? 2 : 3) : 1;
  return `${(metres * PER_METRE[u]).toFixed(digits)} ${u}`;
}

/** A length in model units written in real units; `scale` is metres per model unit, or null. */
export function formatModelLength(value: number, scale: number | null, unit: LengthUnit = 'auto'): string {
  return formatLength(value * (scale ?? 1), scale !== null, unit);
}

const UNIT_WORDS: Record<string, number> = {
  mm: 0.001,
  millimetre: 0.001,
  millimetres: 0.001,
  millimeter: 0.001,
  millimeters: 0.001,
  cm: 0.01,
  centimetre: 0.01,
  centimetres: 0.01,
  centimeter: 0.01,
  centimeters: 0.01,
  m: 1,
  metre: 1,
  metres: 1,
  meter: 1,
  meters: 1,
};

/**
 * A length someone typed, in metres: "30 cm", "1,2 m", "450mm". A bare number is read in
 * `defaultUnit`. Null for anything else, including zero and negative lengths.
 */
export function parseLength(text: string, defaultUnit: Fixed = 'cm'): number | null {
  const match = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-z]*)\s*$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  const word = match[2].toLowerCase();
  const factor = word ? UNIT_WORDS[word] : 1 / PER_METRE[defaultUnit];
  if (factor === undefined || !(value > 0)) return null;
  return value * factor;
}

/**
 * Metres per model unit, from a length measured on the model and its real length in metres.
 * Null when either is not a positive, finite number.
 */
export function scaleFromKnownLength(modelLength: number, realMetres: number): number | null {
  if (!(modelLength > 0) || !(realMetres > 0) || !Number.isFinite(modelLength) || !Number.isFinite(realMetres)) return null;
  return realMetres / modelLength;
}
