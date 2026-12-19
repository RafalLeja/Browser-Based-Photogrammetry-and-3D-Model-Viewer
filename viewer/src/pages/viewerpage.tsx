import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import GUI, { type Controller } from 'lil-gui';
import { createViewer, formatAngle, formatLength, formatModelLength, parseLength, scaleFromKnownLength } from '../index';
import type { EnvironmentOptions, LengthUnit, LoadOptions, MeasureTool, Pin, ToneMappingName, Vec3, Viewer } from '../index';
import { MODELS, MODELS_LIST } from '../data/models';

const BASE = import.meta.env.BASE_URL;
const STUDIO_HDR = `${BASE}hdr/studio_small_09_1k.hdr`;

/** COLMAP keeps the first photo's camera frame, where +Y points down. */
const COLMAP_UP: Vec3 = [0, -1, 0];

const ENVIRONMENTS: Record<string, EnvironmentOptions> = {
  'Studio HDR': { hdrUrl: STUDIO_HDR },
  Room: { preset: 'room' },
  None: { preset: 'none' },
};

const TONE_MAPPINGS: ToneMappingName[] = ['neutral', 'aces', 'agx', 'none'];

/** What to click next, by tool and by clicks so far. */
const STEPS: Record<MeasureTool, string[]> = {
  distance: ['click the first point', 'click the second point'],
  angle: ['click the first end', 'click the corner', 'click the other end'],
  height: ['click the low or the high point', 'click the other point'],
};

interface ApiModel {
  id: string;
  title: string;
  modelUrl: string;
}

interface ViewerModelEntry {
  id: string;
  title: string;
  url: string;
  options?: LoadOptions;
}

export function ViewerPage() {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedModel = searchParams.get('model');

  useEffect(() => {
    if (!stageRef.current || !statusRef.current || !containerRef.current) return;

    // StrictMode runs this effect twice in development, so each run cleans up after itself.
    let disposed = false;
    let activeViewer: Viewer | null = null;
    let gui: GUI | null = null;
    const stage = stageRef.current;
    const container = containerRef.current;
    const statusPanel = statusRef.current;
    const statusObj = {
      backend: '…', model: '–', load: '–', triangles: '–', scale: '–', size: '–', distance: '–', angle: '–', height: '–', next: '–',
      pins: '–', pin: '–', error: '',
    };

    function renderStatus(): void {
      const rows = [
        `Backend: ${statusObj.backend}`,
        `Model: ${statusObj.model}`,
        `Load: ${statusObj.load}`,
        `Triangles: ${statusObj.triangles}`,
        `Real size: ${statusObj.scale}`,
        `Model box: ${statusObj.size}`,
        `Distance: ${statusObj.distance}`,
        `Angle: ${statusObj.angle}`,
        `Height: ${statusObj.height}`,
        `Measure: ${statusObj.next}`,
        `Pins: ${statusObj.pins}`,
        `Selected pin: ${statusObj.pin}`,
        'Tip: drop a .glb or .ply file on the page',
      ].map((text) => {
        const row = document.createElement('div');
        row.textContent = text;
        return row;
      });

      if (statusObj.error) {
        const row = document.createElement('div');
        row.className = 'error';
        row.textContent = statusObj.error;
        rows.push(row);
      }
      statusPanel.replaceChildren(...rows);
    }

    function showError(message: string): void {
      statusObj.error = message;
      renderStatus();
    }

    /** Rejections are already shown through the viewer's "error" event. */
    function ignoreRejection(): void { }

    // Without preventDefault on both events the browser opens the dropped file itself and
    // leaves the page, also when the drop misses the canvas.
    function onDragOver(event: DragEvent): void {
      event.preventDefault();
    }
    function onDrop(event: DragEvent): void {
      event.preventDefault();
      const file = event.dataTransfer?.files[0];
      if (!file || !activeViewer) return;
      statusObj.model = file.name;
      renderStatus();
      // The object URL points at the file in memory. A .glb carries its textures inside, so
      // nothing needs the URL once the load has settled.
      const url = URL.createObjectURL(file);
      // A blob: URL has no extension, so the file name tells the viewer the format.
      // A .ply comes from our COLMAP pipeline, so it is flipped the right way up.
      // A dropped file's real size is unknown (scans have arbitrary scale) until calibrated.
      const options: LoadOptions = /\.ply$/i.test(file.name) ? { format: 'ply', up: COLMAP_UP, unitScale: null } : { unitScale: null };
      activeViewer
        .load(url, options)
        .catch(ignoreRejection)
        .finally(() => URL.revokeObjectURL(url));
    }
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);

    async function init() {
      renderStatus();

      let dbModelsList: ViewerModelEntry[] = [];
      try {
        const res = await fetch('http://localhost:8000/api/models');
        if (res.ok) {
          const apiData: ApiModel[] = await res.json();
          dbModelsList = apiData.map((m) => ({
            id: m.id,
            title: m.title,
            url: m.modelUrl,
            // Pipeline scans have no real size until calibrated with a known length.
            options: { unitScale: null },
          }));
        }
      } catch (err) {
        console.warn('Could not fetch models from backend, falling back to static list:', err);
      }
      const allModelsList: ViewerModelEntry[] = [...dbModelsList, ...MODELS_LIST];
      const allModelsMap: Record<string, ViewerModelEntry> = {
        ...MODELS,
        ...Object.fromEntries(dbModelsList.map((m) => [m.id, m])),
      };

      const initialModelKey =
        requestedModel && allModelsMap[requestedModel]
          ? requestedModel
          : allModelsList[0].id;

      const viewer = await createViewer(stage, {
        forceWebGL: new URLSearchParams(location.search).has('webgl'),
        environment: { hdrUrl: STUDIO_HDR, showBackground: false },
      });
      if (disposed) {
        viewer.dispose(); // The page was left while the viewer was starting.
        return;
      }
      activeViewer = viewer;
      // The end-to-end tests drive the viewer through this handle: dev server or ?e2e only.
      if (import.meta.env.DEV || new URLSearchParams(location.search).has('e2e')) {
        (window as { __viewer?: Viewer }).__viewer = viewer;
      }

      statusObj.backend = viewer.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2';
      renderStatus();

      viewer.on('progress', ({ loaded, total }) => {
        statusObj.load = total ? `${Math.round((loaded / total) * 100)}%` : 'loading…';
        renderStatus();
      });
      let modelSize: Vec3 | null = null;
      let lastLength: number | null = null;
      let lastSurface: number | null = null;
      let lastHeight: { height: number; run: number; slope: number } | null = null;
      let clicks = 0; // Of the measurement in progress.
      let knownMetres: number | null = null; // The real length the scale was set from.
      let realLengthControls: Controller[] = [];
      let unitControl: Controller | null = null;
      function renderLengths(): void {
        const { scale, unit } = viewer.units;
        const length = (value: number) => formatModelLength(value, scale, unit);
        if (scale === null) {
          statusObj.scale = lastLength === null
            ? 'not set, lengths are in model units. Measure a distance over something you know the length of.'
            : 'not set, lengths are in model units. Type the last distance\'s real length under Measure.';
        } else {
          statusObj.scale = `${knownMetres === null ? 'from the file' : `set from your ${formatLength(knownMetres)} distance`}, 1 unit = ${formatLength(scale)}`;
        }
        statusObj.size = modelSize ? `${length(modelSize[0])} wide × ${length(modelSize[1])} high × ${length(modelSize[2])} deep` : '–';
        // Like the labels on the lines: the surface length only where it adds something.
        const surface = lastSurface !== null && lastLength !== null && lastSurface > lastLength * 1.01;
        statusObj.distance = lastLength === null ? '–'
          : surface ? `${length(lastLength)} straight (white line), ${length(lastSurface!)} along the surface (yellow line)` : length(lastLength);
        statusObj.height = lastHeight === null ? '–'
          : `${length(lastHeight.height)} high, ${length(lastHeight.run)} level, ${formatAngle(lastHeight.slope)} slope`;
        statusObj.next = params.tool === 'off' ? 'off, choose a tool under Measure' : `${params.tool}, ${STEPS[params.tool][clicks] ?? STEPS[params.tool][0]}`;
        for (const control of realLengthControls) control.disable(lastLength === null);
        unitControl?.disable(scale === null);
        renderStatus();
      }

      // The page owns the pins; the viewer only draws them.
      let pins: Pin[] = [];
      let pinCount = 0; // For ids only: never reused, so a removed pin's id stays free.
      let selectedPin: string | null = null;
      let removePinControl: Controller | null = null;
      function renderPins(): void {
        const index = pins.findIndex((pin) => pin.id === selectedPin);
        const count = `${pins.length}${pins.length > 0 ? ', click one to fly to it' : ''}`;
        statusObj.pins = params.placePins ? `${count}. Placing: type a title if you like, then click the model` : count;
        statusObj.pin = index < 0 ? '–' : `${index + 1}. ${pins[index].title}${pins[index].text ? ` – ${pins[index].text}` : ''}`;
        removePinControl?.disable(index < 0);
        renderStatus();
      }
      function selectPin(id: string | null): void {
        selectedPin = id;
        viewer.setActivePin(id);
        renderPins();
      }

      viewer.on('loaded', ({ triangles, size }) => {
        statusObj.load = '100%';
        statusObj.triangles = triangles.toLocaleString('en-GB');
        statusObj.error = ''; // A model that loads replaces any earlier error.
        modelSize = size;
        lastLength = lastSurface = lastHeight = knownMetres = null; // load() clears measurements and scale.
        statusObj.angle = '–';
        params.realLength = '';
        for (const control of realLengthControls) control.updateDisplay();
        pins = []; // Pins of the old model would float in the air.
        viewer.setPins(pins);
        selectPin(null);
        renderLengths();
      });
      viewer.on('height', ({ height, run, slope }) => {
        lastHeight = { height, run, slope };
        renderLengths();
      });
      viewer.on('angle', ({ degrees }) => {
        statusObj.angle = formatAngle(degrees);
        renderStatus();
      });
      viewer.on('pin-place', ({ position, normal }) => {
        pinCount += 1;
        const pin: Pin = {
          id: `pin-${pinCount}`,
          position,
          normal,
          title: params.pinTitle.trim() || 'Untitled pin',
          text: params.pinNote.trim() || undefined,
        };
        pins = [...pins, pin];
        viewer.addPin(pin);
        params.pinTitle = '';
        params.pinNote = '';
        gui?.controllersRecursive().forEach((c) => c.updateDisplay());
        selectPin(pin.id);
      });
      viewer.on('pin-click', ({ id }) => {
        selectPin(id);
        viewer.focusPin(id);
      });
      viewer.on('pending', ({ points }) => {
        clicks = points;
        renderLengths();
      });
      viewer.on('measure', ({ distance, surfaceDistance }) => {
        lastLength = distance;
        lastSurface = surfaceDistance;
        renderLengths();
      });
      viewer.on('error', ({ code, httpStatus, message }) => {
        const what = httpStatus === undefined ? code : `${code}, HTTP ${httpStatus}`;
        showError(`Error (${what}): ${message}`);
      });

      const params = {
        model: initialModelKey,
        environment: 'Studio HDR',
        showBackground: false,
        intensity: 1,
        toneMapping: 'neutral' as ToneMappingName,
        exposure: 1,
        keyLight: 1,
        keyLightColor: '#ffffff',
        groundShadow: 0.5,
        autoRotate: false,
        resetView: () => viewer.resetView(),
        tool: 'off' as MeasureTool | 'off',
        unit: 'auto' as LengthUnit,
        realLength: '',
        calibrate: () => {
          if (lastLength === null) return; // The controls are disabled until there is a distance.
          const metres = parseLength(params.realLength);
          if (metres === null) {
            showError(`Could not read "${params.realLength}" as a length. Type one such as 30 cm, 450 mm or 1.2 m.`);
            return;
          }
          const scale = scaleFromKnownLength(lastLength, metres);
          if (scale === null) {
            showError('The last distance has no length: measure between two different points.');
            return;
          }
          knownMetres = metres;
          statusObj.error = '';
          viewer.setUnits({ scale });
          renderLengths();
        },
        clearMeasurements: () => {
          viewer.clearMeasurements();
          lastLength = lastSurface = lastHeight = null;
          statusObj.angle = '–';
          renderLengths();
        },
        placePins: false,
        pinTitle: '',
        pinNote: '',
        removePin: () => {
          if (selectedPin === null) return;
          pins = pins.filter((pin) => pin.id !== selectedPin);
          viewer.removePin(selectedPin);
          selectPin(null);
        },
        removeAllPins: () => {
          pins = [];
          viewer.setPins(pins);
          selectPin(null);
        },
      };

      // Labels for map in lil-gui: { "Damaged Helmet": "DamagedHelmet", ... }
      const modelOptions = Object.fromEntries(
        allModelsList.map((m) => [m.title, m.id])
      );

      gui = new GUI({ title: 'Viewer controls', container });
      gui.domElement.style.position = 'absolute';
      gui.domElement.style.top = '20px';
      gui.domElement.style.right = '20px';

      gui
        .add(params, 'model', modelOptions)
        .name('Model')
        .onChange((selectedId: string) => {
          const nextModel = allModelsMap[selectedId];
          if (!nextModel) return;
          statusObj.model = nextModel.title;
          renderStatus();
          setSearchParams({ model: selectedId }, { replace: true });
          viewer.load(nextModel.url, nextModel.options).catch(ignoreRejection);
        });

      gui
        .add(params, 'environment', Object.keys(ENVIRONMENTS))
        .name('Environment')
        .onChange((name: string) => {
          params.showBackground = true;
          gui!.controllersRecursive().forEach((c) => c.updateDisplay());
          viewer
            .setEnvironment({
              ...ENVIRONMENTS[name],
              showBackground: true,
            })
            .catch(ignoreRejection);
        });

      gui
        .add(params, 'showBackground')
        .name('Show background')
        .onChange((showBackground: boolean) => {
          viewer.setEnvironment({ showBackground }).catch(ignoreRejection);
        });
      gui.add(params, 'intensity', 0, 3, 0.01).name('Environment intensity').onChange((intensity: number) => {
        viewer.setEnvironment({ intensity }).catch(ignoreRejection);
      });
      gui.add(params, 'toneMapping', TONE_MAPPINGS).name('Tone mapping').onChange((toneMapping: ToneMappingName) => viewer.setLighting({ toneMapping }));
      gui.add(params, 'exposure', 0, 3, 0.01).name('Exposure').onChange((exposure: number) => viewer.setLighting({ exposure }));
      gui.add(params, 'keyLight', 0, 5, 0.01).name('Key light intensity').onChange((intensity: number) => viewer.setLighting({ keyLight: { intensity } }));
      gui.addColor(params, 'keyLightColor').name('Key light colour').onChange((color: string) => viewer.setLighting({ keyLight: { color } }));
      gui.add(params, 'groundShadow', 0, 1, 0.01).name('Ground shadow').onChange((opacity: number) => viewer.setLighting({ groundShadow: { opacity } }));
      gui.add(params, 'autoRotate').name('Auto-rotate').onChange((on: boolean) => viewer.setAutoRotate(on));
      gui.add(params, 'resetView').name('Reset view');

      const measureFolder = gui.addFolder('Measure');
      const toolControl = measureFolder
        .add(params, 'tool', { Off: 'off', 'Distance (2 clicks)': 'distance', 'Angle (3 clicks)': 'angle', 'Height (2 clicks)': 'height' })
        .name('Tool')
        .onChange((tool: MeasureTool | 'off') => {
          if (tool === 'off') viewer.enableMeasure(false);
          else viewer.enableMeasure(true, tool);
          // A click does one job: choosing a tool stops pin placing, and placing pins turns the tool off.
          if (tool !== 'off' && params.placePins) placePinsControl.setValue(false);
          renderLengths();
        });
      unitControl = measureFolder.add(params, 'unit', ['auto', 'mm', 'cm', 'm']).name('Show lengths in').onChange((unit: LengthUnit) => {
        viewer.setUnits({ unit });
        renderLengths();
      });
      const realLength = measureFolder.add(params, 'realLength').name('Real length of last distance')
        .onFinishChange((text: string) => { if (text.trim()) params.calibrate(); });
      realLength.domElement.querySelector('input')?.setAttribute('placeholder', 'e.g. 30 cm, then Enter');
      realLengthControls = [realLength, measureFolder.add(params, 'calibrate').name('Set real size')];
      measureFolder.add(params, 'clearMeasurements').name('Clear measurements');
      renderLengths();

      const pinFolder = gui.addFolder('Pins');
      const placePinsControl = pinFolder.add(params, 'placePins').name('Place pins (click the model)').onChange((on: boolean) => {
        viewer.enablePinPlacing(on);
        if (on && params.tool !== 'off') toolControl.setValue('off');
        renderPins();
      });
      pinFolder.add(params, 'pinTitle').name('Title of next pin');
      pinFolder.add(params, 'pinNote').name('Note of next pin');
      removePinControl = pinFolder.add(params, 'removePin').name('Remove selected pin');
      pinFolder.add(params, 'removeAllPins').name('Remove all pins');
      renderPins();

      const initialModel = allModelsMap[params.model];
      statusObj.model = initialModel.title;
      renderStatus();
      await viewer.load(initialModel.url, initialModel.options).catch(ignoreRejection);
    }

    init().catch((err: unknown) => {
      showError(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });

    return () => {
      disposed = true;
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      gui?.destroy();
      activeViewer?.dispose();
      delete (window as { __viewer?: Viewer }).__viewer;
    };
  }, []);

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', height: 'calc(100vh - 80px)', minHeight: '600px', backgroundColor: '#222' }}>
      <div ref={statusRef} id="status" style={{ position: 'absolute', top: 20, left: 20, zIndex: 10, maxWidth: 460, background: 'rgba(0,0,0,0.7)', color: 'white', padding: '10px', borderRadius: '4px' }}></div>
      <div ref={stageRef} id="stage" style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
}
