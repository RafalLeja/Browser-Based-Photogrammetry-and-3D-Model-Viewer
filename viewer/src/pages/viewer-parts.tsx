// The pieces of the viewer page that only show state and report clicks. The page owns the state.
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import type { CameraView, LengthUnit, LoadOptions, RendererBackend, ToneMappingName, Units, Vec3 } from '../index';
import {
  AngleIcon, CloseIcon, DistanceIcon, FullscreenIcon, HeightIcon, HelpIcon, MoveIcon, PanelIcon, PinIcon, ResetIcon,
  TrashIcon, TurnIcon,
} from './viewer-icons';
import { ENVIRONMENT_NAMES, SCENE_MAX, type EnvironmentName, type SceneSettings } from './viewer-link';
import { listName, loadProblem, resultText, type Result, type Shortcut, type Tool } from './viewer-text';

/** A model the page can open: from the samples, the backend, or a dropped file. */
export interface Entry {
  id: string;
  title: string;
  url: string;
  options?: LoadOptions;
  /** A dropped file; it gets a fresh object URL on every load, so Try again works. */
  file?: File;
  /** Where a link wants the camera; without it the model opens in its default view. */
  view?: CameraView;
}

export type Tab = 'scene' | 'measure' | 'pins';

/** `count` and `size` are null until a model is on screen. */
export function ModelChip(props: { title: string; count: string | null; size: string | null; backend: RendererBackend | null }) {
  const { title, count, size, backend } = props;
  return (
    <div className="vp-chip vp-glass" data-testid="model-chip" aria-live="polite">
      <strong className="vp-chip-title">{title}</strong>
      {count && <span className="vp-chip-count">{count}</span>}
      {size && <span className="vp-chip-size">{size}</span>}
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
      <p>{loadProblem(message)}</p>
      {httpStatus !== undefined && <p>HTTP {httpStatus}</p>}
      <div className="vp-error-actions">
        <button type="button" className="vp-btn vp-btn--primary" onClick={onRetry}>Try again</button>
        <button type="button" className="vp-btn" onClick={onChoose}>Choose another model</button>
        <Link to="/" className="vp-link">Back to the gallery</Link>
      </div>
    </div>
  );
}

/** three cannot draw again after the browser or the driver took the graphics card away. */
export function LostCard() {
  return (
    <div className="vp-error vp-glass" role="alert">
      <h2>The 3D view has stopped</h2>
      <p>The browser took the graphics card away from this page. Reload the page to go on.</p>
      <div className="vp-error-actions">
        <button type="button" className="vp-btn vp-btn--primary" onClick={() => location.reload()}>Reload the page</button>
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
  const options = (models: Entry[]) => models.map((model) => <option key={model.id} value={model.id}>{listName(model.title)}</option>);
  return (
    <div className="vp-field">
      <label htmlFor="vp-model">Model</label>
      <select id="vp-model" ref={ref} value={value} onChange={(event) => onPick(event.target.value)}>
        {/* A dropped file or a test model is not in the lists; it shows as the current choice. */}
        {!listed && <option value={value} disabled>{current ? 'Other file' : 'Choose a model'}</option>}
        {uploads.length > 0 && <optgroup label="Uploads">{options(uploads)}</optgroup>}
        <optgroup label="Samples">{options(samples)}</optgroup>
      </select>
    </div>
  );
}

/** `dropped`: a file from this computer is on screen, which nobody else could open. */
export function CopyLink({ dropped, disabled, onCopy }: { dropped: boolean; disabled: boolean; onCopy: () => void }) {
  return (
    <div className="vp-field">
      <button type="button" className="vp-btn" disabled={disabled} aria-describedby="vp-link-note" onClick={onCopy}>
        Copy link to this view
      </button>
      <p id="vp-link-note" className="vp-note">
        {dropped ? 'A dropped file is only on this computer, so it has no link.' : 'It opens the same view, light and cut.'}
      </p>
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
  ['Cancel a measurement, stop the tool, or end the tour', '', 'Esc'],
  ['Reset view', '', 'R'],
  ['Auto-turn', '', 'T'],
  ['Fullscreen', '', 'F'],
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

const TONE_MAPPINGS: [ToneMappingName, string][] = [
  ['neutral', 'Neutral'],
  ['aces', 'ACES filmic'],
  ['agx', 'AgX'],
  ['none', 'None'],
];

interface RangeProps {
  id: string;
  label: string;
  max: number;
  value: number;
  onChange: (value: number) => void;
}

function Range({ id, label, max, value, onChange }: RangeProps) {
  // On Android a finger that scrolls the panel moves the slider under it first. Then the browser cancels the press.
  const before = useRef(value);
  return (
    <div className="vp-field">
      <div className="vp-range-head">
        <label htmlFor={id}>{label}</label>
        {/* Not live: a screen reader reads the slider itself. */}
        <output id={`${id}-value`} htmlFor={id} aria-live="off">{value.toFixed(2)}</output>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={max}
        step={0.01}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerDown={() => { before.current = value; }}
        onPointerCancel={() => onChange(before.current)}
      />
    </div>
  );
}

/** Named after the way the cut goes when its slider moves up. */
const SECTIONS: [SceneSettings['section'], string][] = [
  ['none', 'None'],
  ['x', 'Left to right'],
  ['y', 'Bottom to top'],
  ['z', 'Back to front'],
];

export function SceneTab({ model, settings, onChange }: { model: ReactNode; settings: SceneSettings; onChange: (change: Partial<SceneSettings>) => void }) {
  // Only the HDR environment is a picture; the others are lighting without a backdrop.
  const hasBackground = settings.environment === 'Studio HDR';
  return (
    <div className="vp-stack">
      {model}
      <div className="vp-field">
        <label htmlFor="vp-section">Cross-section</label>
        <select id="vp-section" value={settings.section} onChange={(event) => onChange({ section: event.target.value as SceneSettings['section'] })}>
          {SECTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {settings.section !== 'none' && (
        <>
          <Range id="vp-section-position" label="Cut position" max={SCENE_MAX.sectionPosition} value={settings.sectionPosition} onChange={(sectionPosition) => onChange({ sectionPosition })} />
          <div className="vp-check">
            <input id="vp-section-flip" type="checkbox" checked={settings.sectionFlip} onChange={(event) => onChange({ sectionFlip: event.target.checked })} />
            <label htmlFor="vp-section-flip">Keep the other side</label>
          </div>
        </>
      )}
      <div className="vp-field">
        <label htmlFor="vp-environment">Environment</label>
        <select id="vp-environment" value={settings.environment} onChange={(event) => onChange({ environment: event.target.value as EnvironmentName })}>
          {ENVIRONMENT_NAMES.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      <div className="vp-check">
        <input
          id="vp-background"
          type="checkbox"
          checked={settings.showBackground}
          disabled={!hasBackground}
          aria-describedby={hasBackground ? undefined : 'vp-background-note'}
          onChange={(event) => onChange({ showBackground: event.target.checked })}
        />
        <label htmlFor="vp-background">Show background</label>
        {!hasBackground && <p id="vp-background-note" className="vp-note">Only Studio HDR has a background picture.</p>}
      </div>
      <Range id="vp-environment-strength" label="Environment strength" max={SCENE_MAX.environmentStrength} value={settings.environmentStrength} onChange={(environmentStrength) => onChange({ environmentStrength })} />
      <Range id="vp-exposure" label="Exposure" max={SCENE_MAX.exposure} value={settings.exposure} onChange={(exposure) => onChange({ exposure })} />
      <div className="vp-field">
        <label htmlFor="vp-tone">Tone mapping</label>
        <select id="vp-tone" value={settings.toneMapping} onChange={(event) => onChange({ toneMapping: event.target.value as ToneMappingName })}>
          {TONE_MAPPINGS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <Range id="vp-key" label="Key light strength" max={SCENE_MAX.keyLight} value={settings.keyLight} onChange={(keyLight) => onChange({ keyLight })} />
      <div className="vp-field vp-field--inline">
        <label htmlFor="vp-key-color">Key light colour</label>
        <input id="vp-key-color" type="color" value={settings.keyLightColor} onChange={(event) => onChange({ keyLightColor: event.target.value })} />
      </div>
      <Range id="vp-shadow" label="Ground shadow" max={SCENE_MAX.groundShadow} value={settings.groundShadow} onChange={(groundShadow) => onChange({ groundShadow })} />
    </div>
  );
}

const UNITS: [LengthUnit, string][] = [
  ['auto', 'Auto (mm, cm or m)'],
  ['mm', 'Millimetres'],
  ['cm', 'Centimetres'],
  ['m', 'Metres'],
];

interface MeasureTabProps {
  results: Result[];
  units: Units;
  onUnit: (unit: LengthUnit) => void;
  scaleLine: string;
  /** True once there is a distance to set the real size from. */
  canCalibrate: boolean;
  realLength: string;
  onRealLength: (text: string) => void;
  realLengthError: string;
  onApply: () => void;
  onClear: () => void;
}

export function MeasureTab(props: MeasureTabProps) {
  const { results, units, onUnit, scaleLine, canCalibrate, realLength, onRealLength, realLengthError, onApply, onClear } = props;
  const noScale = units.scale === null;
  return (
    <div className="vp-stack">
      <div className="vp-field">
        <label htmlFor="vp-unit">Show lengths in</label>
        <select
          id="vp-unit"
          value={units.unit}
          disabled={noScale}
          aria-describedby={noScale ? 'vp-unit-note' : undefined}
          onChange={(event) => onUnit(event.target.value as LengthUnit)}
        >
          {UNITS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {noScale && <p id="vp-unit-note" className="vp-note">Set the real size first</p>}
      </div>
      <div aria-live="polite">
        {results.length === 0 ? (
          <p className="vp-empty">No measurements yet. Choose Distance, Angle or Height in the toolbar.</p>
        ) : (
          <ol className="vp-results" aria-label="Measurements">
            {results.map((result) => <li key={result.id}>{resultText(result, units)}</li>)}
          </ol>
        )}
      </div>
      <form
        className="vp-card"
        onSubmit={(event) => {
          event.preventDefault();
          onApply();
        }}
      >
        <h3>Real size</h3>
        <p className="vp-note">{scaleLine}</p>
        <label htmlFor="vp-real-length">Real length of the last distance</label>
        <div className="vp-row">
          <input
            id="vp-real-length"
            placeholder="e.g. 30 cm"
            value={realLength}
            disabled={!canCalibrate}
            aria-invalid={realLengthError ? true : undefined}
            aria-describedby={realLengthError ? 'vp-real-length-error' : undefined}
            onChange={(event) => onRealLength(event.target.value)}
          />
          <button type="submit" className="vp-btn vp-btn--primary" disabled={!canCalibrate}>Apply</button>
        </div>
        {realLengthError && <p id="vp-real-length-error" className="vp-field-error" role="alert">{realLengthError}</p>}
      </form>
      <button type="button" className="vp-btn" disabled={results.length === 0} onClick={onClear}>Clear all</button>
    </div>
  );
}

/** A pin as the page keeps it: the title and note as typed. */
export interface PinItem {
  id: string;
  position: Vec3;
  normal: Vec3;
  title: string;
  text: string;
}

export const pinTitle = (pin: PinItem) => pin.title.trim() || 'Untitled pin';

interface PinsTabProps {
  pins: PinItem[];
  selected: string | null;
  onTour: () => void;
  onGo: (id: string) => void;
  onEdit: (id: string, change: Partial<Pick<PinItem, 'title' | 'text'>>) => void;
  onDelete: (id: string) => void;
  onRemoveAll: () => void;
}

export function PinsTab({ pins, selected, onTour, onGo, onEdit, onDelete, onRemoveAll }: PinsTabProps) {
  const listRef = useRef<HTMLOListElement>(null);
  // A pin clicked on the model can be far down the list.
  useEffect(() => {
    listRef.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  if (pins.length === 0) return <p className="vp-empty">No pins yet. Choose Pin in the toolbar and click the model.</p>;
  return (
    <div className="vp-stack">
      <button type="button" id="vp-start-tour" className="vp-btn vp-btn--primary" onClick={onTour}>Start tour</button>
      <ol className="vp-pin-list" aria-label="Pins" ref={listRef}>
        {pins.map((pin, index) => {
          const number = index + 1;
          return (
            <li key={pin.id} aria-current={pin.id === selected ? true : undefined}>
              <div className="vp-pin-head">
                <button type="button" className="vp-pin-go" aria-label={`Go to pin ${number}: ${pinTitle(pin)}`} onClick={() => onGo(pin.id)}>
                  <span className="vp-pin-number" aria-hidden="true">{number}</span>
                  <span className="vp-pin-title">{pinTitle(pin)}</span>
                </button>
                <button type="button" className="vp-icon-btn" aria-label={`Delete pin ${number}`} onClick={() => onDelete(pin.id)}>
                  <TrashIcon />
                </button>
              </div>
              <label className="vp-field">
                Title
                <input
                  id={`vp-pin-title-${pin.id}`}
                  aria-label={`Title of pin ${number}`}
                  placeholder="Untitled pin"
                  value={pin.title}
                  onChange={(event) => onEdit(pin.id, { title: event.target.value })}
                />
              </label>
              <label className="vp-field">
                Note
                <textarea
                  aria-label={`Note of pin ${number}`}
                  rows={2}
                  value={pin.text}
                  onChange={(event) => onEdit(pin.id, { text: event.target.value })}
                />
              </label>
            </li>
          );
        })}
      </ol>
      <button type="button" className="vp-btn" onClick={onRemoveAll}>Remove all pins</button>
    </div>
  );
}

interface TourCardProps {
  pins: PinItem[];
  /** The place in `pins` where the tour stands. */
  stop: number;
  onGo: (id: string) => void;
  onEnd: () => void;
}

/** The guided tour's text and buttons. The focus starts on Next, so Enter alone goes through the tour. */
export function TourCard({ pins, stop, onGo, onEnd }: TourCardProps) {
  const pin = pins[stop];
  const isLast = stop === pins.length - 1;
  return (
    <section className="vp-tour vp-glass" aria-label="Guided tour">
      <div id="vp-tour-text" className="vp-tour-text" aria-live="polite">
        {/* One text, not four: a browser that translates the page would keep the old number. */}
        <p className="vp-note">{`Pin ${stop + 1} of ${pins.length}`}</p>
        <h2>{pinTitle(pin)}</h2>
        {pin.text.trim() && <p>{pin.text}</p>}
      </div>
      <div className="vp-row">
        {/* Not `disabled`, which would drop the keyboard's focus on arriving at the first pin. */}
        <button type="button" className="vp-btn" aria-disabled={stop === 0} onClick={() => stop > 0 && onGo(pins[stop - 1].id)}>Previous</button>
        <button
          type="button"
          className="vp-btn vp-btn--primary"
          aria-describedby="vp-tour-text"
          autoFocus
          onClick={() => (isLast ? onEnd() : onGo(pins[stop + 1].id))}
        >
          {isLast ? 'Finish' : 'Next'}
        </button>
        <button type="button" className="vp-icon-btn" aria-label="End tour" onClick={onEnd}>
          <CloseIcon />
        </button>
      </div>
    </section>
  );
}
