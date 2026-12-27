// Numbered pin buttons over the canvas. HTML stays crisp at any pixel ratio, can be styled by
// the page, and a pin is a real button for the keyboard and screen readers. The viewer projects
// the points; this file only places elements. Class names are public: .vw-pins .vw-pin, with
// the states data-active and data-occluded.
import type { Vec3 } from './types';

export interface PinView {
  id: string;
  /** CSS pixels from the canvas's top-left corner. */
  x: number;
  y: number;
  /** False when the point is behind the camera. */
  visible: boolean;
  /** True when the model hides the point from the camera. */
  occluded: boolean;
}

const STYLE_ID = 'vw-pin-styles';

// :where() keeps specificity at zero, so any page rule wins over these defaults. Centring uses
// transform, not margin: a page reset such as * { margin: 0 } would move every pin off its point.
const DEFAULT_CSS = `
:where(.vw-pins){position:absolute;inset:0;pointer-events:none;overflow:hidden}
:where(.vw-pin){position:absolute;width:28px;height:28px;transform:translate(-50%,-50%);padding:0;border:2px solid #fff;border-radius:50%;background:rgba(20,20,22,.85);color:#fff;font:600 12px/24px system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center;cursor:pointer;pointer-events:auto;transition:transform .15s ease,opacity .2s ease}
:where(.vw-pin:hover),:where(.vw-pin[data-active]){transform:translate(-50%,-50%) scale(1.15);background:#0071e3}
:where(.vw-pin[data-occluded]){opacity:.35}
:where(.vw-pin:focus-visible){outline:3px solid #0071e3;outline-offset:2px}
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = DEFAULT_CSS;
  document.head.prepend(style); // First, so page styles loaded later win at equal specificity.
}

export class PinLayer {
  private readonly root = document.createElement('div');
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private active: string | null = null;

  constructor(container: HTMLElement, onClick: (id: string) => void) {
    ensureStyles();
    // The layer fills the container, which needs a position for that.
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.root.className = 'vw-pins';
    container.append(this.root);
    this.root.addEventListener('click', (event) => {
      const pin = (event.target as HTMLElement).closest<HTMLButtonElement>('.vw-pin');
      if (pin?.dataset.id) onClick(pin.dataset.id);
    });
  }

  /** Creates or removes buttons so they match `pins`, numbered in list order. */
  sync(pins: { id: string; title: string }[]): void {
    const wanted = new Set(pins.map((pin) => pin.id));
    for (const [id, button] of this.buttons) {
      if (wanted.has(id)) continue;
      button.remove();
      this.buttons.delete(id);
    }
    pins.forEach((pin, index) => {
      let button = this.buttons.get(pin.id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'vw-pin';
        button.dataset.id = pin.id;
        this.root.append(button);
        this.buttons.set(pin.id, button);
      }
      button.textContent = String(index + 1);
      button.title = pin.title;
      button.setAttribute('aria-label', `Pin ${index + 1}: ${pin.title}`);
      button.toggleAttribute('data-active', pin.id === this.active);
    });
  }

  setActive(id: string | null): void {
    this.active = id;
    for (const [pinId, button] of this.buttons) button.toggleAttribute('data-active', pinId === id);
  }

  render(views: PinView[]): void {
    for (const view of views) {
      const button = this.buttons.get(view.id);
      if (!button) continue;
      button.hidden = !view.visible;
      button.style.left = `${view.x}px`;
      button.style.top = `${view.y}px`;
      button.toggleAttribute('data-occluded', view.occluded);
    }
  }

  dispose(): void {
    this.root.remove();
    this.buttons.clear();
  }
}

/**
 * Where the camera goes to look at a pin, `distance` away from it: mostly in front of the
 * surface, keeping a quarter of the current view direction (pin towards camera) so the move
 * feels natural. A pin without a normal (a point cloud) keeps the current direction.
 */
export function pinViewpoint(point: Vec3, normal: Vec3, viewDirection: Vec3, distance: number): Vec3 {
  const unit = (v: Vec3): Vec3 => {
    const length = Math.hypot(v[0], v[1], v[2]);
    return length > 0 ? [v[0] / length, v[1] / length, v[2] / length] : [0, 0, 0];
  };
  const n = unit(normal);
  const v = unit(viewDirection);
  const blend = Math.hypot(n[0], n[1], n[2]) > 0 ? unit([0.75 * n[0] + 0.25 * v[0], 0.75 * n[1] + 0.25 * v[1], 0.75 * n[2] + 0.25 * v[2]]) : v;
  return [point[0] + blend[0] * distance, point[1] + blend[1] * distance, point[2] + blend[2] * distance];
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/**
 * The camera's position at `t` (0 to 1) of a flight from `from` to `to`. It turns around
 * `center`, the model's centre, while its distance from the centre changes evenly, so a flight
 * to the far side goes around the model instead of through it. Between opposite sides it turns
 * around the up axis: sideways at the same height, never under the floor.
 */
export function flightPoint(from: Vec3, to: Vec3, center: Vec3, t: number): Vec3 {
  const a = minus(from, center);
  const b = minus(to, center);
  if (length(a) < 1e-9 || length(b) < 1e-9) return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * t) as Vec3;
  const start = times(a, 1 / length(a));
  const end = times(b, 1 / length(b));
  let axis = cross(start, end);
  if (length(axis) < 1e-9) {
    // Same or opposite direction: turn around up (or x when looking straight down) instead.
    const up: Vec3 = Math.abs(start[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
    axis = minus(up, times(start, dot(up, start)));
  }
  const side = cross(times(axis, 1 / length(axis)), start);
  const turn = Math.acos(Math.min(1, Math.max(-1, dot(start, end)))) * t;
  const radius = length(a) + (length(b) - length(a)) * t;
  return [0, 1, 2].map((i) => center[i] + (start[i] * Math.cos(turn) + side[i] * Math.sin(turn)) * radius) as Vec3;
}
