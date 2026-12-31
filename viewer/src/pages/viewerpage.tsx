import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { createViewer, parseLength, scaleFromKnownLength } from '../index';
import type { EnvironmentOptions, LengthUnit, ModelInfo, Pin, RendererBackend, Units, Vec3, Viewer } from '../index';
import { MODELS, MODELS_LIST } from '../data/models';
import { linkParams, putScene, sceneFrom, viewFrom, type EnvironmentName, type SceneSettings } from './viewer-link';
import {
  CopyLink, Dock, ErrorCard, HelpDialog, LoadingBar, LostCard, MeasureTab, ModelChip, ModelPicker, Notice, Panel, PinsTab, SceneTab,
  TourCard, pinTitle, type Entry, type PinItem, type Tab,
} from './viewer-parts';
import { countText, hintFor, scaleText, shortcutFor, sizeText, type Result, type Shortcut, type Tool } from './viewer-text';
import './viewer.css';

const BASE = import.meta.env.BASE_URL;
const STUDIO_HDR = `${BASE}hdr/studio_small_09_1k.hdr`;

const ENVIRONMENTS: Record<EnvironmentName, EnvironmentOptions> = {
  'Studio HDR': { hdrUrl: STUDIO_HDR },
  Studio: { preset: 'studio' },
  Outdoor: { preset: 'outdoor' },
  Room: { preset: 'room' },
  None: { preset: 'none' },
};

/** COLMAP keeps the first photo's camera frame, where +Y points down. */
const COLMAP_UP: Vec3 = [0, -1, 0];

/** Phones get the panel as a bottom sheet, closed at the start. */
const PHONE = '(max-width: 720px)';

const PANEL_BUTTON = '[aria-controls="vp-panel"]';

/** How long the first model waits for the lighting file, and for the backend when the address names no model. */
const PATIENCE_MS = 5000;

/** A backend that is off refuses at once. One that reconstructs on the same computer can take long to answer. */
const BACKEND_PATIENCE_MS = 20_000;

interface ApiModel {
  id: string | number;
  title: string | null;
  modelUrl: string;
}

/** The curators' uploads; null when the backend is not running or does not answer. */
async function fetchUploads(): Promise<Entry[] | null> {
  try {
    const response = await fetch('http://localhost:8000/api/models', { signal: AbortSignal.timeout(BACKEND_PATIENCE_MS) });
    if (!response.ok) return null;
    const models: ApiModel[] = await response.json();
    // Pipeline scans have no real size until calibrated with a known length.
    return models.map((model) => ({ id: String(model.id), title: model.title ?? 'Untitled', url: model.modelUrl, options: { unitScale: null } }));
  } catch (error) {
    console.warn('Could not fetch models from the backend, showing the samples only:', error);
    return null;
  }
}

/** Gives the viewer what is set in the Scene tab. `environment` only when it changed: it can take a download. */
function applyScene(viewer: Viewer, scene: SceneSettings, environment: EnvironmentOptions = {}): Promise<void> {
  viewer.setSection(scene.section === 'none' ? null : { axis: scene.section, position: scene.sectionPosition, flip: scene.sectionFlip });
  viewer.setLighting({
    exposure: scene.exposure,
    toneMapping: scene.toneMapping,
    keyLight: { intensity: scene.keyLight, color: scene.keyLightColor },
    groundShadow: { opacity: scene.groundShadow },
  });
  return viewer.setEnvironment({ ...environment, intensity: scene.environmentStrength, showBackground: scene.showBackground });
}

/** The viewer draws a pin with a title, even before one is typed. */
const enginePin = (pin: PinItem): Pin => ({
  id: pin.id,
  position: pin.position,
  normal: pin.normal,
  title: pinTitle(pin),
  text: pin.text.trim() || undefined,
});

export function ViewerPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLSelectElement>(null);
  const helpRef = useRef<HTMLDialogElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const lastId = useRef(0); // For result and pin ids: never reused.
  const wanted = useRef<Entry | null>(null); // The newest choice, also one made before the viewer was there.
  const [searchParams, setSearchParams] = useSearchParams();

  const [backend, setBackend] = useState<RendererBackend | null>(null);
  const [uploads, setUploads] = useState<Entry[]>([]);
  const [current, setCurrent] = useState<Entry | null>(null); // On screen.
  const [opening, setOpening] = useState<Entry | null>(null); // Being loaded, or failed to load.
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [units, setUnits] = useState<Units>({ scale: 1, unit: 'auto' });
  const [loading, setLoading] = useState<{ percent: number | null } | null>({ percent: null }); // From the start.
  const [error, setError] = useState<{ message: string; httpStatus?: number } | null>(null);
  const [lost, setLost] = useState(false); // The graphics card is gone.
  const [notice, setNotice] = useState('');
  const [tool, setTool] = useState<Tool>('move');
  const [clicks, setClicks] = useState(0); // Of the measurement in progress.
  const [turning, setTurning] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => !window.matchMedia(PHONE).matches);
  const [tab, setTab] = useState<Tab>('scene');
  const [dragging, setDragging] = useState(false);
  const [scene, setScene] = useState(() => sceneFrom(searchParams)); // A link brings its own light.
  const [results, setResults] = useState<Result[]>([]); // Newest first.
  const [knownMetres, setKnownMetres] = useState<number | null>(null); // The real length the scale came from.
  const [realLength, setRealLength] = useState('');
  const [realLengthError, setRealLengthError] = useState('');
  const [pins, setPins] = useState<PinItem[]>([]);
  const [selectedPin, setSelectedPin] = useState<string | null>(null);
  const [touring, setTouring] = useState(false); // The guided tour stands at the selected pin.

  // Uses refs and state setters only, so the first render's copy (in the effects below) is enough.
  function open(entry: Entry, message = '') {
    wanted.current = entry;
    setOpening(entry);
    const viewer = viewerRef.current;
    if (!viewer) return; // The start opens it, as soon as the viewer is there.
    setError(null);
    setNotice(message);
    setLoading({ percent: null });
    const url = entry.file ? URL.createObjectURL(entry.file) : entry.url;
    viewer
      .load(url, entry.options)
      .then(() => {
        setCurrent(entry);
        setOpening(null);
        if (entry.view) viewer.setView(entry.view);
      })
      // The "error" event has shown most failures by now; a load replaced by a newer one shows nothing.
      .catch((cause: Error) => {
        if (cause.name === 'AbortError') return;
        setError((shown) => shown ?? { message: cause.message });
        setLoading(null);
      })
      // A .glb carries its textures inside, so nothing needs the object URL once the load settled.
      .finally(() => entry.file && URL.revokeObjectURL(url));
  }

  async function openFile(file: File) {
    if (!/\.(glb|gltf|ply)$/i.test(file.name)) {
      setNotice(`“${file.name}” can't be opened. Use a .glb, .gltf or .ply file.`);
      return;
    }
    // The file itself tells its format: the pipeline writes a GLB under any name it is given. A PLY
    // comes from COLMAP, so it is turned the right way up. A dropped file's real size is unknown.
    const start = await file.slice(0, 3).text().catch(() => ''); // A folder has no text. The load reports it.
    const options = start === 'ply'
      ? { format: 'ply' as const, up: COLMAP_UP, unitScale: null }
      : { format: 'gltf' as const, unitScale: null };
    open({ id: '', title: file.name, url: '', options, file });
  }

  useEffect(() => {
    // StrictMode runs this effect twice in development, so each run cleans up after itself.
    let disposed = false;
    let viewer: Viewer | null = null;
    const stage = stageRef.current!;
    const requested = searchParams.get('model');

    async function start() {
      const fromApi = fetchUploads(); // The backend answers while the viewer starts.
      void fromApi.then((models) => setUploads(models ?? []));
      const created = await createViewer(stage, { forceWebGL: searchParams.has('webgl'), environment: { preset: 'none' } });
      if (disposed) {
        created.dispose(); // The page was left while the viewer was starting.
        return;
      }
      viewer = created;
      setBackend(created.backend);
      created.on('progress', ({ loaded, total }) =>
        setLoading((state) => state && { percent: total ? Math.round((loaded / total) * 100) : null }),
      );
      created.on('loaded', (loadedInfo) => {
        setInfo(loadedInfo);
        setUnits(created.units);
        setLoading(null);
        setError(null);
        // The viewer cleared its lines and scale. Its pins stay, but they belong to the old model.
        setResults([]);
        setKnownMetres(null);
        setRealLength('');
        setRealLengthError('');
        setPins([]);
        setSelectedPin(null);
        setTouring(false);
        created.setPins([]);
      });
      created.on('error', ({ code, message, httpStatus }) => {
        if (code === 'device-lost') return setLost(true);
        if (code !== 'load') return setNotice(message);
        setError({ message, httpStatus });
        setLoading(null);
      });
      created.on('pending', ({ points }) => setClicks(points));
      created.on('measure', ({ distance, surfaceDistance }) => {
        const id = ++lastId.current;
        setResults((list) => [{ id, kind: 'distance', length: distance, surface: surfaceDistance }, ...list]);
      });
      created.on('angle', ({ degrees }) => {
        const id = ++lastId.current;
        setResults((list) => [{ id, kind: 'angle', degrees }, ...list]);
      });
      created.on('height', ({ height, run, slope }) => {
        const id = ++lastId.current;
        setResults((list) => [{ id, kind: 'height', height, run, slope }, ...list]);
      });
      created.on('pin-place', ({ position, normal }) => {
        const pin: PinItem = { id: `pin-${++lastId.current}`, position, normal, title: '', text: '' };
        created.addPin(enginePin(pin));
        created.setActivePin(pin.id);
        // Naming comes after placing: the new pin's title field takes the typing.
        flushSync(() => {
          setPins((list) => [...list, pin]);
          setSelectedPin(pin.id);
          setTab('pins');
        });
        document.getElementById(`vp-pin-title-${pin.id}`)?.focus();
      });
      created.on('pin-click', ({ id }) => {
        setSelectedPin(id);
        setTab('pins');
        created.setActivePin(id);
        created.focusPin(id);
      });

      viewerRef.current = created; // From here on the page's controls work, also while the light downloads.
      if (wanted.current) open(wanted.current);

      // Light first, so the model does not show up dark. Without the file it still opens, late or not at all.
      let problem = '';
      const light = applyScene(created, scene, ENVIRONMENTS[scene.environment]).catch((cause: Error) => {
        problem = cause.message;
        setScene((now) => ({ ...now, environment: 'None' })); // What is on: choosing the file again tries again.
      });
      const patience = new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null));
      await Promise.race([light, patience]);
      const isRequested = (model: Entry) => model.id === requested;
      // The samples do not wait for the backend.
      const found = Object.values(MODELS).find(isRequested) ?? (await fromApi)?.find(isRequested);
      // The view in the address belongs to the model it names.
      const uploads = found ? null : await (requested ? fromApi : Promise.race([fromApi, patience]));
      const entry = found ? { ...found, view: viewFrom(searchParams) } : (uploads?.[0] ?? MODELS_LIST[0]);
      if (requested && !found) {
        const reason = uploads ? `No model called “${requested}”.` : 'The server with the uploads does not answer, so this model cannot be opened.';
        problem = `${reason} Showing ${entry.title}.`;
      }
      if (disposed) return;
      // The end-to-end tests drive the viewer through this handle: dev server or ?e2e only.
      if (import.meta.env.DEV || searchParams.has('e2e')) (window as { __viewer?: Viewer }).__viewer = created;
      if (!wanted.current) open(entry, problem); // Unless another model was chosen in the meantime.
    }

    start().catch((cause: unknown) => {
      setLoading(null);
      setNotice(`The 3D view could not start: ${cause instanceof Error ? cause.message : String(cause)}`);
    });
    return () => {
      disposed = true;
      viewer?.dispose();
      viewerRef.current = null;
      delete (window as { __viewer?: Viewer }).__viewer;
    };
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    // Without preventDefault on both events the browser opens a dropped file or link itself and
    // leaves the page, also when the drop misses the stage. Dragged text is left to the text fields,
    // the only inputs without a type.
    const hasFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
    const isForField = (event: DragEvent) =>
      !hasFile(event) && event.target instanceof Element && event.target.matches('textarea, input:enabled:not([type])');
    function onDragOver(event: DragEvent) {
      if (isForField(event)) return;
      event.preventDefault();
      setDragging(hasFile(event));
    }
    function onDragLeave(event: DragEvent) {
      if (event.relatedTarget === null) setDragging(false); // Left the window.
    }
    function onDrop(event: DragEvent) {
      if (isForField(event)) return;
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer?.files[0];
      if (file) void openFile(file);
    }
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  function chooseTool(next: Tool) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (next !== 'move') setTouring(false);
    // A click does one job: measuring and pin placing are never on together.
    viewer.enablePinPlacing(next === 'pin');
    if (next === 'move' || next === 'pin') viewer.enableMeasure(false);
    else viewer.enableMeasure(true, next);
    setTool(next);
    // The panel shows where the tool's results go.
    if (next === 'pin') setTab('pins');
    else if (next !== 'move') setTab('measure');
  }

  function run(action: Shortcut) {
    switch (action) {
      case 'fullscreen': {
        const request = document.fullscreenElement ? document.exitFullscreen() : rootRef.current!.requestFullscreen();
        return void request.catch(() => setNotice('Fullscreen is not available in this window.'));
      }
      case 'panel':
        // A panel that closes with the focus in it would take the focus along.
        if (document.activeElement?.closest('.vp-panel')) document.querySelector<HTMLElement>(PANEL_BUTTON)?.focus();
        return setPanelOpen(!panelOpen);
      case 'help':
        helpRef.current?.showModal();
        // The focus goes to Close at the very end, and a low window would show that end first.
        return helpRef.current?.scrollTo(0, 0);
    }
    const viewer = viewerRef.current;
    if (!viewer) return; // The rest needs the 3D view.
    switch (action) {
      case 'reset':
        return viewer.resetView();
      case 'turn':
        viewer.setAutoRotate(!turning);
        return setTurning(!turning);
      case 'escape':
        if (touring) return endTour();
        if (clicks > 0 && tool !== 'move' && tool !== 'pin') {
          // Off and on again drops the started measurement and keeps the finished ones.
          viewer.enableMeasure(false);
          viewer.enableMeasure(true, tool);
          return setClicks(0);
        }
        return chooseTool('move');
      default:
        return chooseTool(action);
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // The help dialog handles its own keys: Esc closes it and leaves the tool alone.
      if (helpRef.current?.open) return;
      const action = shortcutFor(event);
      if (!action) return;
      event.preventDefault(); // Also while a key is held down, or a list that has the focus would search with it.
      if (!event.repeat) run(action);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function pick(id: string) {
    const entry = [...uploads, ...MODELS_LIST].find((model) => model.id === id);
    if (!entry) return;
    setSearchParams((params) => {
      params.set('model', id);
      params.delete('camera'); // The view in a link belongs to the model it was made for.
      putScene(params, scene); // The light and the cut stay on screen, as they are now.
      return params;
    }, { replace: true });
    open(entry);
  }

  function chooseAnother() {
    flushSync(() => {
      setError(null); // On a phone the card would cover the picker.
      setPanelOpen(true);
      setTab('scene');
    });
    pickerRef.current?.focus();
  }

  function changeScene(change: Partial<SceneSettings>) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const next = { ...scene, ...change };
    setScene(next);
    applyScene(viewer, next, change.environment && ENVIRONMENTS[change.environment]).catch(() => {
      // Shown through the "error" event. The old light is still on, so the list goes back to it.
      setScene((now) => ({ ...now, environment: scene.environment }));
    });
  }

  async function copyLink() {
    const view = viewerRef.current?.getView();
    if (!view || !current?.id) return;
    const params = linkParams(current.id, view, scene);
    setNotice(''); // So a second "Link copied." is news again, on screen and for screen readers.
    try {
      await navigator.clipboard.writeText(`${location.origin}${location.pathname}?${params}`);
      setNotice('Link copied.');
    } catch {
      // Refused, or not offered at all: browsers have no clipboard for pages on plain http.
      setSearchParams(params, { replace: true });
      setNotice('This browser does not let the page copy. The link is in the address bar.');
    }
  }

  function changeUnit(unit: LengthUnit) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.setUnits({ unit });
    setUnits(viewer.units);
  }

  const lastDistance = results.find((result) => result.kind === 'distance');

  function applyRealLength() {
    const viewer = viewerRef.current;
    if (!viewer || !lastDistance) return;
    const text = realLength.trim();
    const metres = parseLength(text);
    if (metres === null) {
      setRealLengthError(`Could not read “${text}” as a length. Type one such as 30 cm, 450 mm or 1.2 m.`);
      return;
    }
    const scale = scaleFromKnownLength(lastDistance.length, metres);
    if (scale === null) {
      setRealLengthError('The last distance has no length: measure between two different points.');
      return;
    }
    viewer.setUnits({ scale });
    setUnits(viewer.units);
    setKnownMetres(metres);
    setRealLengthError('');
  }

  function clearMeasurements() {
    viewerRef.current?.clearMeasurements();
    setResults([]);
  }

  function goToPin(id: string) {
    setSelectedPin(id);
    viewerRef.current?.setActivePin(id);
    viewerRef.current?.focusPin(id);
  }

  function editPin(id: string, change: Partial<Pick<PinItem, 'title' | 'text'>>) {
    const pin = pins.find((item) => item.id === id);
    if (!pin) return;
    const next = { ...pin, ...change };
    setPins(pins.map((item) => (item.id === id ? next : item)));
    viewerRef.current?.addPin(enginePin(next)); // The same id replaces the pin in place.
  }

  function deletePin(id: string) {
    setPins(pins.filter((item) => item.id !== id));
    if (selectedPin === id) {
      setSelectedPin(null);
      setTouring(false);
    }
    viewerRef.current?.removePin(id);
  }

  function removeAllPins() {
    setPins([]);
    setSelectedPin(null);
    setTouring(false);
    viewerRef.current?.setPins([]);
  }

  function startTour() {
    chooseTool('move');
    if (turning) run('turn'); // The camera rests at each pin.
    if (window.matchMedia(PHONE).matches) setPanelOpen(false); // The sheet takes half of the height.
    setTouring(true);
    goToPin(pins[0].id);
  }

  function endTour() {
    const hadFocus = document.activeElement?.closest('.vp-tour');
    flushSync(() => setTouring(false));
    // The card and its buttons are gone, and the start button may be out of reach.
    if (hadFocus) document.querySelector<HTMLElement>(panelOpen && tab === 'pins' ? '#vp-start-tour' : PANEL_BUTTON)?.focus();
  }

  const shown = current ?? (loading || error ? opening : null); // Without a viewer nothing opens.
  const stop = touring ? pins.findIndex((pin) => pin.id === selectedPin) : -1;

  return (
    <div className="vp" ref={rootRef}>
      <div className="vp-stage" ref={stageRef} />
      <ModelChip
        title={shown?.title ?? (loading ? 'Loading…' : 'No model')}
        count={info && countText(info)}
        size={info && (units.scale !== null ? sizeText(info.size, units) : 'Size not set')}
        backend={backend}
      />
      <p className="vp-hint vp-glass" data-testid="hint" aria-live="polite">{hintFor(tool, clicks, scene.section !== 'none')}</p>
      {stop >= 0 && <TourCard pins={pins} stop={stop} onGo={goToPin} onEnd={endTour} />}
      <Notice text={notice} onDismiss={() => setNotice('')} />
      {loading && <LoadingBar percent={loading.percent} />}
      {lost && <LostCard />}
      {error && !lost && (
        <ErrorCard
          message={error.message}
          httpStatus={error.httpStatus}
          onRetry={() => opening && open(opening)}
          onChoose={chooseAnother}
        />
      )}
      {dragging && <div className="vp-drop">Drop a .glb, .gltf or .ply file to open it</div>}
      <Dock
        tool={tool}
        turning={turning}
        fullscreen={document.fullscreenEnabled ? fullscreen : null}
        panelOpen={panelOpen}
        onAction={run}
      />
      <Panel
        open={panelOpen}
        tab={tab}
        onTab={setTab}
        scene={
          <SceneTab
            model={
              <>
                <ModelPicker ref={pickerRef} current={opening ?? current} uploads={uploads} samples={MODELS_LIST} onPick={pick} />
                <CopyLink dropped={current?.file !== undefined} disabled={!current?.id} onCopy={copyLink} />
              </>
            }
            settings={scene}
            onChange={changeScene}
          />
        }
        measure={
          <MeasureTab
            results={results}
            units={units}
            onUnit={changeUnit}
            scaleLine={scaleText(units.scale, knownMetres)}
            canCalibrate={lastDistance !== undefined}
            realLength={realLength}
            onRealLength={setRealLength}
            realLengthError={realLengthError}
            onApply={applyRealLength}
            onClear={clearMeasurements}
          />
        }
        pins={
          <PinsTab
            pins={pins}
            selected={selectedPin}
            onTour={startTour}
            onGo={goToPin}
            onEdit={editPin}
            onDelete={deletePin}
            onRemoveAll={removeAllPins}
          />
        }
      />
      <HelpDialog ref={helpRef} />
    </div>
  );
}
