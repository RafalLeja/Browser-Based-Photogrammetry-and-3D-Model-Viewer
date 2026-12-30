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
// Clip, not only hidden: the focus on a pin outside the picture would scroll all pins off their points.
const DEFAULT_CSS = `
:where(.vw-pins){position:absolute;inset:0;pointer-events:none;touch-action:none;overflow:hidden;overflow:clip}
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

  constructor(container: HTMLElement, canvas: HTMLElement, onClick: (id: string) => void) {
    ensureStyles();
    // The layer fills the container, which needs a position for that.
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.root.className = 'vw-pins';
    container.append(this.root);
    let press = { x: 0, y: 0 };
    this.root.addEventListener('click', (event) => {
      const pin = (event.target as HTMLElement).closest<HTMLButtonElement>('.vw-pin');
      // A drag that began on the pin ends with a click too. The keyboard's click (detail 0) has no press.
      const dragged = event.detail > 0 && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12;
      if (pin?.dataset.id && !dragged) onClick(pin.dataset.id);
    });
    // The pins lie over the canvas, so they pass the wheel and the fingers on: zooming and turning work over a pin too.
    this.root.addEventListener('wheel', (event) => {
      event.preventDefault(); // Without it a trackpad pinch would zoom the page as well.
      canvas.dispatchEvent(new WheelEvent(event.type, event));
    }, { passive: false });
    this.root.addEventListener('pointerdown', (event) => {
      press = { x: event.clientX, y: event.clientY };
      canvas.dispatchEvent(new PointerEvent(event.type, event));
      // The controls have just taken the pointer for the canvas, and the pin would get no click.
      (event.target as HTMLElement).setPointerCapture(event.pointerId);
    });
    this.root.addEventListener('pointercancel', (event) => canvas.dispatchEvent(new PointerEvent(event.type, event)));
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
        button.hidden = true; // Until render() knows its place: before the first model there is none.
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

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** `v` with length 1; a zero vector stays zero. */
function unit(v: Vec3): Vec3 {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Directions tried around a pin: about 20 degrees apart. */
const DIRECTIONS = 100;

/**
 * Unit directions, pin towards camera, to look at a pin from; the best comes first. That one is
 * mostly in front of the surface and keeps a quarter of the current `view` direction, so the move
 * feels natural. The others cover everything in front of the surface, nearest to the best first,
 * for a pin with something in front of it. A pin without a normal (a point cloud) keeps the
 * current direction.
 */
export function viewDirections(normal: Vec3, view: Vec3): Vec3[] {
  const n = unit(normal);
  const v = unit(view);
  const hasNormal = dot(n, n) > 0;
  const best = hasNormal ? unit([0.75 * n[0] + 0.25 * v[0], 0.75 * n[1] + 0.25 * v[1], 0.75 * n[2] + 0.25 * v[2]]) : v;
  const others: Vec3[] = [];
  for (let i = 0; i < DIRECTIONS; i++) {
    // Points on a spiral from pole to pole, a golden angle apart, cover a sphere evenly.
    const y = 1 - (2 * i + 1) / DIRECTIONS;
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const ring = Math.sqrt(1 - y * y);
    const direction: Vec3 = [ring * Math.cos(angle), y, ring * Math.sin(angle)];
    // Flatter than about 12 degrees, the surface around the pin is seen edge on.
    if (!hasNormal || dot(direction, n) > 0.2) others.push(direction);
  }
  return [best, ...others.sort((a, b) => dot(b, best) - dot(a, best))];
}

/** Distance from the origin, angle round the up axis, and angle above level. */
function polar(v: Vec3): { radius: number; turn: number; rise: number } {
  return { radius: Math.hypot(...v), turn: Math.atan2(v[0], v[2]), rise: Math.atan2(v[1], Math.hypot(v[0], v[2])) };
}

/**
 * The camera's position at `t` (0 to 1) of a flight from `from` to `to`. It turns round the up
 * axis through `center`, the model's centre, by the short way, while its angle above level and its
 * distance from the centre change evenly. So a flight to the far side passes beside the model:
 * not through it, not under the floor, and not over the top, where the picture would flip.
 * `lift` is how much further out than that the middle of the flight lies.
 */
export function flightPoint(from: Vec3, to: Vec3, center: Vec3, t: number, lift = 0): Vec3 {
  const a = polar(minus(from, center));
  const b = polar(minus(to, center));
  const turn = a.turn + (((b.turn - a.turn + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * t;
  const rise = a.rise + (b.rise - a.rise) * t;
  const radius = a.radius + (b.radius - a.radius) * t + lift * Math.sin(Math.PI * t);
  const level = radius * Math.cos(rise);
  return [center[0] + level * Math.sin(turn), center[1] + radius * Math.sin(rise), center[2] + level * Math.cos(turn)];
}
