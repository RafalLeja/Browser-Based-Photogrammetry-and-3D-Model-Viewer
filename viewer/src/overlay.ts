// HTML layer over the canvas for ruler lines and their labels. HTML stays crisp at any pixel
// ratio and can be styled by the page. The viewer projects the points; this file only places
// elements. Class names are public: .vw-overlay .vw-measure .vw-measure-label .vw-dot, plus
// .vw-surface and .vw-surface-label for a distance's path over the surface, and .vw-pending on
// the line and dots of a measurement still waiting for clicks.
import type { ScreenPoint } from './types';

export interface MeasureView {
  /**
   * What was measured: a distance's straight line, an angle's two arms, a height's L. One
   * point while a measurement has its first click only.
   */
  path: ScreenPoint[];
  /** Sits on the path's middle point. Empty for none. */
  label: string;
  /** An angle's or a height's corner: it gets a dot. */
  corner?: ScreenPoint;
  /** A distance's path over the surface: its own colour, its own label. */
  surface?: { path: ScreenPoint[]; label: string };
  /** Still waiting for clicks: hollow dots, dashed line. */
  pending?: boolean;
}

const STYLE_ID = 'vw-default-styles';

// :where() keeps specificity at zero, so any page rule wins over these defaults. Dots centre with
// transform, not margin: a page reset such as * { margin: 0 } would move every dot off its point.
// The picture keeps its colours in high contrast mode, so the lines and dots on it keep theirs.
const DEFAULT_CSS = `
:where(.vw-overlay){position:absolute;inset:0;pointer-events:none;overflow:hidden;forced-color-adjust:none;font:500 12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif}
:where(.vw-svg){position:absolute;inset:0;width:100%;height:100%}
:where(.vw-measure){fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
:where(.vw-measure.vw-surface){stroke:#ffc94d}
:where(.vw-measure.vw-pending){stroke-dasharray:4 4}
:where(.vw-dot){position:absolute;width:10px;height:10px;transform:translate(-50%,-50%);border-radius:50%;background:#fff;box-shadow:0 0 0 2px rgba(0,0,0,.45)}
:where(.vw-dot.vw-pending){background:transparent;box-shadow:0 0 0 2px #fff,0 0 0 4px rgba(0,0,0,.45)}
:where(.vw-measure-label){position:absolute;transform:translate(-50%,-140%);padding:4px 8px;border-radius:999px;background:rgba(20,20,22,.82);color:#fff;white-space:nowrap}
:where(.vw-measure-label.vw-surface-label){transform:translate(-50%,40%);color:#ffc94d}
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = DEFAULT_CSS;
  document.head.prepend(style); // First, so page styles loaded later win at equal specificity.
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const HIDDEN: ScreenPoint = { x: 0, y: 0, visible: false };

function place(element: HTMLElement, point: ScreenPoint): void {
  element.hidden = !point.visible;
  element.style.left = `${point.x}px`;
  element.style.top = `${point.y}px`;
}

/** The point halfway along the path's points, so a label sits on a curved line, not beside it. */
function middle(path: ScreenPoint[]): ScreenPoint {
  const mid = path[Math.floor(path.length / 2)];
  if (path.length % 2) return mid;
  const before = path[path.length / 2 - 1];
  return { x: (mid.x + before.x) / 2, y: (mid.y + before.y) / 2, visible: true };
}

/** Draws a line and its label; both hide when any point is behind the camera. */
function drawPath(line: SVGPolylineElement, label: HTMLDivElement, path: ScreenPoint[], text: string): void {
  const visible = path.length > 0 && path.every((point) => point.visible);
  line.setAttribute('points', path.map((point) => `${point.x},${point.y}`).join(' '));
  line.style.display = visible ? '' : 'none';
  if (label.textContent !== text) label.textContent = text;
  place(label, visible && text !== '' ? middle(path) : HIDDEN);
}

interface MeasureElements {
  line: SVGPolylineElement;
  surface: SVGPolylineElement;
  a: HTMLDivElement;
  b: HTMLDivElement;
  corner: HTMLDivElement;
  label: HTMLDivElement;
  surfaceLabel: HTMLDivElement;
}

export class Overlay {
  private readonly root = document.createElement('div');
  private readonly svg = document.createElementNS(SVG_NS, 'svg');
  private readonly measures: MeasureElements[] = [];

  constructor(container: HTMLElement) {
    ensureStyles();
    // The layer fills the container, which needs a position for that.
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.root.className = 'vw-overlay';
    this.svg.setAttribute('class', 'vw-svg');
    this.svg.setAttribute('aria-hidden', 'true');
    this.root.append(this.svg);
    container.append(this.root);
  }

  render(measures: MeasureView[]): void {
    while (this.measures.length > measures.length) {
      for (const element of Object.values(this.measures.pop()!)) element.remove();
    }
    measures.forEach((measure, index) => {
      const elements = this.measures[index] ?? this.createMeasure();
      const { path } = measure;
      drawPath(elements.line, elements.label, path, measure.label);
      const surface = measure.surface ?? { path: [], label: '' };
      drawPath(elements.surface, elements.surfaceLabel, surface.path, surface.label);
      for (const element of [elements.line, elements.a, elements.b]) {
        element.classList.toggle('vw-pending', measure.pending === true);
      }
      place(elements.a, path[0]);
      place(elements.b, path[path.length - 1]);
      place(elements.corner, measure.corner ?? HIDDEN);
    });
  }

  dispose(): void {
    this.root.remove();
    this.measures.length = 0;
  }

  private createMeasure(): MeasureElements {
    const polyline = (className: string) => {
      const element = document.createElementNS(SVG_NS, 'polyline');
      element.setAttribute('class', className);
      this.svg.append(element);
      return element;
    };
    const div = (className: string) => {
      const element = document.createElement('div');
      element.className = className;
      this.root.append(element);
      return element;
    };
    // Surface first, so the straight line is drawn over it where they meet.
    const surface = polyline('vw-measure vw-surface');
    const line = polyline('vw-measure');
    const elements = {
      line,
      surface,
      a: div('vw-dot'),
      b: div('vw-dot'),
      corner: div('vw-dot'),
      label: div('vw-measure-label'),
      surfaceLabel: div('vw-measure-label vw-surface-label'),
    };
    this.measures.push(elements);
    return elements;
  }
}
