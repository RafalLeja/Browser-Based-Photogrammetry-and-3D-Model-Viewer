// What the viewer page says (hints, results, sizes, the scale line) and its keyboard map.
// No React and no three here, so the unit tests can check every string.
// The .ts extension lets Node's test runner load this file without a bundler.
import { formatAngle, formatLength, formatModelLength } from '../measure.ts';
import type { MeasureTool, ModelInfo, Units, Vec3 } from '../types';

export type Tool = 'move' | MeasureTool | 'pin';

export type Result =
  | { id: number; kind: 'distance'; length: number; surface: number | null }
  | { id: number; kind: 'angle'; degrees: number }
  | { id: number; kind: 'height'; height: number; run: number; slope: number };

export type Shortcut = Tool | 'reset' | 'turn' | 'fullscreen' | 'panel' | 'help' | 'escape';

/** What to click next, by tool and by clicks so far. */
const STEPS: Record<MeasureTool, string[]> = {
  distance: ['click the first point', 'click the second point'],
  angle: ['click the first end', 'click the corner', 'click the other end'],
  height: ['click the low or the high point', 'click the other point'],
};

const NAMES: Record<MeasureTool, string> = { distance: 'Distance', angle: 'Angle', height: 'Height' };

/** `cut`: the model is cut open, and a pin does not stick to the cut face. */
export function hintFor(tool: Tool, clicks: number, cut = false): string {
  if (tool === 'move') return '';
  if (tool === 'pin') return `Pin: click ${cut ? 'the surface, not the cut face' : 'the model to place a pin'}. Esc stops.`;
  return `${NAMES[tool]}: ${STEPS[tool][clicks] ?? STEPS[tool][0]}. Esc cancels.`;
}

export function resultText(result: Result, { scale, unit }: Units): string {
  const length = (value: number) => formatModelLength(value, scale, unit);
  switch (result.kind) {
    case 'distance':
      // Like the labels on the lines: the surface length only where it adds something.
      return result.surface !== null && result.surface > result.length * 1.01
        ? `Distance ${length(result.length)} straight, ${length(result.surface)} along the surface`
        : `Distance ${length(result.length)}`;
    case 'angle':
      return `Angle ${formatAngle(result.degrees)}`;
    case 'height':
      return `Height ${length(result.height)} high, ${length(result.run)} level, ${formatAngle(result.slope)}`;
  }
}

/** The message of a failed load. What the loader says about these files is meant for programmers. */
export function loadProblem(message: string): string {
  if (/DRACOLoader|MeshoptDecoder|KTX2Loader/.test(message)) {
    return 'This file is compressed. Save it without Draco, meshopt or KTX2 compression and try again.';
  }
  if (message.includes('Failed to load buffer')) {
    return 'This file needs other files that were not found. Save it as one .glb file and try again.';
  }
  return message.replace(/ "blob:[^"]*"/, ''); // The inner address of a dropped file.
}

/** What the model is made of: a point cloud has points and no triangles. */
export function countText({ triangles, points }: Pick<ModelInfo, 'triangles' | 'points'>): string {
  const [count, word] = triangles === 0 && points > 0 ? [points, 'point'] : [triangles, 'triangle'];
  return `${count.toLocaleString('en-GB')} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * A model's name for the list. The open list is as wide as its longest name, and on Linux it does
 * not move back onto the screen. The end of a name often tells two uploads apart, so the middle goes.
 */
export function listName(title: string): string {
  const letters = [...title]; // Whole characters, so none is cut in two.
  return letters.length > 36 ? `${letters.slice(0, 21).join('')}…${letters.slice(-14).join('')}` : title;
}

/** Width × height × depth. */
export function sizeText(size: Vec3, { scale, unit }: Units): string {
  return size.map((value) => formatModelLength(value, scale, unit)).join(' × ');
}

/** `knownMetres` is the real length the scale was set from, or null when it came with the file. */
export function scaleText(scale: number | null, knownMetres: number | null): string {
  if (scale === null) return 'Not set: lengths are in model units';
  const from = knownMetres === null ? 'From the file' : `Set from your ${formatLength(knownMetres)} distance`;
  return `${from}: 1 unit = ${formatLength(scale)}`;
}

const KEYS: Record<string, Shortcut> = {
  v: 'move',
  d: 'distance',
  a: 'angle',
  h: 'height',
  p: 'pin',
  r: 'reset',
  t: 'turn',
  f: 'fullscreen',
  i: 'panel',
  '?': 'help',
};

interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/** The page action for a key, or null when the key belongs to the browser or to a field. */
export function shortcutFor({ key, ctrlKey, metaKey, altKey, target }: KeyPress): Shortcut | null {
  if (key === 'Escape') return 'escape';
  if (ctrlKey || metaKey || altKey) return null;
  const element = target as { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  // Lists, sliders, checkboxes and colour fields keep the focus after a click but need no letters. In
  // a closed list one would choose another entry.
  const takesLetters = /^(INPUT|TEXTAREA)$/.test(element?.tagName ?? '') && !/^(range|checkbox|color)$/.test(element?.type ?? '');
  if (element?.isContentEditable || takesLetters) return null;
  return KEYS[key.toLowerCase()] ?? null;
}
