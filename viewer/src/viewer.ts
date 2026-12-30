// One of the files that import three (with model.ts, shadow.ts, collision.ts, section.ts, surface.ts
// and environments.ts). The frontend talks only to the public API in types.ts, so it never depends
// on Three.js types.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshBVH } from 'three-mesh-bvh';

import { crossesSurface, distanceToSurface } from './collision';
import { disposeScene, outdoorScene, studioScene } from './environments';
import { Emitter } from './events';
import { fitDistance } from './framing';
import { abortError, httpStatusOf, isAbortError, modelFormat, progressPayload } from './loading';
import { angleAt, distance, formatAngle, formatModelLength, heightAndRun, pathLength } from './measure';
import { disposeModel, measureModel, orientUp, plyObject, posed, prepareModel } from './model';
import { Overlay, type MeasureView } from './overlay';
import { PinLayer, flightPoint, viewDirections, type PinView } from './pins';
import { fillCut, firstVisible, matrixOf, sectionPlane } from './section';
import { ContactShadow } from './shadow';
import { surfacePath } from './surface';
import type {
  CameraView,
  EnvironmentOptions,
  EnvironmentPreset,
  LightingUpdate,
  LoadOptions,
  ModelInfo,
  MeasureTool,
  Pin,
  RendererBackend,
  ScreenPoint,
  Section,
  ToneMappingName,
  Units,
  Unsubscribe,
  Vec3,
  Viewer,
  ViewerErrorCode,
  ViewerEvents,
  ViewerOptions,
} from './types';

/** Distance used to place the key light until a model has been framed. */
const DEFAULT_LIGHT_DISTANCE = 5;

/** Rays laid over the surface between a line's two points; more follow tighter curves. */
const SURFACE_SAMPLES = 64;

/** A surface path longer than the straight line by this share is shown beside it. */
const SURFACE_SHOWN_ABOVE = 0.01;

/** A press and release closer than this many CSS pixels is a click, not a drag. A fingertip rolls further than a mouse. */
const CLICK_SLOP = 5;
const TAP_SLOP = 12;

/** How long the camera takes to fly to a pin, and how much longer per radian it turns. */
const FLIGHT_MS = 600;
const FLIGHT_MS_PER_RADIAN = 300;

/** Steps in which a flight is checked against the model before it starts. */
const FLIGHT_CHECKS = 32;

/** How often pins check whether the model hides them. */
const OCCLUSION_INTERVAL_MS = 100;

/** A pin's own surface and the scan noise around it hide nothing: they lie within this share of the model's radius. */
const PIN_CLEARANCE = 0.005;

/** From the model's centre towards the camera: front-right and a little above. */
const DEFAULT_VIEW_DIRECTION = new THREE.Vector3(1, 0.6, 1).normalize();

const TONE_MAPPING: Record<ToneMappingName, THREE.ToneMapping> = {
  neutral: THREE.NeutralToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  none: THREE.NoToneMapping,
};

export async function createViewer(
  container: HTMLElement,
  options?: ViewerOptions,
): Promise<Viewer> {
  // The canvas has an alpha channel and clears to transparent by default, so the page behind
  // it shows wherever nothing is drawn. The page, not the viewer, chooses the backdrop.
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    forceWebGL: options?.forceWebGL ?? false,
  });

  // Asking the browser for a GPU device is asynchronous, so the renderer is not usable
  // until init() resolves. PMREMGenerator throws if it runs before this point.
  // If WebGPU is unavailable, init() also switches to the WebGL 2 backend here.
  await renderer.init().catch((cause: unknown) => {
    throw new Error('this browser offers neither WebGPU nor WebGL 2', { cause });
  });

  const viewer = new ViewerImpl(container, renderer);
  try {
    await viewer.setEnvironment(options?.environment ?? { preset: 'room' });
  } catch (err) {
    // The caller never receives a Viewer in this case, so it could not clean up itself.
    viewer.dispose();
    throw err;
  }
  return viewer;
}

class ViewerImpl implements Viewer {
  readonly backend: RendererBackend;

  private readonly emitter = new Emitter<ViewerEvents>();
  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly resizeObserver: ResizeObserver;
  private readonly timer = new THREE.Timer();
  private readonly keyLight = new THREE.DirectionalLight('#ffffff', 1);
  private readonly keyLightDirection = new THREE.Vector3(1, 2, 1.5).normalize();
  /** Holds the current glTF scene, so replacing a model never touches lights or camera. Cuts it for a cross-section. */
  private readonly modelRoot = new THREE.ClippingGroup();
  private readonly shadow = new ContactShadow();
  private readonly pins = new Map<string, Pin>();
  /** Texture sharpness at flat viewing angles: 8 looks sharp and stays cheap on any GPU. */
  private readonly anisotropy: number;

  private lightDistance = DEFAULT_LIGHT_DISTANCE;
  /** Bounding sphere of the current model; null until the first load(). */
  private modelSphere: THREE.Sphere | null = null;
  private modelBox = new THREE.Box3();
  private section: Section | null = null;
  /** The plane of the section through the current model. Its normal points to the part that stays. */
  private cut: THREE.Plane | null = null;
  /** Set by the user's first drag or wheel turn; from then on a resize keeps their view. */
  private userMovedCamera = false;
  /** PMREM result we own: it lights the model through scene.environment. */
  private envTarget: THREE.CubeRenderTarget | null = null;
  /** Original panorama we own: PMREM output is too blurry to use as a background. */
  private equirect: THREE.Texture | null = null;
  private showBackground = false;
  private measureEnabled = false;
  private measureTool: MeasureTool = 'distance';
  // firstHitOnly: a BVH raycast can stop at the nearest hit, which is all a pick needs.
  private readonly raycaster = Object.assign(new THREE.Raycaster(), { firstHitOnly: true });
  private readonly pointer = new THREE.Vector2();
  private readonly overlay: Overlay;
  private readonly pinLayer: PinLayer;
  /** Removes the canvas listeners in dispose(). */
  private readonly listeners = new AbortController();
  /** Finished ruler lines in world space: the model never moves, so the points stay valid. */
  private measures: {
    path: THREE.Vector3[];
    corner?: THREE.Vector3;
    label: (units: Units) => string;
    surface?: { path: THREE.Vector3[]; label: (units: Units) => string };
  }[] = [];
  /** Points of a measurement still waiting for its last click, with their surface normals. */
  private pending: { point: THREE.Vector3; normal: THREE.Vector3 | null }[] = [];
  private currentUnits: Units = { scale: 1, unit: 'auto' };
  private placingPins = false;
  private activePin: string | null = null;
  /** Pins the model hides from the camera, rechecked every OCCLUSION_INTERVAL_MS. */
  private occluded = new Set<string>();
  private lastOcclusion = 0;
  /** A camera move to a pin in progress: camera and target in world space, times in ms. */
  private flight: {
    from: [THREE.Vector3, THREE.Vector3];
    to: [THREE.Vector3, THREE.Vector3];
    lift: number;
    start: number;
    duration: number;
  } | null = null;
  // Reused every frame by the check that keeps the camera out of the model.
  private readonly cameraBefore = new THREE.Vector3();
  private readonly targetBefore = new THREE.Vector3();
  private readonly move = new THREE.Line3();
  private readonly closest = new THREE.Vector3();
  /** The search tree of each mesh, from ensureBvh() on. */
  private readonly trees = new Map<THREE.Mesh, MeshBVH>();
  /** Where the camera was when the near plane was last fitted. */
  private readonly fittedAt = new THREE.Vector3();
  private disposed = false;
  /** Belongs to the newest load(). Aborting it cancels that download. */
  private loadManager: THREE.LoadingManager | null = null;
  // Lets the newest environment win when HDR downloads overlap.
  private envRequest = 0;

  constructor(container: HTMLElement, renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;

    // Narrow cast: @types/three declares this flag only on the WebGPUBackend subclass,
    // while renderer.backend is typed as the shared base class.
    const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
    this.backend = isWebGPU ? 'webgpu' : 'webgl2';
    this.anisotropy = Math.min(8, renderer.getMaxAnisotropy());

    // three's own handler logs the loss and stops drawing. This adds an event for the page.
    const reportToThree = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => {
      reportToThree.call(renderer, info); // three's handler uses `this`.
      this.emitter.emit('error', {
        code: 'device-lost',
        message: `The graphics device was lost (${info.api}): ${info.message}`,
        cause: info,
      });
    };

    // Neutral keeps base colours closest to the real object, which matters for scans.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    // Screen readers announce the canvas as one picture with this description.
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Interactive 3D model. Drag to turn, right-drag to move, scroll to zoom.');
    container.appendChild(canvas);
    this.overlay = new Overlay(container); // After the canvas, so it lies on top.
    // After the overlay, so the pins lie on top of measure lines too.
    this.pinLayer = new PinLayer(container, canvas, (id) => this.emitter.emit('pin-click', { id }));

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.camera.position.set(3, 2, 3); // Replaced by auto-framing on the first load().

    this.scene.add(this.modelRoot, this.shadow.mesh);

    // A light's direction runs from its position to its target, so the target must be
    // in the scene as well for its transform to update.
    this.scene.add(this.keyLight, this.keyLight.target);
    this.updateKeyLightPosition();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    // Stops the camera flipping over the bottom pole.
    this.controls.maxPolarAngle = Math.PI * 0.95;
    // The wheel zooms towards the point under the pointer, so a detail is one gesture away.
    this.controls.zoomToCursor = true;
    // A grab hand over the canvas shows that the model can be dragged.
    this.controls.cursorStyle = 'grab';
    // The camera stays outside the model. The controls also move it from inside their own input
    // handlers, so the check wraps update(), which every move goes through.
    const update = this.controls.update.bind(this.controls);
    this.controls.update = (deltaTime?: number | null) => {
      this.cameraBefore.copy(this.camera.position);
      this.targetBefore.copy(this.controls.target);
      const changed = update(deltaTime);
      // Only input and jumps come without a time. A press alone, such as a click with a tool, moves
      // nothing. `changed` leaves out moves of less than a millimetre, which are large on a tiny model.
      const moved = this.camera.position.distanceTo(this.cameraBefore) + this.controls.target.distanceTo(this.targetBefore);
      if (typeof deltaTime !== 'number' && this.modelSphere && moved > this.modelSphere.radius / 1e6) this.userMovedCamera = true;
      // Every move counts, even one too small for `changed`: a glide's tail adds up. A flight is
      // planned around the model, so only the user's own moves are checked.
      if (!this.flight && this.entersModel(this.cameraBefore, this.camera.position)) {
        // Auto-turn swings back the other way instead of pushing against the model. The sign tells
        // which way this move went round the target. Only a frame, which has a deltaTime, turns by
        // itself: a refused wheel notch is no reason to swing back.
        const view = this.cameraBefore.clone().sub(this.targetBefore);
        const turned = view.cross(this.camera.position.clone().sub(this.controls.target)).y;
        if (turned !== 0 && typeof deltaTime === 'number') {
          this.controls.autoRotateSpeed = Math.sign(turned) * Math.abs(this.controls.autoRotateSpeed);
        }
        this.camera.position.copy(this.cameraBefore);
        this.controls.target.copy(this.targetBefore);
        this.camera.lookAt(this.controls.target);
      }
      this.fitNearPlane();
      return changed;
    };
    // 'start' fires on the first pointer or wheel input of a gesture.
    this.controls.addEventListener('start', () => {
      this.flight = null; // The user takes over from a flight to a pin.
    });

    // After Ctrl+A the browser would drag the selected page away instead of turning the model.
    const signal = this.listeners.signal;
    canvas.addEventListener('dragstart', (event) => event.preventDefault(), { signal });

    // The controls turn the camera on a drag, so only a click without dragging sets a point or
    // places a pin. A second finger (not primary) makes the touch a pinch, which is no click either.
    let down: { x: number; y: number } | null = null;
    let placed = false;
    canvas.addEventListener('pointerdown', (event) => {
      down = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
      // The controls keep the browser's menu off the canvas, but a pan can end over the page's own panels.
      if (event.button === 2) window.addEventListener('contextmenu', (menu) => menu.preventDefault(), { signal, once: true });
    }, { signal });
    const endClickIfDragged = (event: PointerEvent) => {
      const slop = event.pointerType === 'touch' ? TAP_SLOP : CLICK_SLOP;
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) >= slop) down = null;
    };
    // On the way too: a drag can end where it began.
    canvas.addEventListener('pointermove', endClickIfDragged, { signal });
    canvas.addEventListener('pointerup', (event) => {
      endClickIfDragged(event);
      // With both on, the measure tool takes the click.
      if (down && this.measureEnabled) this.addMeasurePoint(event);
      else if (down && this.placingPins) placed = this.placePin(event);
      down = null;
    }, { signal });
    // After a tap the browser sends the events of a mouse click as well, which would hit the pin that
    // has just appeared under the finger.
    canvas.addEventListener('touchend', (event) => {
      if (placed) event.preventDefault();
      placed = false;
    }, { signal });

    // Created after init() and reused, because it holds its own GPU resources.
    this.pmrem = new THREE.PMREMGenerator(renderer);

    const resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width === 0 || height === 0) return; // For example a hidden tab panel.
      // Read on every resize, because browser zoom changes the pixel ratio. Capped because
      // phone and laptop screens can reach 3x or more, which multiplies the pixels shaded per
      // frame with little visible gain.
      // shortcut: a move to a monitor with another pixel ratio but the same CSS size does not trigger a resize; add a matchMedia('(resolution: …dppx)') listener if users report a blurry image.
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      // false: leave the canvas CSS at 100%, so the container alone controls its size.
      renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      // A layout that settles after loading must not leave the model cropped, so the camera
      // refits along its current direction. Once the user has moved it, their view stays.
      if (!this.userMovedCamera) {
        this.placeCamera(this.camera.position.clone().sub(this.controls.target).normalize());
      }
    };
    const draw = () => {
      renderer.render(this.scene, this.camera);
      this.renderMeasures();
      this.renderPins();
    };
    resize();
    // A new size empties the canvas, and the frame is already drawn when an observer hears of it.
    this.resizeObserver = new ResizeObserver(() => {
      resize();
      draw();
    });
    this.resizeObserver.observe(container);

    // Damping needs controls.update() every frame.
    // shortcut: draws every frame even when idle; render on demand once battery use matters.
    // The timer measures the time between frames, so auto-rotate turns at the same speed on a
    // 60 Hz and a 120 Hz display. connect() makes it ignore time spent in a background tab.
    this.timer.connect(document);
    void renderer.setAnimationLoop((time) => {
      this.timer.update(time);
      this.flyStep();
      this.controls.update(this.timer.getDelta());
      draw();
    });
  }

  async load(url: string, options?: LoadOptions): Promise<ModelInfo> {
    if (this.disposed) throw new Error('[viewer] load() called after dispose()');

    // The newest load() wins. Aborting the manager cancels the download that is still running.
    this.loadManager?.abort();
    const manager = new THREE.LoadingManager();
    this.loadManager = manager;

    const format = options?.format ?? modelFormat(url);
    const loader =
      format === 'ply' ? new THREE.FileLoader(manager).setResponseType('arraybuffer') : new GLTFLoader(manager);
    if (options?.headers) loader.setRequestHeader(options.headers);
    if (options?.withCredentials) loader.setWithCredentials(true);

    const onProgress = (event: ProgressEvent) => {
      this.emitter.emit('progress', progressPayload(url, event.loaded, event.total, event.lengthComputable));
    };

    let model: THREE.Object3D;
    try {
      model =
        loader instanceof GLTFLoader
          ? (await loader.loadAsync(url, onProgress)).scene
          : plyObject((await loader.loadAsync(url, onProgress)) as ArrayBuffer);
      if (!model) throw new Error('it has no scene'); // glTF allows that: a file with parts for others.
    } catch (cause) {
      // Replaced by a newer load() or by dispose(). Not an error for the page: no "error" event.
      if (this.loadManager !== manager) throw abortError(url);
      // Still the newest load, yet cancelled: three shares one download between requests for
      // the same URL, and this one joined a download that an older load() cancelled. three has
      // already forgotten that download, so starting again opens a fresh one, which only a
      // newer load() or dispose() can cancel.
      if (isAbortError(cause)) return this.load(url, options);
      throw this.fail('load', `Failed to load model "${url}"`, cause);
    }

    if (this.loadManager !== manager) {
      // The download finished, but a newer load() or dispose() happened while it was being read.
      disposeModel(model);
      throw abortError(url);
    }

    // Turned before measuring, so the box, the shadow and the camera all see it upright.
    if (options?.up) orientUp(model, options.up);

    // Measured before the swap, so a model that cannot be shown is rejected like a failed
    // download and the current model stays on screen.
    let measured: ReturnType<typeof measureModel>;
    try {
      measured = measureModel(model);
    } catch (cause) {
      disposeModel(model);
      throw this.fail('load', `Failed to load model "${url}"`, cause);
    }
    const { box, triangles, points } = measured;

    prepareModel(model, this.anisotropy);

    // The old model is removed only now, so a failed load keeps the current model on screen.
    disposeModel(this.modelRoot);
    this.modelRoot.clear();
    this.trees.clear();

    // The model is not recentred or rescaled: pins are stored in model space and the
    // ruler needs true scale. The camera moves to the model instead.
    // modelRoot sits at the origin unrotated, so the box measured above is still correct.
    this.modelRoot.add(model);
    // Lines on the old model mean nothing on the new one, and each model has its own scale.
    this.clearMeasurements();
    this.setUnits({ scale: options?.unitScale === undefined ? 1 : options.unitScale });

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    // An empty model reports radius -1. Falling back to 1 keeps the camera maths valid.
    const radius = sphere.radius > 0 ? sphere.radius : 1;

    this.modelBox = box;
    // With one plane this only means that it cuts per pixel. WebGL on Windows cuts points no other
    // way, and on a surface it would leave a jagged edge.
    this.modelRoot.clipIntersection = points > 0;
    this.cutModel();

    this.modelSphere = new THREE.Sphere(center, radius);
    this.placeCamera(DEFAULT_VIEW_DIRECTION);

    const info: ModelInfo = {
      url,
      triangles,
      points,
      size: toVec3(size),
      center: toVec3(center),
    };
    this.emitter.emit('loaded', info);
    return info;
  }

  resetView(): void {
    this.placeCamera(DEFAULT_VIEW_DIRECTION);
  }

  getView(): CameraView | null {
    const model = this.modelRoot.children[0];
    if (!model) return null;
    const local = (point: THREE.Vector3) => toVec3(model.worldToLocal(point.clone()));
    return { position: local(this.camera.position), target: local(this.controls.target), aspect: this.camera.aspect };
  }

  setView(view: CameraView): void {
    const model = this.modelRoot.children[0];
    if (!model) return;
    const position = model.localToWorld(new THREE.Vector3(...view.position));
    const target = model.localToWorld(new THREE.Vector3(...view.target));
    // What fills a wide canvas is cut off at the sides of a tall one, so the distance changes as
    // much as the framing distance does between the two shapes, unless the model is in the way.
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const step = fitDistance(1, fov, this.camera.aspect) / fitDistance(1, fov, view.aspect);
    const fitted = position.clone().sub(target).multiplyScalar(step).add(target);
    this.jumpTo(this.entersModel(position, fitted) ? position : fitted, target);
    this.userMovedCamera = true; // A resize keeps this view.
  }

  setSection(section: Section | null): void {
    const { axis, position, flip = false } = section ?? {};
    const last = this.section;
    if (axis === last?.axis && position === last?.position && flip === (last?.flip ?? false)) return;
    const eye = this.camera.position;
    const wasCutAway = this.isCutAway(eye);
    this.section = section && { ...section };
    this.cutModel();
    this.flight = null; // Its way was clear with the cut as it was.
    // A cut that passes the camera, or closes, can leave it inside the model. Then it steps back.
    if (!wasCutAway || this.isCutAway(eye)) return;
    const back = eye.clone().sub(this.controls.target).normalize();
    if (this.entersModel(eye.clone().addScaledVector(back, this.controls.maxDistance), eye)) this.placeCamera(back);
  }

  setAutoRotate(on: boolean): void {
    // OrbitControls turns 30 seconds per turn at its default speed and pauses while dragged.
    this.controls.autoRotate = on;
  }

  setLighting(update: LightingUpdate): void {
    if (update.exposure !== undefined) {
      this.renderer.toneMappingExposure = update.exposure;
    }
    if (update.toneMapping !== undefined) {
      this.renderer.toneMapping = TONE_MAPPING[update.toneMapping];
    }

    const key = update.keyLight;
    if (key?.intensity !== undefined) this.keyLight.intensity = key.intensity;
    if (key?.color !== undefined) this.keyLight.color.set(key.color);
    if (key?.direction !== undefined) {
      this.keyLightDirection.set(...key.direction).normalize();
      this.updateKeyLightPosition();
    }

    if (update.groundShadow?.opacity !== undefined) {
      this.shadow.setOpacity(update.groundShadow.opacity);
    }
  }

  /**
   * Fields left out keep their current value, so `{ intensity: 2 }` changes only the
   * intensity. An `hdrUrl` wins over `preset`.
   */
  async setEnvironment(options: EnvironmentOptions): Promise<void> {
    if (this.disposed) throw new Error('[viewer] setEnvironment() called after dispose()');

    // Now, not after the download: they can change again while it runs.
    if (options.intensity !== undefined) this.scene.environmentIntensity = options.intensity;
    if (options.showBackground !== undefined) this.showBackground = options.showBackground;

    let request: number | null = null; // Of a download.
    try {
      if (options.hdrUrl !== undefined) {
        request = ++this.envRequest;
        const equirect = await new HDRLoader().loadAsync(options.hdrUrl);
        if (request !== this.envRequest) {
          equirect.dispose(); // A newer environment or dispose() won while this downloaded.
          return;
        }
        // Tells three this flat image is a full 360° panorama, not an ordinary texture.
        equirect.mapping = THREE.EquirectangularReflectionMapping;
        // The renderer would do this automatically since r131 if scene.environment were
        // the panorama. We call it explicitly to learn it and to own the disposal.
        this.replaceEnvironment(this.pmrem.fromEquirectangular(equirect), equirect);
      } else if (options.preset !== undefined) {
        this.applyPreset(options.preset);
      }
    } catch (cause) {
      if (request !== null && request !== this.envRequest) return; // Nobody waits for this file any more.
      throw this.fail('environment', `Failed to set environment "${options.hdrUrl ?? options.preset}"`, cause);
    }

    this.scene.background = this.showBackground && this.equirect ? this.equirect : null;
  }

  enableMeasure(on: boolean, tool: MeasureTool = 'distance'): void {
    const drop = !on || tool !== this.measureTool;
    this.measureEnabled = on;
    this.measureTool = tool;
    if (drop) this.setPending([]);
    this.updateCursor();
  }

  clearMeasurements(): void {
    this.measures = [];
    this.setPending([]);
  }

  get units(): Units {
    return { ...this.currentUnits };
  }

  setUnits(units: Partial<Units>): void {
    const scale = units.scale === undefined ? this.currentUnits.scale : units.scale;
    this.currentUnits = {
      scale: scale !== null && scale > 0 && Number.isFinite(scale) ? scale : null,
      unit: units.unit ?? this.currentUnits.unit,
    };
  }

  enablePinPlacing(on: boolean): void {
    this.placingPins = on;
    this.updateCursor();
  }

  setPins(pins: Pin[]): void {
    this.pins.clear();
    for (const pin of pins) this.pins.set(pin.id, pin);
    if (this.activePin !== null && !this.pins.has(this.activePin)) this.setActivePin(null);
    this.pinLayer.sync(pins);
    this.lastOcclusion = 0; // Check the new pins on the next frame.
  }

  addPin(pin: Pin): void {
    this.pins.set(pin.id, pin);
    this.setPins([...this.pins.values()]);
  }

  removePin(id: string): void {
    this.pins.delete(id);
    this.setPins([...this.pins.values()]);
  }

  setActivePin(id: string | null): void {
    this.activePin = id;
    this.pinLayer.setActive(id);
  }

  focusPin(id: string): void {
    const pin = this.pins.get(id);
    const model = this.modelRoot.children[0];
    if (!pin || !model || !this.modelSphere) return;
    const { center, radius } = this.modelSphere;
    const point = model.localToWorld(new THREE.Vector3(...pin.position));
    const normal = new THREE.Vector3(...pin.normal).transformDirection(model.matrixWorld);
    const from = this.camera.position.clone();
    const position = this.pinViewpoint(point, normal, radius);
    this.userMovedCamera = true; // A resize keeps this view.
    this.setActivePin(id);

    // Close in, a turn can lead through the model. Then the flight swings out past it.
    const swing = radius * 1.2 - Math.min(from.distanceTo(center), position.distanceTo(center));
    const lift = [0, swing].find((height) => this.flightIsClear(from, position, center, height));
    if (lift === undefined || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.jumpTo(position, point); // No clear way, for example out of a room, or no wish for one.
      return;
    }
    this.stopMoving();
    const turn = from.clone().sub(center).angleTo(position.clone().sub(center));
    this.flight = {
      from: [from, this.controls.target.clone()],
      to: [position, point],
      lift,
      start: performance.now(),
      duration: FLIGHT_MS + FLIGHT_MS_PER_RADIAN * turn,
    };
  }

  on<K extends keyof ViewerEvents>(
    type: K,
    handler: (event: ViewerEvents[K]) => void,
  ): Unsubscribe {
    return this.emitter.on(type, handler);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Cancels a model download still in flight, and makes an HDR download discard its result.
    this.loadManager?.abort();
    this.loadManager = null;
    this.envRequest++;

    void this.renderer.setAnimationLoop(null);
    this.listeners.abort();
    this.pinLayer.dispose();
    this.timer.dispose();
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.overlay.dispose();

    disposeModel(this.modelRoot);
    this.modelRoot.clear();
    this.shadow.dispose();
    this.replaceEnvironment(null, null);
    this.pmrem.dispose();

    void this.renderer.dispose(); // Asynchronous since r186; nothing here depends on it finishing.
    this.renderer.domElement.remove();
    this.emitter.clear();
  }

  /**
   * Moves the camera so the whole model fits on screen, looking at it from `direction`
   * (a unit vector from the model's centre towards the camera; it is not modified).
   */
  private placeCamera(direction: THREE.Vector3): void {
    if (!this.modelSphere) return; // Nothing to frame before the first load().
    const { center, radius } = this.modelSphere;

    const distance = fitDistance(radius, THREE.MathUtils.degToRad(this.camera.fov), this.camera.aspect);

    // Scaling far with the model, and near in fitNearPlane(), keeps depth precision usable for any
    // model size.
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();

    // The target may move at most one radius from the centre, so panning cannot lose the model.
    this.controls.cursor.copy(center);
    this.controls.maxTargetRadius = radius;
    this.controls.minDistance = radius * 0.2;
    this.controls.maxDistance = distance * 5;
    this.jumpTo(center.clone().addScaledVector(direction, distance), center);

    this.keyLight.target.position.copy(center);
    this.lightDistance = distance;
    this.updateKeyLightPosition();

    // load() and resetView() hand the framing back to the viewer until the user moves again.
    this.userMovedCamera = false;
  }

  /** Puts the camera at `position` at once, looking at `target`. */
  private jumpTo(position: THREE.Vector3, target: THREE.Vector3): void {
    this.stopMoving();
    this.camera.position.copy(position);
    this.controls.target.copy(target);
    this.controls.update();
  }

  /** Ends a flight to a pin, and the glide that is left from the user's last drag. */
  private stopMoving(): void {
    this.flight = null;
    const position = this.camera.position.clone();
    const target = this.controls.target.clone();
    // Without damping, update() uses up all that is left of the glide in one step. It is three's own
    // update, without the check above for the model: the camera goes back right away.
    this.controls.enableDamping = false;
    OrbitControls.prototype.update.call(this.controls);
    this.controls.enableDamping = true;
    this.camera.position.copy(position);
    this.controls.target.copy(target);
  }

  private updateKeyLightPosition(): void {
    this.keyLight.position
      .copy(this.keyLight.target.position)
      .addScaledVector(this.keyLightDirection, this.lightDistance);
  }

  private applyPreset(preset: EnvironmentPreset): void {
    switch (preset) {
      case 'room': {
        this.envRequest++;
        const room = new RoomEnvironment();
        const target = this.pmrem.fromScene(room);
        room.dispose(); // Only needed to bake the PMREM, which is now a separate texture.
        this.replaceEnvironment(target, null);
        break;
      }
      case 'none':
        this.envRequest++;
        this.replaceEnvironment(null, null);
        break;
      case 'studio':
      case 'outdoor': {
        this.envRequest++;
        const scene = preset === 'studio' ? studioScene() : outdoorScene();
        // A little blur turns the small, very bright lights into soft light without sparkles.
        const target = this.pmrem.fromScene(scene, 0.04);
        disposeScene(scene);
        this.replaceEnvironment(target, null);
        break;
      }
    }
  }

  private replaceEnvironment(
    target: THREE.CubeRenderTarget | null,
    equirect: THREE.Texture | null,
  ): void {
    this.scene.environment = target?.texture ?? null;
    if (this.scene.background === this.equirect) {
      this.scene.background = null; // Never leave a disposed texture in use.
    }
    this.envTarget?.dispose();
    this.equirect?.dispose();
    this.envTarget = target;
    this.equirect = equirect;
  }

  /**
   * The surface point under the pointer, in world space, or null beside the model. `normal` is
   * surface normal there (smoothed over the vertices, which scan noise tilts less than one face)
   * turned towards the camera, or null on a point cloud and on the face of a cut.
   */
  private pick(event: PointerEvent): { point: THREE.Vector3; normal: THREE.Vector3 | null; onCut: boolean } | null {
    this.ensureBvh();
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    // Points and lines are drawn 1 px wide, so a click counts within 0.5% of the model's size.
    const reach = (this.modelSphere?.radius ?? 1) * 0.005;
    this.raycaster.params.Points.threshold = reach;
    this.raycaster.params.Line.threshold = reach;
    const seen = firstVisible(this.raycaster, [this.modelRoot], this.cut);
    if (!seen) return null;
    const { point, hit } = seen;
    if (!hit) return { point, normal: null, onCut: true };
    const local = hit.normal ?? hit.face?.normal;
    // The normal matrix keeps it square to the surface where a part is stretched more one way.
    const normal = local ? local.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(matrixOf(hit))) : null;
    // A double-sided scan can be hit on its inner face; the tape lies on the side we look at.
    if (normal && normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
    return { point, normal, onCut: false };
  }

  private addMeasurePoint(event: PointerEvent): void {
    const hit = this.pick(event);
    const model = this.modelRoot.children[0];
    if (!hit || !model) return; // A click beside the model sets nothing.
    const clicks = [...this.pending, hit];
    const finished = clicks.length === (this.measureTool === 'angle' ? 3 : 2);
    this.setPending(finished ? [] : clicks);
    if (!finished) return;
    // Points are taken in the file's own coordinates, so lengths are in model units.
    const local = (p: THREE.Vector3) => toVec3(model.worldToLocal(p.clone()));
    if (this.measureTool === 'angle') {
      const [a, b, c] = clicks.map((h) => h.point);
      const points: [Vec3, Vec3, Vec3] = [local(a), local(b), local(c)];
      const degrees = angleAt(...points);
      this.measures.push({ path: [a, b, c], corner: b, label: () => formatAngle(degrees) });
      this.emitter.emit('angle', { points, degrees });
      return;
    }
    const [first, second] = clicks;
    const start = local(first.point);
    const end = local(second.point);
    if (this.measureTool === 'height') {
      // Vertical is world +Y, where load() turned the model's up. The viewer never scales a
      // model, so world lengths are model units.
      const { height, run, slope } = heightAndRun(toVec3(first.point), toVec3(second.point), [0, 1, 0]);
      const [low, high] = first.point.y <= second.point.y ? [first.point, second.point] : [second.point, first.point];
      const corner = new THREE.Vector3(low.x, high.y, low.z); // Above the low point, level with the high one.
      this.measures.push({
        path: [low, corner, high],
        corner,
        label: ({ scale, unit }) =>
          `${formatModelLength(height, scale, unit)} high · ${formatModelLength(run, scale, unit)} level · ${formatAngle(slope)}`,
      });
      this.emitter.emit('height', { start, end, height, run, slope });
      return;
    }
    const length = distance(start, end);
    // The tape lies on the side both ends face. Ends facing apart (two sides of a thin part)
    // have no such side, so it lies on the side the camera sees.
    let up: THREE.Vector3 | null = null;
    if (first.normal && second.normal) {
      up = first.normal.clone().add(second.normal);
      if (up.lengthSq() < 0.25) up = this.camera.position.clone().sub(first.point.clone().lerp(second.point, 0.5));
    }
    const path = up && surfacePath(this.modelRoot, first.point, second.point, up, SURFACE_SAMPLES, this.cut);
    const surface = path ? pathLength(path.map(local)) : null;
    // The straight line is always drawn; the path over the surface only where it is longer.
    const shown = path && surface !== null && surface > length * (1 + SURFACE_SHOWN_ABOVE);
    this.measures.push({
      path: [first.point, second.point],
      label: ({ scale, unit }) => `${formatModelLength(length, scale, unit)}${shown ? ' straight' : ''}`,
      surface: shown ? { path, label: ({ scale, unit }) => `${formatModelLength(surface, scale, unit)} along surface` } : undefined,
    });
    this.emitter.emit('measure', { start, end, distance: length, surfaceDistance: surface });
  }

  private setPending(clicks: { point: THREE.Vector3; normal: THREE.Vector3 | null }[]): void {
    this.pending = clicks;
    this.emitter.emit('pending', { tool: this.measureTool, points: clicks.length });
  }

  private renderMeasures(): void {
    const views: MeasureView[] = this.measures.map((m) => ({
      path: m.path.map((p) => this.project(p)),
      corner: m.corner && this.project(m.corner),
      label: m.label(this.currentUnits),
      surface: m.surface && { path: m.surface.path.map((p) => this.project(p)), label: m.surface.label(this.currentUnits) },
    }));
    if (this.pending.length > 0) {
      views.push({ path: this.pending.map((h) => this.project(h.point)), label: '', pending: true });
    }
    this.overlay.render(views);
  }

  toScreen(point: Vec3): ScreenPoint | null {
    const model = this.modelRoot.children[0];
    if (!model) return null;
    // Right after load() or setView() nothing has been drawn yet.
    model.updateWorldMatrix(true, false);
    this.camera.updateMatrixWorld();
    return this.project(model.localToWorld(new THREE.Vector3(...point)));
  }

  /** True when moving the camera from `from` to `to` would touch the model's surface. */
  private entersModel(from: THREE.Vector3, to: THREE.Vector3): boolean {
    if (!this.modelSphere) return false;
    const { center, radius } = this.modelSphere;
    const margin = radius / 50; // How close the camera gets to a surface ahead of it.
    // A move that stays clear of the bounding sphere cannot touch the model: no raycast, and
    // no BVH build for a big scan until the camera really comes close.
    if (this.move.set(from, to).closestPointToPoint(center, true, this.closest).distanceTo(center) > radius + margin) {
      return false;
    }
    this.ensureBvh();
    return crossesSurface(this.modelRoot, from, to, margin, this.raycaster, this.cut);
  }

  /**
   * Moves the near plane in where the camera is close to the surface, for example after sliding
   * along it, so that it never cuts the surface open. Elsewhere it stays further out, which keeps
   * the depth precision.
   */
  private fitNearPlane(): void {
    if (!this.modelSphere || this.fittedAt.equals(this.camera.position)) return;
    this.fittedAt.copy(this.camera.position);
    const { center, radius } = this.modelSphere;
    let near = radius / 100;
    if (this.camera.position.distanceTo(center) < radius + near * 2) {
      this.ensureBvh();
      // Half the way, because the corners of the near plane are further from the camera than its middle.
      near = THREE.MathUtils.clamp(distanceToSurface(this.trees, this.camera.position, near * 2) / 2, radius / 1e5, near);
    }
    if (near === this.camera.near) return;
    this.camera.near = near;
    this.camera.updateProjectionMatrix();
  }

  /** Cuts the model on screen as the section says, or shows all of it, and draws its shadow. */
  private cutModel(): void {
    this.cut = this.section && !this.modelBox.isEmpty() ? sectionPlane(this.modelBox, this.section) : null;
    this.modelRoot.enabled = this.cut !== null;
    this.modelRoot.clippingPlanes = this.cut ? [this.cut] : [];
    fillCut(this.modelRoot, this.cut !== null);
    // Baked only here: the model never moves, so the shadow never needs redrawing per frame.
    this.shadow.update(this.renderer, this.scene, this.modelRoot, this.modelBox);
    this.lastOcclusion = 0; // Check the pins on the next frame.
  }

  /** True for a point in the part of the model that the section takes away. */
  private isCutAway(point: THREE.Vector3): boolean {
    return this.cut !== null && this.cut.distanceToPoint(point) < 0;
  }

  /** A crosshair while a click sets a point or a pin, the grab hand otherwise. */
  private updateCursor(): void {
    const aiming = this.measureEnabled || this.placingPins;
    // 'auto' stops the controls from switching to their grab hand during a drag.
    this.controls.cursorStyle = aiming ? 'auto' : 'grab';
    if (aiming) this.renderer.domElement.style.cursor = 'crosshair';
  }

  /** A world point in CSS pixels from the canvas's top-left corner. */
  private project(world: THREE.Vector3): ScreenPoint {
    const ndc = world.clone().project(this.camera);
    const canvas = this.renderer.domElement;
    return {
      x: ((ndc.x + 1) / 2) * canvas.clientWidth,
      y: ((1 - ndc.y) / 2) * canvas.clientHeight,
      visible: ndc.z > -1 && ndc.z < 1,
    };
  }

  /** True when the click hit a place for a pin. */
  private placePin(event: PointerEvent): boolean {
    const hit = this.pick(event);
    const model = this.modelRoot.children[0];
    // A click beside the model places nothing. On the face of a cut a pin would end up inside the
    // model once the cut is gone.
    if (!hit || !model || hit.onCut) return false;
    // A point cloud has no surface normal, so its pins face the camera.
    const normal = hit.normal ?? this.raycaster.ray.direction.clone().negate();
    // In the file's own coordinates, so a pin saved today still fits the model after any up.
    const inverse = model.matrixWorld.clone().invert();
    this.emitter.emit('pin-place', {
      position: toVec3(model.worldToLocal(hit.point.clone())),
      normal: toVec3(normal.transformDirection(inverse)),
    });
    return true;
  }

  /**
   * Builds a bounding-volume tree per mesh, once per model, so a raycast tests a few hundred
   * triangles instead of all of them (a scan has millions). The tree reorders the index buffer,
   * which draws the same triangles.
   */
  // shortcut: the tree is built on the main thread (1.7 s once for the 3.2M-triangle eagle); move it to three-mesh-bvh's GenerateMeshBVHWorker if that pause matters.
  private ensureBvh(): void {
    this.modelRoot.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || this.trees.has(object)) return;
      if (!object.geometry.attributes.position) return; // Allowed in a glTF file: it draws nothing.
      if (object instanceof THREE.InstancedMesh) return; // three's own raycast knows where the copies are.
      const geometry = posed(object) as THREE.BufferGeometry & { boundsTree?: MeshBVH };
      const tree = (geometry.boundsTree ??= new MeshBVH(geometry)); // Two meshes can share one geometry.
      this.trees.set(object, tree);
      object.raycast = (raycaster, hits) => void tree.raycastObject3D(object, raycaster, hits);
    });
  }

  /** Where to look at a pin from: the best direction from which nothing hides it. */
  private pinViewpoint(pin: THREE.Vector3, normal: THREE.Vector3, radius: number): THREE.Vector3 {
    const view = this.camera.position.clone().sub(this.controls.target);
    const directions = viewDirections(toVec3(normal), toVec3(view)).map((direction) => new THREE.Vector3(...direction));
    const at = (direction: THREE.Vector3, distance: number) => pin.clone().addScaledVector(direction, distance);
    // Close enough to read the detail, three times the closest zoom. A narrow window needs more room.
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const distance = (radius * 0.6 * fitDistance(1, fov, this.camera.aspect)) / fitDistance(1, fov, 1);
    // Checked both ways, as thin surfaces are often drawn from one side only: nothing hides the pin
    // from the camera, and the way out to the camera does not lead into something solid.
    const clear = directions.find((direction) => {
      const eye = at(direction, distance);
      return !this.isHidden(pin, eye) && !this.entersModel(at(direction, radius * PIN_CLEARANCE), eye);
    });
    return at(clear ?? directions[0], distance);
  }

  private flightIsClear(from: THREE.Vector3, to: THREE.Vector3, center: THREE.Vector3, lift: number): boolean {
    let last = from;
    for (let i = 1; i <= FLIGHT_CHECKS; i++) {
      const next = new THREE.Vector3(...flightPoint(toVec3(from), toVec3(to), toVec3(center), i / FLIGHT_CHECKS, lift));
      if (this.entersModel(last, next)) return false;
      last = next;
    }
    return true;
  }

  private flyStep(): void {
    if (!this.flight || !this.modelSphere) return;
    const { from, to, lift, start, duration } = this.flight;
    const t = Math.min(1, (performance.now() - start) / duration);
    const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; // Ease in and out.
    this.camera.position.set(...flightPoint(toVec3(from[0]), toVec3(to[0]), toVec3(this.modelSphere.center), eased, lift));
    this.controls.target.lerpVectors(from[1], to[1], eased);
    if (t === 1) this.flight = null;
  }

  private renderPins(): void {
    const model = this.modelRoot.children[0];
    if (!model || this.pins.size === 0) return;
    const now = performance.now();
    const checkOcclusion = now - this.lastOcclusion >= OCCLUSION_INTERVAL_MS;
    if (checkOcclusion) {
      this.lastOcclusion = now;
      this.occluded.clear();
    }
    const canvas = this.renderer.domElement;
    const views: PinView[] = [];
    for (const pin of this.pins.values()) {
      const world = model.localToWorld(new THREE.Vector3(...pin.position));
      if (checkOcclusion && (this.isCutAway(world) || this.isHidden(world, this.camera.position))) this.occluded.add(pin.id);
      const ndc = world.clone().project(this.camera);
      views.push({
        id: pin.id,
        x: ((ndc.x + 1) / 2) * canvas.clientWidth,
        y: ((1 - ndc.y) / 2) * canvas.clientHeight,
        visible: ndc.z > -1 && ndc.z < 1,
        occluded: this.occluded.has(pin.id),
      });
    }
    this.pinLayer.render(views);
  }

  /** True when the model lies between `eye` and `pin`, a point on its surface. */
  private isHidden(pin: THREE.Vector3, eye: THREE.Vector3): boolean {
    this.ensureBvh();
    const clearance = (this.modelSphere?.radius ?? 1) * PIN_CLEARANCE;
    const inFront = eye.clone().sub(pin).setLength(clearance).add(pin);
    return crossesSurface(this.modelRoot, eye, inFront, 0, this.raycaster, this.cut);
  }

  /** Reports a failure to listeners and returns the Error the caller should reject with. */
  private fail(code: ViewerErrorCode, message: string, cause: unknown): Error {
    // The loaders stumble over a damaged file: past the end of its bytes, or in its JSON.
    const damaged = cause instanceof RangeError || cause instanceof SyntaxError;
    const text = damaged ? 'the file is damaged, not complete, or not a 3D model' : cause instanceof Error && cause.message;
    const reason = text ? `: ${text}` : '';
    const fullMessage = `${message}${reason}`;
    this.emitter.emit('error', { code, message: fullMessage, httpStatus: httpStatusOf(cause), cause });
    return new Error(fullMessage, { cause });
  }
}

function toVec3(vector: THREE.Vector3): Vec3 {
  return [vector.x, vector.y, vector.z];
}
