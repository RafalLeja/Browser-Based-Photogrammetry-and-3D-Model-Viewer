import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { createViewer } from '../index';
import type { ModelInfo, RendererBackend, Units, Vec3, Viewer } from '../index';
import { MODELS, MODELS_LIST } from '../data/models';
import { Dock, ErrorCard, HelpDialog, LoadingBar, ModelChip, ModelPicker, Notice, Panel, type Entry, type Tab } from './viewer-parts';
import { hintFor, shortcutFor, sizeText, type Shortcut, type Tool } from './viewer-text';
import './viewer.css';

const BASE = import.meta.env.BASE_URL;
const STUDIO_HDR = `${BASE}hdr/studio_small_09_1k.hdr`;

/** COLMAP keeps the first photo's camera frame, where +Y points down. */
const COLMAP_UP: Vec3 = [0, -1, 0];

/** Phones get the panel as a bottom sheet, closed at the start. */
const PHONE = '(max-width: 720px)';

interface ApiModel {
  id: string | number;
  title: string;
  modelUrl: string;
}

/** The curators' uploads; none when the backend is not running. */
async function fetchUploads(): Promise<Entry[]> {
  try {
    const response = await fetch('http://localhost:8000/api/models');
    if (!response.ok) return [];
    const models: ApiModel[] = await response.json();
    // Pipeline scans have no real size until calibrated with a known length.
    return models.map((model) => ({ id: String(model.id), title: model.title, url: model.modelUrl, options: { unitScale: null } }));
  } catch (error) {
    console.warn('Could not fetch models from the backend, showing the samples only:', error);
    return [];
  }
}

export function ViewerPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLSelectElement>(null);
  const helpRef = useRef<HTMLDialogElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  const [backend, setBackend] = useState<RendererBackend | null>(null);
  const [uploads, setUploads] = useState<Entry[]>([]);
  const [current, setCurrent] = useState<Entry | null>(null);
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [units, setUnits] = useState<Units>({ scale: 1, unit: 'auto' });
  const [loading, setLoading] = useState<{ percent: number | null } | null>(null);
  const [error, setError] = useState<{ message: string; httpStatus?: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [tool, setTool] = useState<Tool>('move');
  const [clicks, setClicks] = useState(0); // Of the measurement in progress.
  const [turning, setTurning] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => !window.matchMedia(PHONE).matches);
  const [tab, setTab] = useState<Tab>('scene');
  const [dragging, setDragging] = useState(false);

  // Uses refs and state setters only, so the first render's copy (in the effects below) is enough.
  function open(entry: Entry, message = '') {
    const viewer = viewerRef.current;
    if (!viewer) return;
    setCurrent(entry);
    setError(null);
    setNotice(message);
    setLoading({ percent: null });
    const url = entry.file ? URL.createObjectURL(entry.file) : entry.url;
    viewer
      .load(url, entry.options)
      // Failures arrive through the "error" event; a load replaced by a newer one shows nothing.
      .catch(() => {})
      // A .glb carries its textures inside, so nothing needs the object URL once the load settled.
      .finally(() => entry.file && URL.revokeObjectURL(url));
  }

  function openFile(file: File) {
    if (!/\.(glb|gltf|ply)$/i.test(file.name)) {
      setNotice(`“${file.name}” can't be opened. Use a .glb, .gltf or .ply file.`);
      return;
    }
    // A blob: URL has no extension, so the file name gives the format. A .ply comes from our
    // COLMAP pipeline, so it is turned the right way up. A dropped file's real size is unknown.
    const options = /\.ply$/i.test(file.name)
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
      const fromApi = await fetchUploads();
      const created = await createViewer(stage, {
        forceWebGL: searchParams.has('webgl'),
        environment: { hdrUrl: STUDIO_HDR, showBackground: false },
      });
      if (disposed) {
        created.dispose(); // The page was left while the viewer was starting.
        return;
      }
      viewer = viewerRef.current = created;
      // The end-to-end tests drive the viewer through this handle: dev server or ?e2e only.
      if (import.meta.env.DEV || searchParams.has('e2e')) (window as { __viewer?: Viewer }).__viewer = created;

      created.on('progress', ({ loaded, total }) =>
        setLoading((state) => state && { percent: total ? Math.round((loaded / total) * 100) : null }),
      );
      created.on('loaded', (loadedInfo) => {
        setInfo(loadedInfo);
        setUnits({ ...created.units });
        setLoading(null);
        setError(null);
      });
      created.on('error', ({ code, message, httpStatus }) => {
        if (code !== 'load') return setNotice(message);
        setError({ message, httpStatus });
        setLoading(null);
      });
      created.on('pending', ({ points }) => setClicks(points));

      setBackend(created.backend);
      setUploads(fromApi);
      const first = fromApi[0] ?? MODELS_LIST[0];
      const byId: Record<string, Entry> = { ...MODELS, ...Object.fromEntries(fromApi.map((model) => [model.id, model])) };
      const entry = requested === null ? undefined : byId[requested];
      open(entry ?? first, requested !== null && !entry ? `No model called “${requested}”. Showing ${first.title}.` : '');
    }

    start().catch((cause: unknown) =>
      setNotice(`The 3D view could not start: ${cause instanceof Error ? cause.message : String(cause)}`),
    );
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
    // Without preventDefault on both events the browser opens a dropped file itself and leaves
    // the page, also when the drop misses the stage.
    function onDragOver(event: DragEvent) {
      event.preventDefault();
      if (event.dataTransfer?.types.includes('Files')) setDragging(true);
    }
    function onDragLeave(event: DragEvent) {
      if (event.relatedTarget === null) setDragging(false); // Left the window.
    }
    function onDrop(event: DragEvent) {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer?.files[0];
      if (file) openFile(file);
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
    // A click does one job: measuring and pin placing are never on together.
    viewer.enablePinPlacing(next === 'pin');
    if (next === 'move' || next === 'pin') viewer.enableMeasure(false);
    else viewer.enableMeasure(true, next);
    setTool(next);
    setClicks(0);
  }

  function run(action: Shortcut) {
    const viewer = viewerRef.current;
    if (!viewer) return;
    switch (action) {
      case 'reset':
        return viewer.resetView();
      case 'turn':
        viewer.setAutoRotate(!turning);
        return setTurning(!turning);
      case 'fullscreen': {
        const request = document.fullscreenElement ? document.exitFullscreen() : rootRef.current!.requestFullscreen();
        return void request.catch(() => setNotice('Full screen is not available in this window.'));
      }
      case 'panel':
        return setPanelOpen(!panelOpen);
      case 'help':
        return helpRef.current?.showModal();
      case 'escape':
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
      if (event.repeat || helpRef.current?.open) return;
      const action = shortcutFor(event);
      if (!action) return;
      event.preventDefault();
      run(action);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function pick(id: string) {
    const entry = [...uploads, ...MODELS_LIST].find((model) => model.id === id);
    if (!entry) return;
    setSearchParams((params) => {
      params.set('model', id);
      return params;
    }, { replace: true });
    open(entry);
  }

  function chooseAnother() {
    flushSync(() => {
      setPanelOpen(true);
      setTab('scene');
    });
    pickerRef.current?.focus();
  }

  return (
    <div className="vp" ref={rootRef}>
      <div className="vp-stage" ref={stageRef} />
      <ModelChip
        title={current?.title ?? 'Loading…'}
        triangles={info?.triangles ?? null}
        size={info && units.scale !== null ? sizeText(info.size, units) : 'Size not set'}
        backend={backend}
      />
      <p className="vp-hint vp-glass" data-testid="hint" aria-live="polite">{hintFor(tool, clicks)}</p>
      <Notice text={notice} onDismiss={() => setNotice('')} />
      {loading && <LoadingBar percent={loading.percent} />}
      {error && (
        <ErrorCard
          message={error.message}
          httpStatus={error.httpStatus}
          onRetry={() => current && open(current)}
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
        scene={<ModelPicker ref={pickerRef} current={current} uploads={uploads} samples={MODELS_LIST} onPick={pick} />}
        measure={<p className="vp-empty">No measurements yet. Choose Distance, Angle or Height in the toolbar.</p>}
        pins={<p className="vp-empty">No pins yet. Choose Pin in the toolbar and click the model.</p>}
      />
      <HelpDialog ref={helpRef} />
    </div>
  );
}
