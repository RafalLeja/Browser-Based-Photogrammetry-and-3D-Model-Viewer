// Real-world units: lengths, areas, volumes and angles as people write them, and the scale that
// turns model units into metres. No three import, so Node can test it.

/** How lengths are written: 'auto' picks millimetres, centimetres or metres by size. */
export type LengthUnit = 'auto' | 'm' | 'cm' | 'mm';

export const LENGTH_UNITS: { value: LengthUnit; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'm', label: 'm' },
  { value: 'cm', label: 'cm' },
  { value: 'mm', label: 'mm' },
];

/**
 * How model units become real units. `scale` is metres per model unit: 1 for a model already in
 * metres (the glTF convention), null for a scan whose real size is not known yet.
 */
export interface Units {
  scale: number | null;
  unit: LengthUnit;
}

export const METRES: Units = { scale: 1, unit: 'auto' };

type Fixed = Exclude<LengthUnit, 'auto'>;
const PER_METRE: Record<Fixed, number> = { m: 1, cm: 100, mm: 1000 };

function pick(unit: LengthUnit, auto: () => Fixed): Fixed {
  return unit === 'auto' ? auto() : unit;
}

/**
 * A length in metres as people read it: millimetres below 1 cm, centimetres below 1 m, metres
 * above, or always the given unit. `trueScale` false means the model has no real size yet.
 */
export function formatLength(metres: number, trueScale = true, unit: LengthUnit = 'auto'): string {
  if (!Number.isFinite(metres)) return '–';
  if (!trueScale) return `${metres.toPrecision(3)} units`;
  const abs = Math.abs(metres);
  const u = pick(unit, () => (abs < 0.01 ? 'mm' : abs < 1 ? 'cm' : 'm'));
  // Metres chosen by hand keep millimetres; chosen by size, centimetres are enough.
  const digits = u === 'm' ? (unit === 'auto' ? 2 : 3) : 1;
  return `${(metres * PER_METRE[u]).toFixed(digits)} ${u}`;
}

/** An area in square metres: mm² for tiny areas, cm² below 1 m², m² above, or the given unit. */
export function formatArea(squareMetres: number, trueScale = true, unit: LengthUnit = 'auto'): string {
  if (!Number.isFinite(squareMetres)) return '–';
  if (!trueScale) return `${squareMetres.toPrecision(3)} units²`;
  const abs = Math.abs(squareMetres);
  const u = pick(unit, () => (abs < 1e-4 ? 'mm' : abs < 1 ? 'cm' : 'm'));
  const value = squareMetres * PER_METRE[u] ** 2;
  return `${value.toFixed(u === 'm' ? 2 : 1)} ${u}²`;
}

/** A volume in cubic metres: cm³ below a litre, m³ above, or the given unit. */
export function formatVolume(cubicMetres: number, trueScale = true, unit: LengthUnit = 'auto'): string {
  if (!Number.isFinite(cubicMetres)) return '–';
  if (!trueScale) return `${cubicMetres.toPrecision(3)} units³`;
  const u = pick(unit, () => (Math.abs(cubicMetres) < 1e-3 ? 'cm' : 'm'));
  const value = cubicMetres * PER_METRE[u] ** 3;
  return `${value.toFixed(u === 'm' ? 3 : 1)} ${u}³`;
}

export function formatAngle(degrees: number): string {
  return Number.isFinite(degrees) ? `${degrees.toFixed(1)}°` : '–';
}

/** What kind of number a value is, so it is written in the right unit. */
export type Quantity = 'length' | 'area' | 'volume' | 'angle';

/** A value in model units (or degrees) written in real units. */
export function formatQuantity(value: number, quantity: Quantity, units: Units): string {
  const { scale, unit } = units;
  const known = scale !== null;
  const k = scale ?? 1;
  if (quantity === 'angle') return formatAngle(value);
  if (quantity === 'area') return formatArea(value * k * k, known, unit);
  if (quantity === 'volume') return formatVolume(value * k * k * k, known, unit);
  return formatLength(value * k, known, unit);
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
