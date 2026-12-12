// The object page: the 3D stage with its tool dock, and a side panel with the object's details,
// notes, measurements, lighting and inspection tools. It talks to the viewer only through its
// public API.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, type Annotation, type Photo, type SharedViewState } from '../api';
import { useAuth } from '../auth';
import { MEASURE_KINDS, azimuth, compassPoint, isViewState, measurementsToCsv, measurementsToDxf, measurementsToGeoJson, profileToCsv, profileToDxf } from '../index';
import type { ClipBoxOptions, EnvironmentOptions, InspectedPoint, LengthUnit, MeasureKind, Measurement, ModelInfo, Pin, PointShape, RenderMode, SectionAxis, Tool, Units, Vec3, Viewer, ViewState } from '../index';
import { Icon, type IconName } from '../components/icon';
import { ModelStage } from '../components/model-stage';
import { PhotoOverlay } from '../components/photo-overlay';
import type { SplatControls } from '../components/splat-stage';
import { ConfirmDialog, Dialog, EmptyState, ErrorState, useAsync, useDocumentTitle, useInterval, useToast } from '../components/ui';
import { escapeHtml, formatCount } from '../lib/format';
import { DEFAULT_LIGHT, lightDirection, sharedLight, type LightState } from '../lib/light';
import { citation } from '../lib/museum';
import { NO_ZOOM, zoomAbout, type PhotoZoom } from '../lib/photo-zoom';
import {
  EditObjectDialog,
  InspectPanel,
  LightPanel,
  MeasurePanel,
  NotesPanel,
  OverviewPanel,
  RENDER_MODES,
  type Backdrop,
  ViewPanel,
  CameraPathSection,
  PhotosSection,
  type CameraPath,
  WHOLE_BOX,
  DEFAULT_CAMERA,
  type CameraSettings,
  type DraftPin,
  type ExportFormat,
  type MeasureExport,
  type NoteFilter,
} from './object-panels';

const STUDIO_HDR = `${import.meta.env.BASE_URL}hdr/studio_small_09_1k.hdr`;
const TOUR_STEP_MS = 4500;
const SWEEP_MS = 9000;
type Tab = 'overview' | 'notes' | 'measure' | 'view' | 'light' | 'inspect';
// Spark and a WebGL renderer load only when a visitor turns the photoreal view on.
const SplatStage = lazy(() => import('../components/splat-stage'));

export function environmentOptions(light: LightState): EnvironmentOptions {
  if (light.environment === 'studio') return { hdrUrl: STUDIO_HDR, showBackground: light.background };
  return { preset: light.environment, showBackground: false };
}

export function applyLight(viewer: Viewer, light: LightState, previous: LightState | null): void {
  if (!previous || previous.environment !== light.environment || previous.background !== light.background) {
    viewer.setEnvironment(environmentOptions(light)).catch(() => undefined); // Failures surface as viewer errors.
  }
  viewer.setLighting({
    exposure: light.exposure,
    keyLight: { intensity: light.intensity, direction: lightDirection(light.azimuth, light.elevation) },
    groundShadow: { opacity: light.shadow },
  });
}

export function toPin(annotation: Annotation): Pin {
  return {
    id: String(annotation.id),
    position: annotation.position,
    normal: annotation.normal,
    title: annotation.title,
    text: annotation.text,
    kind: annotation.category,
  };
}

const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function DockButton(props: { icon: IconName; label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; shortcut?: string }) {
  const title = props.shortcut ? `${props.label} (${props.shortcut})` : props.label;
  return (
    <button
      type="button"
      className="dock-btn"
      aria-label={props.label}
      title={title}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} />
    </button>
  );
}

const SHORTCUTS: [string, string][] = [
  ['M', 'Measure a distance'],
  ['I', 'Inspect a point'],
  ['N', 'Add a note (curators)'],
  ['S', 'Section plane on or off'],
  ['B', 'Clip box on or off'],
  ['W A S D, Q E', 'Fly, after choosing Fly or Helicopter in the View panel'],
  ['D', 'Overall dimensions on or off'],
  ['1 – 5', 'Colour, clay, wireframe, normals, elevation'],
  ['R', 'Reset the view'],
  ['F', 'Full screen'],
  ['Arrow keys', 'Pan, with the 3D view focused'],
  ['Shift + arrows', 'Turn the model'],
  ['Esc', 'Stop the current tool'],
  ['← →, Esc', 'Previous or next photo, and back to the model, when looking through a photo'],
  ['?', 'This list'],
];

const UNIT_KEY = 'vitrine.lengthUnit';
const BACKDROP_KEY = 'vitrine.backdrop';
const BACKDROP_COLORS: Record<Backdrop, string | undefined> = { gradient: undefined, black: '#000000', grey: '#6e6e73', white: '#ffffff' };

function storedBackdrop(): Backdrop {
  try {
    const saved = localStorage.getItem(BACKDROP_KEY) as Backdrop | null;
    return saved && saved in BACKDROP_COLORS ? saved : 'gradient';
  } catch {
    return 'gradient';
  }
}

/** The camera path kept for this object in this browser, or an empty one. */
function storedPath(key: string): CameraPath {
  const empty: CameraPath = { views: [], seconds: 10, loop: false };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<CameraPath> | null;
    if (!saved || !Array.isArray(saved.views)) return empty;
    return { views: saved.views.filter(isViewState), seconds: Math.min(60, Math.max(2, Number(saved.seconds) || empty.seconds)), loop: Boolean(saved.loop) };
  } catch {
    return empty;
  }
}

/** The length unit a visitor chose last time, kept in this browser. */
function storedUnit(): LengthUnit {
  try {
    const value = localStorage.getItem(UNIT_KEY);
    return value === 'm' || value === 'cm' || value === 'mm' ? value : 'auto';
  } catch {
    return 'auto'; // Storage can be blocked; the default is fine.
  }
}

export function ViewerPage() {
  const { id } = useParams();
  const objectId = Number(id);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const curator = Boolean(user);

  const object = useAsync(() => api.object(objectId), [objectId, user?.id]);
  const annotations = useAsync(() => api.annotations(objectId), [objectId]);
  useDocumentTitle(object.data?.title ?? 'Object');

  const stageRef = useRef<HTMLDivElement>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [tool, setToolState] = useState<Tool>('orbit');
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [lengthUnit, setLengthUnit] = useState<LengthUnit>(storedUnit);
  const [measureKind, setMeasureKind] = useState<MeasureKind>('distance');
  const [measureProgress, setMeasureProgress] = useState(0);
  const [measureLabels, setMeasureLabels] = useState(true);
  const [inspected, setInspected] = useState<{ point: InspectedPoint | null; held: boolean } | null>(null);
  const [activePin, setActivePin] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftPin | null>(null);
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('all');
  const [light, setLight] = useState<LightState>(DEFAULT_LIGHT);
  const [sweeping, setSweeping] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [photoreal, setPhotoreal] = useState<{ view: ViewState | null } | null>(null);
  const splats = useRef<SplatControls | null>(null);
  const [renderMode, setRenderMode] = useState<RenderMode>('standard');
  const [dimensions, setDimensions] = useState(false);
  const [section, setSection] = useState({ enabled: false, axis: 'y' as SectionAxis, position: 0.5, flip: false });
  const [clipBox, setClipBox] = useState<Required<ClipBoxOptions>>(WHOLE_BOX);
  const [camera, setCamera] = useState<CameraSettings>(DEFAULT_CAMERA);
  const [gamepad, setGamepad] = useState(false);
  const [elevation, setElevation] = useState<[number, number]>([0, 1]);
  const [pointSize, setPointSize] = useState(1);
  const [pointShape, setPointShape] = useState<PointShape>('square');
  const [backdrop, setBackdrop] = useState<Backdrop>(storedBackdrop);
  const pathKey = `vitrine.cameraPath.${objectId}`;
  const [cameraPath, setCameraPath] = useState<CameraPath>(() => storedPath(pathKey));
  const showsPhotos = Boolean(object.data?.photo_count) && (curator || Boolean(object.data?.photos_public));
  const photos = useAsync(() => (showsPhotos ? api.photos(objectId) : Promise.resolve<Photo[]>([])), [objectId, showsPhotos]);
  const photoList = photos.data ?? [];
  const [photoMarkers, setPhotoMarkers] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  const [photoOpacity, setPhotoOpacity] = useState(1);
  const [photoZoom, setPhotoZoom] = useState<PhotoZoom>(NO_ZOOM);
  const photo = photoIndex === null ? null : (photoList[photoIndex] ?? null);
  const [dialog, setDialog] = useState<'share' | 'cite' | 'edit' | 'shortcuts' | null>(null);
  const [shareLink, setShareLink] = useState<{ url: string; embed: string } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'object' } | { kind: 'note'; id: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [tourIndex, setTourIndex] = useState<number | null>(null);
  // The stage starts with the default environment, so only a change needs a new one.
  const appliedLight = useRef<LightState | null>(DEFAULT_LIGHT);
  const coverAttempted = useRef(false);

  const pins = useMemo(() => {
    const list = (annotations.data ?? []).filter((a) => noteFilter === 'all' || a.category === noteFilter).map(toPin);
    if (draft) list.push({ id: 'draft', position: draft.position, normal: draft.normal, title: 'New note' });
    return list;
  }, [annotations.data, draft, noteFilter]);

  // ----- viewer wiring -----

  useEffect(() => {
    if (!viewer) return;
    const offs = [
      viewer.on('measurements-change', ({ measurements: list }) => setMeasurements(list)),
      viewer.on('measure-progress', ({ points }) => setMeasureProgress(points)),
      viewer.on('inspect', setInspected),
      viewer.on('tool-change', ({ tool: next }) => setToolState(next)),
      viewer.on('pin-click', ({ id: pinId }) => {
        if (pinId === 'draft') return;
        setActivePin(pinId);
        setTab('notes');
        viewer.focusPin(pinId);
      }),
      viewer.on('pin-place', ({ position, normal }) => {
        setDraft({ position, normal });
        setTab('notes');
        viewer.setTool('orbit');
      }),
      viewer.on('photo-pick', ({ index }) => setPhotoIndex(index)),
    ];
    return () => offs.forEach((off) => off());
  }, [viewer]);

  useEffect(() => {
    if (viewer && info) viewer.setPins(pins);
  }, [viewer, info, pins]);

  useEffect(() => {
    if (!viewer) return;
    applyLight(viewer, light, appliedLight.current);
    appliedLight.current = light;
  }, [viewer, light]);

  useEffect(() => {
    if (viewer && info) viewer.setSection(section);
  }, [viewer, info, section]);

  useEffect(() => {
    if (viewer && info) viewer.setClipBox(clipBox);
  }, [viewer, info, clipBox]);

  useEffect(() => {
    viewer?.setElevationRange(...elevation);
  }, [viewer, info, elevation]);

  useEffect(() => {
    viewer?.setPointSize(pointSize);
  }, [viewer, info, pointSize]);

  useEffect(() => {
    viewer?.setPointShape(pointShape);
  }, [viewer, info, pointShape]);

  useEffect(() => {
    try {
      localStorage.setItem(BACKDROP_KEY, backdrop);
    } catch {
      // Not kept in this browser.
    }
  }, [backdrop]);

  useEffect(() => {
    if (!viewer) return;
    viewer.setProjection(camera.projection);
    viewer.setFov(camera.fov);
    viewer.setNavigation(camera.navigation);
    viewer.setFlySpeed(2 ** camera.speed);
    viewer.setViewLocked(camera.locked);
  }, [viewer, camera]);

  useEffect(() => {
    const check = () => setGamepad(Boolean(navigator.getGamepads?.().some((pad) => pad?.connected)));
    window.addEventListener('gamepadconnected', check);
    window.addEventListener('gamepaddisconnected', check);
    return () => {
      window.removeEventListener('gamepadconnected', check);
      window.removeEventListener('gamepaddisconnected', check);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(pathKey, JSON.stringify(cameraPath));
    } catch {
      // Not kept in this browser; it still works until the page closes.
    }
  }, [pathKey, cameraPath]);

  // The address bar keeps the camera (?camera=…), so a copied link opens the same view.
  useEffect(() => {
    if (!viewer) return;
    let timer = 0;
    const off = viewer.on('view-change', (view) => {
      // Debounced: browsers stop honouring replaceState called many times a second.
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const url = new URL(window.location.href);
        url.searchParams.set('camera', [...view.position, ...view.target].map((v) => Number(v.toPrecision(5))).join(','));
        window.history.replaceState(window.history.state, '', url); // not navigate(): no re-render per camera move
      }, 300);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [viewer]);
  const openingCamera = useRef(params.get('camera'));
  useEffect(() => {
    const numbers = openingCamera.current?.split(',').map(Number);
    if (!viewer || !info || params.get('view') || numbers?.length !== 6) return; // a shared view wins
    viewer.setView({ position: [numbers[0], numbers[1], numbers[2]], target: [numbers[3], numbers[4], numbers[5]] }, { animate: false });
    openingCamera.current = null;
  }, [viewer, info, params]);

  const toggleClipBox = () => {
    if (!clipBox.enabled) setTab('inspect');
    setClipBox((box) => ({ ...box, enabled: !box.enabled }));
  };

  useEffect(() => {
    viewer?.setActivePin(activePin);
  }, [viewer, activePin]);

  useEffect(() => {
    if (viewer && info) viewer.setPhotoMarkers(photoMarkers ? (photos.data ?? null) : null);
  }, [viewer, info, photoMarkers, photos.data]);

  useEffect(() => {
    if (!viewer || !info) return;
    viewer.showPhoto(photo);
    setPhotoZoom(NO_ZOOM);
  }, [viewer, info, photo]);

  useEffect(() => {
    if (viewer && info) viewer.setRenderMode(renderMode);
  }, [viewer, info, renderMode]);

  useEffect(() => {
    if (viewer && info) viewer.setDimensions(dimensions);
  }, [viewer, info, dimensions]);

  // A visitor opening a published object counts as a visit (the server ignores curators and repeats).
  const ready = object.data?.status === 'ready';
  useEffect(() => {
    if (ready) api.visit(objectId).catch(() => undefined);
  }, [ready, objectId]);

  // A shared link (?view=…) restores the camera and lighting once the model is in place.
  const viewId = params.get('view');
  useEffect(() => {
    if (!viewer || !info || !viewId) return;
    let current = true;
    api.view(viewId).then(
      ({ state }) => {
        if (!current) return;
        viewer.setView({ position: state.position, target: state.target }, { animate: false });
        setLight((l) => sharedLight(state, l));
      },
      () => toast('That shared view no longer exists.', 'alert'),
    );
    return () => {
      current = false;
    };
  }, [viewer, info, viewId, toast]);

  // The first time a curator opens an object without a cover, the opening view becomes its cover,
  // and one turn from that view becomes the turntable its card plays in the collection.
  const hasCover = Boolean(object.data?.thumbnail_url);
  const hasTurntable = Boolean(object.data?.turntable_url);
  const setObjectData = object.setData;
  useEffect(() => {
    if (!viewer || !info || !curator || (hasCover && hasTurntable) || coverAttempted.current) return;
    const timer = setTimeout(async () => {
      coverAttempted.current = true;
      try {
        if (!hasCover) setObjectData(await api.setThumbnail(objectId, await viewer.screenshot({ maxSize: 1200, fit: 'subject' })));
        if (!hasTurntable) setObjectData(await api.setTurntable(objectId, await viewer.turntable()));
      } catch {
        // Both are cosmetic: the curator can set a cover by hand, and a card without a turntable keeps still.
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [viewer, info, curator, hasCover, hasTurntable, objectId, setObjectData]);

  // Raking light sweep: the light circles the object once, like a conservator moving a lamp.
  useEffect(() => {
    if (!sweeping) return;
    const start = performance.now();
    const from = light.azimuth;
    if (prefersReducedMotion()) {
      let step = 0;
      const timer = setInterval(() => {
        step++;
        setLight((l) => ({ ...l, azimuth: (from + step * 45) % 360 }));
        if (step >= 8) setSweeping(false);
      }, 900);
      return () => clearInterval(timer);
    }
    let frame = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / SWEEP_MS);
      setLight((l) => ({ ...l, azimuth: Math.round(from + t * 360) % 360 }));
      if (t < 1) frame = requestAnimationFrame(tick);
      else setSweeping(false);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- starts from the azimuth at the moment the sweep begins
  }, [sweeping]);

  const setTool = useCallback(
    (next: Tool) => {
      viewer?.setTool(next);
      setToolState(next);
      if (next === 'measure') setTab('measure');
      if (next === 'annotate') setTab('notes');
      if (next === 'inspect') setTab('inspect');
      setInspected(null);
    },
    [viewer],
  );

  // ----- guided tour -----

  const noteCount = annotations.data?.length ?? 0;
  useInterval(
    () => {
      if (tourIndex === null || !annotations.data || !viewer) return;
      const next = tourIndex + 1;
      if (next >= annotations.data.length) {
        setTourIndex(null);
        return;
      }
      setTourIndex(next);
    },
    tourIndex === null ? null : TOUR_STEP_MS,
  );
  useEffect(() => {
    if (tourIndex === null || !annotations.data || !viewer) return;
    const note = annotations.data[tourIndex];
    if (!note) {
      setTourIndex(null); // A note was deleted during the tour; reading past the end blanked the page.
      return;
    }
    const pinId = String(note.id);
    setNoteFilter('all');
    setActivePin(pinId);
    viewer.focusPin(pinId);
  }, [tourIndex, annotations.data, viewer]);

  // ----- keyboard shortcuts -----

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest('input, textarea, select, [contenteditable], dialog')) return;
      const key = event.key.toLowerCase();
      if (photo && ['escape', 'arrowleft', 'arrowright'].includes(key)) {
        const step = key === 'arrowright' ? 1 : -1;
        setPhotoIndex((index) => (key === 'escape' || index === null ? null : (index + step + photoList.length) % photoList.length));
        event.preventDefault();
        return;
      }
      if (photoreal && ['m', 'n', 'i', 's', 'b', 'd', '1', '2', '3', '4', '5'].includes(key)) return; // tools of the mesh view
      if ((camera.navigation === 'fly' || camera.navigation === 'helicopter') && ['w', 'a', 's', 'd', 'q', 'e'].includes(key)) return; // flying
      if (key === 'm') setTool(tool === 'measure' ? 'orbit' : 'measure');
      else if (key === 'i') setTool(tool === 'inspect' ? 'orbit' : 'inspect');
      else if (key === 'n' && curator) setTool(tool === 'annotate' ? 'orbit' : 'annotate');
      else if (key === 'r') resetView();
      else if (key === 'f') toggleFullscreen();
      else if (key === 's') setSection((s) => ({ ...s, enabled: !s.enabled }));
      else if (key === 'b') toggleClipBox();
      else if (key === 'd') setDimensions((on) => !on);
      else if (key === '?') setDialog('shortcuts');
      else if (['1', '2', '3', '4', '5'].includes(key)) setRenderMode(RENDER_MODES[Number(key) - 1].mode);
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** Switches between the mesh and the Gaussian splats, keeping the camera where it is. */
  function togglePhotoreal() {
    if (photoreal) {
      const view = splats.current?.getView();
      if (view) viewer?.setView(view, { animate: false });
      setPhotoreal(null);
      return;
    }
    // The mesh's tools would float over the splats without acting on them.
    setPhotoIndex(null);
    setTool('orbit');
    setSection((s) => ({ ...s, enabled: false }));
    setDimensions(false);
    setPhotoreal({ view: viewer?.getView() ?? null });
  }

  function resetView() {
    if (photo) setPhotoIndex(null);
    else if (photoreal) splats.current?.reset();
    else viewer?.resetView();
  }

  function zoom(factor: number) {
    const box = stageRef.current?.getBoundingClientRect();
    if (photo && box) setPhotoZoom((z) => zoomAbout(z, 1 / factor, box.width / 2, box.height / 2, box.width, box.height));
    else if (photoreal) splats.current?.zoom(factor);
    else viewer?.zoom(factor);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  }

  // ----- actions -----

  function save(blob: Blob, extension: string) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${(object.data?.title ?? 'model').replace(/[^\w-]+/g, '-').toLowerCase()}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  useEffect(() => {
    viewer?.setMeasureKind(measureKind);
  }, [viewer, measureKind]);
  useEffect(() => {
    viewer?.setMeasurementLabels(measureLabels);
  }, [viewer, measureLabels]);

  /** Saves the measurements as a file, in metres when the real size is known. */
  function exportMeasurements(format: MeasureExport) {
    const units: Units = { scale: object.data?.unit_scale ?? null, unit: lengthUnit };
    const [text, type] =
      format === 'csv'
        ? [measurementsToCsv(measurements, units), 'text/csv']
        : format === 'dxf'
          ? [measurementsToDxf(measurements, units), 'image/vnd.dxf']
          : [measurementsToGeoJson(measurements, units), 'application/geo+json'];
    save(new Blob([text], { type }), format);
  }

  /** The cross-section under each profile line, worked out again only when the measurements change. */
  const profiles = useMemo(
    () => Object.fromEntries(measurements.filter((m) => m.kind === 'profile' && viewer).map((m) => [m.id, viewer!.sectionProfile(m.world[0], m.world[1])])),
    [viewer, measurements],
  );

  function exportProfile(id: string, format: 'csv' | 'dxf') {
    const units: Units = { scale: object.data?.unit_scale ?? null, unit: lengthUnit };
    const segments = profiles[id] ?? [];
    save(new Blob([format === 'csv' ? profileToCsv(segments, units) : profileToDxf(segments, units)], { type: format === 'csv' ? 'text/csv' : 'image/vnd.dxf' }), format);
  }

  /** Saves metres per model unit, with the overall dimensions it gives; null forgets both. */
  async function saveScale(scale: number | null) {
    const size = info?.size;
    const dimensions = scale && size ? (size.map((v) => Math.round(v * scale * 10000) / 10) as Vec3) : null;
    object.setData(await api.updateObject(objectId, { unit_scale: scale, dimensions_mm: dimensions }));
    toast(scale ? 'Real size saved: measurements now read in real units' : 'Real size forgotten', 'check');
  }

  async function saveImage() {
    if (!viewer) return;
    save(await viewer.screenshot({ type: 'image/png', background: BACKDROP_COLORS[backdrop] }), 'png');
  }

  async function exportModel(format: ExportFormat) {
    if (!viewer || !object.data) return;
    setExporting(format);
    try {
      // In real units when the size is known: millimetres for 3D printers (STL), metres for OBJ.
      const metres = object.data.unit_scale;
      const scale = metres ? (format === 'stl' ? metres * 1000 : metres) : 1;
      save(await viewer.exportModel(format, { scale }), format);
    } catch (err) {
      toast(err instanceof Error ? err.message.replace('[viewer] ', '') : 'Export failed', 'alert');
    } finally {
      setExporting(null);
    }
  }

  async function setCover() {
    if (!viewer) return;
    try {
      const updated = await api.setThumbnail(objectId, await viewer.screenshot({ maxSize: 1200, fit: 'subject' }));
      object.setData(updated);
      toast('Cover image updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not set the cover', 'alert');
    }
  }

  async function openShare() {
    if (!viewer) return;
    setDialog('share');
    setShareLink(null);
    const state: SharedViewState = {
      ...viewer.getView(),
      environment: light.environment,
      exposure: light.exposure,
      light_intensity: light.intensity,
      light_direction: lightDirection(light.azimuth, light.elevation),
      background: light.background,
    };
    try {
      const view = await api.createView(objectId, state);
      const origin = location.origin;
      setShareLink({
        url: `${origin}/objects/${objectId}?view=${view.id}`,
        embed: `<iframe src="${origin}/embed/${objectId}?view=${view.id}" title="${escapeHtml(object.data?.title ?? '3D model')}" width="800" height="600" style="border:0;border-radius:12px" allow="fullscreen" loading="lazy"></iframe>`,
      });
    } catch (err) {
      setDialog(null);
      toast(err instanceof Error ? err.message : 'Could not create the link', 'alert');
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast('Copy is blocked here; select the text instead.', 'alert');
    }
  }

  async function deleteConfirmed() {
    if (!confirm) return;
    setBusy(true);
    try {
      if (confirm.kind === 'object') {
        await api.deleteObject(objectId);
        toast('Object deleted');
        navigate('/collection');
      } else {
        await api.deleteAnnotation(confirm.id);
        annotations.setData((list) => (list ?? []).filter((a) => a.id !== confirm.id));
        if (activePin === String(confirm.id)) setActivePin(null);
        toast('Note deleted');
      }
      setConfirm(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'alert');
    } finally {
      setBusy(false);
    }
  }

  // ----- render -----

  if (object.error) {
    return (
      <div className="page container">
        {(object.error as { status?: number }).status === 404 ? (
          <EmptyState icon="search" title="Object not found" action={<Link to="/collection" className="btn">Back to the collection</Link>}>
            It may have been removed, or it is not published yet.
          </EmptyState>
        ) : (
          <ErrorState error={object.error} onRetry={object.reload} />
        )}
      </div>
    );
  }

  const data = object.data;
  const units: Units = { scale: data?.unit_scale ?? null, unit: lengthUnit };
  const hint =
    tool === 'measure'
      ? `${MEASURE_KINDS.find((k) => k.value === measureKind)?.hint ?? ''} · Esc to stop`
      : tool === 'annotate'
        ? 'Click the surface to place a note · Esc to stop'
        : tool === 'inspect'
          ? 'Point at the surface to read it · click holds the point · Esc to stop'
          : null;
  const cite = data ? citation(data, `${location.origin}/objects/${data.id}`) : null;

  return (
    <div className="object-layout">
      <section
        className="stage"
        ref={stageRef}
        aria-label="3D view"
        data-backdrop={backdrop}
        data-photo={photo ? '' : undefined}
        style={photo ? ({ '--photo-x': `${photoZoom.x}px`, '--photo-y': `${photoZoom.y}px`, '--photo-scale': photoZoom.scale } as CSSProperties) : undefined}
      >
        {data && data.model_url ? (
          <ModelStage
            url={data.model_url}
            format={data.model_format}
            up={data.up}
            unitScale={units.scale}
            unit={lengthUnit}
            label={data.alt_text ? `3D view of ${data.title}: ${data.alt_text}` : `3D view of ${data.title}`}
            environment={environmentOptions(DEFAULT_LIGHT)}
            autoRotate={autoRotate}
            onViewer={setViewer}
            onLoaded={setInfo}
          />
        ) : data ? (
          <div className="stage-loading">
            <p>This object has no model yet.</p>
            {data.job_id ? (
              <Link to={`/jobs/${data.job_id}`} className="btn btn-sm">
                View reconstruction
              </Link>
            ) : null}
          </div>
        ) : (
          <div className="stage-loading">
            <div className="ring" data-indeterminate />
          </div>
        )}

        {photoreal && data?.splat_url ? (
          <Suspense fallback={null}>
            <SplatStage
              url={data.splat_url}
              label={`Photoreal 3D view of ${data.title}`}
              view={photoreal.view}
              autoRotate={autoRotate}
              onReady={(controls) => (splats.current = controls)}
            />
          </Suspense>
        ) : null}

        <div className="stage-top">
          <Link to="/collection" className="glass glass-pill">
            <Icon name="chevronLeft" /> Collection
          </Link>
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            {data?.is_demo ? <span className="glass glass-pill">Demo reconstruction</span> : null}
            {data?.splat_url ? (
              <button
                type="button"
                className="glass glass-pill"
                aria-pressed={Boolean(photoreal)}
                onClick={togglePhotoreal}
                title="Photoreal view: Gaussian splats show the object as the camera saw it. Measuring and notes work on the mesh."
              >
                <Icon name="sparkles" /> <span className="pill-label">Photoreal</span>
              </button>
            ) : null}
            {viewer && info && !photoreal ? (
              <span className="glass glass-pill stage-chip" title="Graphics backend and triangle count">
                <Icon name="chip" /> {viewer.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'} · {formatCount(info.triangles)} △
              </span>
            ) : null}
            {data?.model_url ? (
              <>
                <Link to={`/compare?a=${objectId}`} className="glass glass-pill" title="Compare with another object">
                  <Icon name="columns" /> <span className="pill-label">Compare</span>
                </Link>
                <Link to={`/kiosk?ids=${objectId}`} className="glass glass-pill" title="Present full screen, for a gallery screen or a lecture">
                  <Icon name="monitor" /> <span className="pill-label">Present</span>
                </Link>
              </>
            ) : null}
          </div>
        </div>

        {photo && photoIndex !== null ? (
          <PhotoOverlay
            photo={photo}
            index={photoIndex}
            count={photoList.length}
            opacity={photoOpacity}
            stage={stageRef}
            onIndex={setPhotoIndex}
            onOpacity={setPhotoOpacity}
            onZoom={setPhotoZoom}
            onClose={() => setPhotoIndex(null)}
          />
        ) : null}

        {viewer && info && !photoreal ? <Compass viewer={viewer} /> : null}

        {hint ? (
          <div className="glass glass-pill stage-hint" role="status">
            {hint}
          </div>
        ) : null}

        {section.enabled ? (
          <div className="glass section-panel" role="group" aria-label="Section plane">
            <div className="row row-between">
              <strong>Section</strong>
              <div className="segmented" role="group" aria-label="Axis">
                {(['x', 'y', 'z'] as SectionAxis[]).map((axis) => (
                  <button key={axis} type="button" aria-pressed={section.axis === axis} onClick={() => setSection((s) => ({ ...s, axis }))}>
                    {axis.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <label className="visually-hidden" htmlFor="section-position">
              Cut position
            </label>
            <input
              id="section-position"
              className="range"
              type="range"
              min={0}
              max={1}
              step={0.005}
              value={section.position}
              onChange={(event) => setSection((s) => ({ ...s, position: Number(event.target.value) }))}
            />
            <label className="switch" style={{ fontSize: 13 }}>
              <input type="checkbox" checked={section.flip} onChange={(event) => setSection((s) => ({ ...s, flip: event.target.checked }))} />
              Keep the other side
            </label>
          </div>
        ) : null}

        <div className="glass dock" role="toolbar" aria-label="Viewer tools">
          <DockButton icon="orbit" label="Orbit" pressed={tool === 'orbit'} onClick={() => setTool('orbit')} disabled={!info} />
          <DockButton icon="ruler" label="Measure" shortcut="M" pressed={tool === 'measure'} onClick={() => setTool(tool === 'measure' ? 'orbit' : 'measure')} disabled={!info || Boolean(photoreal)} />
          <DockButton icon="scan" label="Inspect a point" shortcut="I" pressed={tool === 'inspect'} onClick={() => setTool(tool === 'inspect' ? 'orbit' : 'inspect')} disabled={!info || Boolean(photoreal)} />
          {curator ? (
            <DockButton icon="pin" label="Add note" shortcut="N" pressed={tool === 'annotate'} onClick={() => setTool(tool === 'annotate' ? 'orbit' : 'annotate')} disabled={!info || Boolean(photoreal)} />
          ) : null}
          <DockButton icon="section" label="Section" shortcut="S" pressed={section.enabled} onClick={() => setSection((s) => ({ ...s, enabled: !s.enabled }))} disabled={!info || Boolean(photoreal)} />
          <DockButton icon="crop" label="Clip box" shortcut="B" pressed={clipBox.enabled} onClick={toggleClipBox} disabled={!info || Boolean(photoreal)} />
          <DockButton icon="box" label="Dimensions" shortcut="D" pressed={dimensions} onClick={() => setDimensions((on) => !on)} disabled={!info || Boolean(photoreal)} />
          <span className="dock-divider" />
          <DockButton icon="reset" label="Reset view" shortcut="R" onClick={resetView} disabled={!info} />
          <DockButton icon="plus" label="Zoom in" onClick={() => zoom(0.8)} disabled={!info} />
          <DockButton icon="minus" label="Zoom out" onClick={() => zoom(1.25)} disabled={!info} />
          <DockButton icon={autoRotate ? 'pause' : 'play'} label={autoRotate ? 'Stop turning' : 'Turn slowly'} pressed={autoRotate} onClick={() => setAutoRotate((v) => !v)} disabled={!info} />
          <span className="dock-divider" />
          <DockButton icon="camera" label="Save image" onClick={() => void saveImage()} disabled={!info || Boolean(photoreal)} />
          <DockButton icon="share" label="Share this view" onClick={() => void openShare()} disabled={!info || Boolean(photoreal)} />
          <DockButton icon="maximize" label="Full screen" shortcut="F" onClick={toggleFullscreen} />
          <DockButton icon="keyboard" label="Keyboard shortcuts" shortcut="?" onClick={() => setDialog('shortcuts')} />
        </div>
      </section>

      <aside className="panel" aria-label="Object details">
        <div className="panel-head">
          {data ? (
            <>
              {data.record.accession_number ? <p className="eyebrow panel-eyebrow">{data.record.accession_number}</p> : null}
              <h1 className="panel-title">{data.title}</h1>
            </>
          ) : (
            <div className="skeleton" style={{ height: 32, width: '70%' }} />
          )}
        </div>
        <div className="tabs" role="tablist" aria-label="Panels">
          {(
            [
              ['overview', 'Overview', null],
              ['notes', 'Notes', noteCount],
              ['measure', 'Measure', measurements.length || null],
              ['view', 'View', null],
              ['light', 'Light', null],
              ['inspect', 'Inspect', null],
            ] as [Tab, string, number | null][]
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`tab-${key}`}
              className="tab"
              aria-selected={tab === key}
              aria-controls={`panel-${key}`}
              onClick={() => setTab(key)}
            >
              {label}
              {count ? <span className="count">{count}</span> : null}
            </button>
          ))}
        </div>
        <div className="panel-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {!data ? (
            <div className="skeleton" style={{ height: 120 }} />
          ) : tab === 'overview' ? (
            <OverviewPanel
              object={data}
              info={info}
              curator={curator}
              exporting={exporting}
              onEdit={() => setDialog('edit')}
              onCover={() => void setCover()}
              onDelete={() => setConfirm({ kind: 'object' })}
              onCite={() => setDialog('cite')}
              onExport={(format) => void exportModel(format)}
            />
          ) : tab === 'notes' ? (
            <NotesPanel
              annotations={annotations.data ?? []}
              activeId={activePin}
              curator={curator}
              placing={tool === 'annotate'}
              draft={draft}
              touring={tourIndex !== null}
              filter={noteFilter}
              onFilter={setNoteFilter}
              onSelect={(pinId) => {
                setTourIndex(null);
                setActivePin(pinId);
                viewer?.focusPin(pinId);
              }}
              onStartPlacing={() => setTool('annotate')}
              onSaveDraft={async (note) => {
                if (!draft) return;
                const created = await api.createAnnotation(objectId, { ...draft, ...note });
                annotations.setData((list) => [...(list ?? []), created]);
                setDraft(null);
                setNoteFilter((filter) => (filter === 'all' || filter === created.category ? filter : 'all'));
                setActivePin(String(created.id));
                toast('Note added');
              }}
              onCancelDraft={() => setDraft(null)}
              onUpdate={async (noteId, note) => {
                const updated = await api.updateAnnotation(noteId, note);
                annotations.setData((list) => (list ?? []).map((a) => (a.id === noteId ? updated : a)));
              }}
              onDelete={(noteId) => setConfirm({ kind: 'note', id: noteId })}
              onTour={() => setTourIndex((index) => (index === null ? 0 : null))}
              onReport={() => navigate(`/objects/${objectId}/report`)}
            />
          ) : tab === 'measure' ? (
            <MeasurePanel
              measurements={measurements}
              active={tool === 'measure'}
              kind={measureKind}
              progress={measureProgress}
              labels={measureLabels}
              units={units}
              onKind={(next) => {
                setMeasureKind(next);
                setTool('measure');
              }}
              onLabels={setMeasureLabels}
              onFinish={() => viewer?.finishMeasurement()}
              onFocus={(mid) => viewer?.focusMeasurement(mid)}
              onRemove={(mid) => viewer?.removeMeasurement(mid)}
              onExport={exportMeasurements}
              profiles={profiles}
              onExportProfile={exportProfile}
              size={info?.size ?? null}
              onUnit={(unit) => {
                setLengthUnit(unit);
                try {
                  localStorage.setItem(UNIT_KEY, unit);
                } catch {
                  // Not kept in this browser; it still applies now.
                }
              }}
              onScale={curator ? saveScale : undefined}
              onStart={() => setTool(tool === 'measure' ? 'orbit' : 'measure')}
              onUndo={() => viewer?.undoMeasurement()}
              onClear={() => viewer?.clearMeasurements()}
            />
          ) : tab === 'view' ? (
            <ViewPanel
              settings={camera}
              disabled={!info || Boolean(photoreal)}
              gamepad={gamepad}
              onChange={setCamera}
              onPreset={(direction) => viewer?.viewFrom(direction)}
              onWhole={resetView}
            >
              {photoList.length ? (
                <PhotosSection
                  count={photoList.length}
                  shown={photoMarkers}
                  disabled={!info || Boolean(photoreal)}
                  onShow={setPhotoMarkers}
                  onOpen={() => setPhotoIndex(0)}
                />
              ) : null}
              <CameraPathSection
                viewer={viewer}
                path={cameraPath}
                disabled={!info || Boolean(photoreal)}
                onChange={setCameraPath}
                onRecord={async () => {
                  if (!viewer) return;
                  try {
                    const video = await viewer.recordCameraPath(cameraPath.views, { duration: cameraPath.seconds * 1000 });
                    save(video, video.type === 'video/mp4' ? 'mp4' : 'webm');
                  } catch (err) {
                    toast(err instanceof Error ? err.message.replace('[viewer] ', '') : 'The video could not be recorded.', 'alert');
                  }
                }}
              />
            </ViewPanel>
          ) : tab === 'light' ? (
            <LightPanel
              backdrop={backdrop}
              onBackdrop={setBackdrop}
              light={light}
              autoRotate={autoRotate}
              sweeping={sweeping}
              onChange={(next) => {
                setSweeping(false);
                setLight(next);
              }}
              onAutoRotate={setAutoRotate}
              onSweep={() => setSweeping((on) => !on)}
            />
          ) : (
            <InspectPanel
              object={data}
              info={info}
              backend={viewer?.backend ?? null}
              renderMode={renderMode}
              dimensions={dimensions}
              units={units}
              onRenderMode={setRenderMode}
              onDimensions={setDimensions}
              inspecting={tool === 'inspect'}
              inspected={inspected}
              onInspect={() => setTool(tool === 'inspect' ? 'orbit' : 'inspect')}
              clipBox={clipBox}
              onClipBox={setClipBox}
              elevation={elevation}
              onElevation={setElevation}
              pointSize={pointSize}
              onPointSize={setPointSize}
              pointShape={pointShape}
              onPointShape={setPointShape}
            />
          )}
        </div>
      </aside>

      <Dialog open={dialog === 'share'} onClose={() => setDialog(null)} label="Share this view">
        <h2>Share this view</h2>
        <p className="muted">The link opens the model with this camera angle and lighting.</p>
        {shareLink ? (
          <>
            <div className="field">
              <span className="label">Link</span>
              <div className="code-box">
                <code>{shareLink.url}</code>
                <button type="button" className="btn btn-sm" onClick={() => void copy(shareLink.url, 'Link')}>
                  <Icon name="copy" /> Copy
                </button>
              </div>
            </div>
            <div className="field">
              <span className="label">Embed on a website</span>
              <div className="code-box">
                <code>{shareLink.embed}</code>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void copy(shareLink.embed, 'Embed code')}>
                  <Icon name="copy" /> Copy
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="spinner" aria-label="Creating link" />
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>
            Done
          </button>
        </div>
      </Dialog>

      <Dialog open={dialog === 'cite'} onClose={() => setDialog(null)} label="Cite this object">
        <h2>Cite this object</h2>
        <p className="muted">For papers, theses and teaching material. The link always opens this object.</p>
        {cite ? (
          <>
            <div className="field">
              <span className="label">Reference</span>
              <div className="code-box">
                <code>{cite.text}</code>
                <button type="button" className="btn btn-sm" onClick={() => void copy(cite.text, 'Reference')}>
                  <Icon name="copy" /> Copy
                </button>
              </div>
            </div>
            <div className="field">
              <span className="label">BibTeX</span>
              <div className="code-box">
                <code style={{ whiteSpace: 'pre-wrap' }}>{cite.bibtex}</code>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void copy(cite.bibtex, 'BibTeX')}>
                  <Icon name="copy" /> Copy
                </button>
              </div>
            </div>
          </>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>
            Done
          </button>
        </div>
      </Dialog>

      <Dialog open={dialog === 'shortcuts'} onClose={() => setDialog(null)} label="Keyboard shortcuts">
        <h2>Keyboard shortcuts</h2>
        <dl className="shortcuts">
          {SHORTCUTS.map(([keys, action]) => (
            <div key={keys}>
              <dt>
                <kbd>{keys}</kbd>
              </dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>
            Done
          </button>
        </div>
      </Dialog>

      {data && dialog === 'edit' ? (
        // Mounted only while open: it starts from the current details, and a background update
        // (such as the automatic cover) cannot reset what the curator is typing.
        <EditObjectDialog
          object={data}
          open
          onClose={() => setDialog(null)}
          onSave={async (patch) => {
            object.setData(await api.updateObject(objectId, patch));
            toast('Details saved');
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === 'object' ? 'Delete this object?' : 'Delete this note?'}
        body={
          confirm?.kind === 'object'
            ? 'The object, its photos, model, notes and shared links are removed for everyone. This cannot be undone.'
            : 'The note is removed for everyone. This cannot be undone.'
        }
        confirm="Delete"
        danger
        busy={busy}
        onConfirm={() => void deleteConfirmed()}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

/** A compass rose that turns with the camera, so N always points north (-Z) on screen. */
function Compass({ viewer }: { viewer: Viewer }) {
  const rose = useRef<HTMLDivElement>(null);
  const [facing, setFacing] = useState('');
  useEffect(() => {
    const turn = (view: ViewState) => {
      const heading = azimuth(view.position, view.target);
      if (heading !== null && rose.current) rose.current.style.setProperty('--heading', `${-heading}deg`);
      return heading;
    };
    const settle = (view: ViewState) => {
      const heading = turn(view);
      setFacing(heading === null ? 'Looking straight down or up' : `Facing ${compassPoint(heading)}, ${Math.round(heading)}°`);
    };
    settle(viewer.getView());
    const offs = [viewer.on('camera-move', turn), viewer.on('view-change', settle)];
    return () => offs.forEach((off) => off());
  }, [viewer]);
  return (
    <div className="glass compass" role="img" aria-label={facing} title={facing}>
      <div ref={rose} className="compass-rose" aria-hidden="true">
        <span className="compass-n">N</span>
        <span className="compass-e">E</span>
        <span className="compass-s">S</span>
        <span className="compass-w">W</span>
      </div>
    </div>
  );
}
