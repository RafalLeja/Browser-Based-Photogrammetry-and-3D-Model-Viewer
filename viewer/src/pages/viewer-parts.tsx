// The pieces of the viewer page that only show state and report clicks. The page owns the state.
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import type { LoadOptions, RendererBackend } from '../index';
import {
  AngleIcon, CloseIcon, DistanceIcon, FullscreenIcon, HeightIcon, HelpIcon, MoveIcon, PanelIcon, PinIcon, ResetIcon,
  TurnIcon,
} from './viewer-icons';
import type { Shortcut, Tool } from './viewer-text';

/** A model the page can open: from the samples, the backend, or a dropped file. */
export interface Entry {
  id: string;
  title: string;
  url: string;
  options?: LoadOptions;
  /** A dropped file; it gets a fresh object URL on every load, so Try again works. */
  file?: File;
}

export type Tab = 'scene' | 'measure' | 'pins';

export function ModelChip(props: { title: string; triangles: number | null; size: string; backend: RendererBackend | null }) {
  const { title, triangles, size, backend } = props;
  return (
    <div className="vp-chip vp-glass" data-testid="model-chip">
      <strong className="vp-chip-title">{title}</strong>
      {triangles !== null && <span className="vp-chip-triangles">{triangles.toLocaleString('en-GB')} triangles</span>}
      {triangles !== null && <span className="vp-chip-size">{size}</span>}
      {backend && <span className="vp-badge">{backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}</span>}
    </div>
  );
}

const TOOLS: [Tool, string, string, ReactNode][] = [
  ['move', 'Move', 'V', <MoveIcon />],
  ['distance', 'Distance', 'D', <DistanceIcon />],
  ['angle', 'Angle', 'A', <AngleIcon />],
  ['height', 'Height', 'H', <HeightIcon />],
  ['pin', 'Pin', 'P', <PinIcon />],
];

interface DockButtonProps {
  name: string;
  shortcut: string;
  icon: ReactNode;
  onClick: () => void;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
}

function DockButton({ name, shortcut, icon, onClick, pressed, expanded, controls }: DockButtonProps) {
  return (
    <button
      type="button"
      className="vp-dock-btn"
      aria-label={name}
      aria-keyshortcuts={shortcut}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      data-tip={`${name} (${shortcut})`}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}

/** Left and right arrows move between the buttons, as in any toolbar. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(index + step + buttons.length) % buttons.length].focus();
  event.preventDefault();
}

interface DockProps {
  tool: Tool;
  turning: boolean;
  /** Null where the browser has no full screen for pages (iPhone). */
  fullscreen: boolean | null;
  panelOpen: boolean;
  onAction: (action: Shortcut) => void;
}

export function Dock({ tool, turning, fullscreen, panelOpen, onAction }: DockProps) {
  return (
    <div className="vp-dock vp-glass" role="toolbar" aria-label="Tools" onKeyDown={moveFocus}>
      {TOOLS.map(([id, name, shortcut, icon]) => (
        <DockButton key={id} name={name} shortcut={shortcut} icon={icon} pressed={tool === id} onClick={() => onAction(id)} />
      ))}
      <span className="vp-dock-sep" aria-hidden="true" />
      <DockButton name="Reset view" shortcut="R" icon={<ResetIcon />} onClick={() => onAction('reset')} />
      <DockButton name="Auto-turn" shortcut="T" icon={<TurnIcon />} pressed={turning} onClick={() => onAction('turn')} />
      {fullscreen !== null && (
        <DockButton name="Fullscreen" shortcut="F" icon={<FullscreenIcon />} pressed={fullscreen} onClick={() => onAction('fullscreen')} />
      )}
      <DockButton
        name="Panel"
        shortcut="I"
        icon={<PanelIcon />}
        expanded={panelOpen}
        controls="vp-panel"
        onClick={() => onAction('panel')}
      />
      <DockButton name="Help" shortcut="?" icon={<HelpIcon />} onClick={() => onAction('help')} />
    </div>
  );
}

/** `percent` is null while the download size is unknown. */
export function LoadingBar({ percent }: { percent: number | null }) {
  return (
    <div
      className="vp-loading vp-glass"
      role="progressbar"
      aria-label="Loading the model"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
    >
      <span>{percent === null ? 'Loading…' : `Loading ${percent}%`}</span>
      <span className="vp-loading-track">
        <span className="vp-loading-fill" data-indeterminate={percent === null || undefined} style={{ width: percent === null ? undefined : `${percent}%` }} />
      </span>
    </div>
  );
}

interface ErrorCardProps {
  message: string;
  httpStatus?: number;
  onRetry: () => void;
  onChoose: () => void;
}

export function ErrorCard({ message, httpStatus, onRetry, onChoose }: ErrorCardProps) {
  return (
    <div className="vp-error vp-glass" role="alert">
      <h2>Could not open this model</h2>
      <p>{message}</p>
      {httpStatus !== undefined && <p>HTTP {httpStatus}</p>}
      <div className="vp-error-actions">
        <button type="button" className="vp-btn vp-btn--primary" onClick={onRetry}>Try again</button>
        <button type="button" className="vp-btn" onClick={onChoose}>Choose another model</button>
        <Link to="/" className="vp-link">Back to the gallery</Link>
      </div>
    </div>
  );
}

/** The status line stays in the page while empty, so screen readers announce what appears in it. */
export function Notice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div className={text ? 'vp-notice vp-glass' : 'vp-sr-only'}>
      <p role="status">{text}</p>
      {text && (
        <button type="button" className="vp-icon-btn" aria-label="Dismiss" onClick={onDismiss}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

interface ModelPickerProps {
  ref: Ref<HTMLSelectElement>;
  current: Entry | null;
  uploads: Entry[];
  samples: Entry[];
  onPick: (id: string) => void;
}

/** Keyed by id, so two uploads with the same title both stay in the list. */
export function ModelPicker({ ref, current, uploads, samples, onPick }: ModelPickerProps) {
  const value = current?.id ?? '';
  const listed = [...uploads, ...samples].some((model) => model.id === value);
  const options = (models: Entry[]) => models.map((model) => <option key={model.id} value={model.id}>{model.title}</option>);
  return (
    <div className="vp-field">
      <label htmlFor="vp-model">Model</label>
      <select id="vp-model" ref={ref} value={value} onChange={(event) => onPick(event.target.value)}>
        {/* A dropped file or a test model is not in the lists; it shows as the current choice. */}
        {!listed && <option value={value} disabled>{current?.title ?? 'Loading…'}</option>}
        {uploads.length > 0 && <optgroup label="Your uploads">{options(uploads)}</optgroup>}
        <optgroup label="Samples">{options(samples)}</optgroup>
      </select>
    </div>
  );
}

const TABS: [Tab, string][] = [
  ['scene', 'Scene'],
  ['measure', 'Measure'],
  ['pins', 'Pins'],
];

interface PanelProps {
  open: boolean;
  tab: Tab;
  onTab: (tab: Tab) => void;
  scene: ReactNode;
  measure: ReactNode;
  pins: ReactNode;
}

export function Panel({ open, tab, onTab, ...content }: PanelProps) {
  // Tabs as in the WAI-ARIA pattern: one tab stop, arrows move and select.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + step + TABS.length) % TABS.length][0];
    onTab(next);
    document.getElementById(`vp-tab-${next}`)?.focus();
  }
  return (
    <aside id="vp-panel" className="vp-panel vp-glass" aria-label="Panel" data-open={open}>
      <div className="vp-tabs" role="tablist" aria-label="Panel" onKeyDown={onKeyDown}>
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`vp-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`vp-tabpanel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => onTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {TABS.map(([id]) => (
        <section key={id} id={`vp-tabpanel-${id}`} className="vp-tabpanel" role="tabpanel" aria-labelledby={`vp-tab-${id}`} hidden={tab !== id}>
          {content[id]}
        </section>
      ))}
    </aside>
  );
}

const HELP: [string, string, string][] = [
  ['Turn the model', 'Drag, or one finger', ''],
  ['Pan', 'Right-drag, or two fingers', ''],
  ['Zoom', 'Scroll, or pinch', ''],
  ['Move: look around without measuring', '', 'V'],
  ['Distance', 'Click two points', 'D'],
  ['Angle', 'Click one end, the corner, then the other end', 'A'],
  ['Height', 'Click a low and a high point', 'H'],
  ['Pin', 'Click the model where the pin goes', 'P'],
  ['Cancel a measurement, then stop the tool', '', 'Esc'],
  ['Reset view', '', 'R'],
  ['Auto-turn', '', 'T'],
  ['Full screen', '', 'F'],
  ['Show or hide the panel', '', 'I'],
  ['This help', '', '?'],
];

export function HelpDialog({ ref }: { ref: Ref<HTMLDialogElement> }) {
  return (
    <dialog ref={ref} className="vp-help vp-glass" aria-label="Viewer help">
      <h2>Controls</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Mouse or touch</th>
            <th scope="col">Key</th>
          </tr>
        </thead>
        <tbody>
          {HELP.map(([action, gesture, key]) => (
            <tr key={action}>
              <th scope="row">{action}</th>
              <td>{gesture}</td>
              <td>{key && <kbd>{key}</kbd>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form method="dialog">
        <button className="vp-btn vp-btn--primary">Close</button>
      </form>
    </dialog>
  );
}
