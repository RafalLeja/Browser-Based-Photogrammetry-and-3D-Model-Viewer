// Small maths and formatting helpers for the ruler, pins and camera flights.
// No three import, so Node can test them.
import type { ClipKeep, SectionAxis, Vec3, ViewState } from './types';

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Smooth start and stop for camera flights, t from 0 to 1. */
export function easeInOutCubic(t: number): number {
  const c = Math.min(Math.max(t, 0), 1);
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/** Checks a view that came from outside (a link, the API) before the camera trusts it. */
export function isViewState(value: unknown): value is ViewState {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Record<string, unknown>;
  if (!isVec3(view.position) || !isVec3(view.target)) return false;
  return distance(view.position, view.target) > 0; // The camera must stand somewhere else than its target.
}

/**
 * The vertical field of view (degrees) that shows a photo whole and centred, as CSS
 * `object-fit: contain` draws it: a view wider than the photo matches its height, a narrower one
 * its width.
 */
export function photoFov(fov: number, photoAspect: number, viewAspect: number): number {
  const half = Math.tan((fov * Math.PI) / 360) * Math.max(1, photoAspect / viewAspect);
  return (Math.atan(half) * 360) / Math.PI;
}

/**
 * The camera at `t` (0 to 1) along a path through keyframes: a Catmull-Rom curve through each
 * keyframe in turn, so the camera passes every one and turns smoothly between them. Each leg
 * takes the same time.
 */
export function cameraPathView(path: ViewState[], t: number): ViewState {
  if (path.length === 1) return path[0];
  const legs = path.length - 1;
  const at = Math.min(Math.max(t, 0), 1) * legs;
  const leg = Math.min(Math.floor(at), legs - 1);
  const u = at - leg;
  const key = (i: number) => path[Math.min(Math.max(i, 0), legs)];
  const curve = (pick: (view: ViewState) => Vec3): Vec3 => {
    const [p0, p1, p2, p3] = [key(leg - 1), key(leg), key(leg + 1), key(leg + 2)].map(pick);
    return [0, 1, 2].map((i) => {
      const [a, b, c, d] = [p0[i], p1[i], p2[i], p3[i]];
      return 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);
    }) as Vec3;
  };
  return { position: curve((view) => view.position), target: curve((view) => view.target) };
}

const AXIS_INDEX: Record<SectionAxis, number> = { x: 0, y: 1, z: 2 };

/**
 * The cutting plane for a section: `normal` points at the part that is cut away, and
 * `constant` is the plane's offset in three's Plane form (normal · p + constant = 0).
 */
export function sectionPlane(
  min: Vec3,
  max: Vec3,
  axis: SectionAxis,
  position: number,
  flip: boolean,
): { normal: Vec3; constant: number } {
  const i = AXIS_INDEX[axis];
  const t = Math.min(Math.max(position, 0), 1);
  const at = min[i] + (max[i] - min[i]) * t;
  const sign = flip ? 1 : -1;
  const normal: Vec3 = [0, 0, 0];
  normal[i] = sign;
  // three keeps points where normal · p + constant >= 0, so the kept side is behind the normal.
  return { normal, constant: -sign * at };
}

/** The elevation colours from low to high (viridis: even steps of lightness, readable in grey and by most colour-blind eyes). */
export const ELEVATION_COLORS = ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'];

/** A game controller axis with a dead zone: 0 near the centre, then rising from 0 to ±1. */
export function deadZone(value: number, zone = 0.15): number {
  const size = Math.abs(value);
  return size < zone ? 0 : Math.sign(value) * Math.min(1, (size - zone) / (1 - zone));
}

/** A clip box in world space, from fractions of the model's box; each axis sorted and kept within it. */
export function clipBoxBounds(min: Vec3, max: Vec3, from: Vec3, to: Vec3): { min: Vec3; max: Vec3 } {
  const at = (i: number, t: number) => min[i] + (max[i] - min[i]) * Math.min(Math.max(t, 0), 1);
  const lo = [0, 1, 2].map((i) => at(i, Math.min(from[i], to[i]))) as Vec3;
  const hi = [0, 1, 2].map((i) => at(i, Math.max(from[i], to[i]))) as Vec3;
  return { min: lo, max: hi };
}

/**
 * The six planes of a box, in three's convention (a plane keeps normal · p + constant >= 0).
 * To keep the inside they face in; to cut the box away they face out and are used with
 * clipIntersection, so only points behind all six, inside the box, go.
 */
export function boxPlanes(min: Vec3, max: Vec3, keep: ClipKeep): { normal: Vec3; constant: number }[] {
  const sign = keep === 'inside' ? 1 : -1;
  return [0, 1, 2].flatMap((i) => {
    const normal: Vec3 = [0, 0, 0];
    normal[i] = sign;
    const opposite: Vec3 = [0, 0, 0];
    opposite[i] = -sign;
    return [
      { normal, constant: -sign * min[i] },
      { normal: opposite, constant: sign * max[i] },
    ];
  });
}

/** Whether a point survives a clip box. */
export function keptByBox(point: Vec3, min: Vec3, max: Vec3, keep: ClipKeep): boolean {
  const inside = point.every((v, i) => v >= min[i] && v <= max[i]);
  return keep === 'inside' ? inside : !inside;
}

/**
 * Three edges of a model's bounding box that show its width, depth and height, all starting at
 * the bottom corner nearest the camera, so the labels stay in front of the model.
 */
export function dimensionEdges(min: Vec3, max: Vec3, camera: Vec3): { width: [Vec3, Vec3]; depth: [Vec3, Vec3]; height: [Vec3, Vec3] } {
  const near = (axis: 0 | 2): [number, number] =>
    Math.abs(camera[axis] - min[axis]) <= Math.abs(camera[axis] - max[axis]) ? [min[axis], max[axis]] : [max[axis], min[axis]];
  const [x0, x1] = near(0);
  const [z0, z1] = near(2);
  const corner: Vec3 = [x0, min[1], z0];
  return {
    width: [corner, [x1, min[1], z0]],
    depth: [corner, [x0, min[1], z1]],
    height: [corner, [x0, max[1], z0]],
  };
}

/**
 * The part of an image to keep so a subject fills it: the box around the subject's projected
 * points, padded by `padding` (a fraction of its size), widened to `aspect`, kept inside the image.
 * Null when there are no points.
 */
export function subjectCrop(
  points: { x: number; y: number }[],
  width: number,
  height: number,
  aspect: number,
  padding = 0.08,
): { x: number; y: number; width: number; height: number } | null {
  if (points.length === 0 || !(aspect > 0)) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const pad = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * padding;
  const left = Math.min(...xs) - pad;
  const right = Math.max(...xs) + pad;
  const top = Math.min(...ys) - pad;
  const bottom = Math.max(...ys) + pad;
  let w = right - left;
  let h = bottom - top;
  if (w / h < aspect) w = h * aspect;
  else h = w / aspect;
  // Never larger than the image, keeping the aspect.
  const fit = Math.min(1, width / w, height / h);
  w *= fit;
  h *= fit;
  const x = Math.min(Math.max((left + right) / 2 - w / 2, 0), width - w);
  const y = Math.min(Math.max((top + bottom) / 2 - h / 2, 0), height - h);
  return { x, y, width: w, height: h };
}

/**
 * The same view of another model: the same viewing direction, and the same distance and target
 * offset relative to its size, so two different scans can be compared side by side.
 */
export function mirrorView(view: ViewState, from: { center: Vec3; radius: number }, to: { center: Vec3; radius: number }): ViewState {
  const k = from.radius > 0 ? to.radius / from.radius : 1;
  const target = [0, 1, 2].map((i) => to.center[i] + (view.target[i] - from.center[i]) * k) as Vec3;
  const position = [0, 1, 2].map((i) => target[i] + (view.position[i] - view.target[i]) * k) as Vec3;
  return { position, target };
}
