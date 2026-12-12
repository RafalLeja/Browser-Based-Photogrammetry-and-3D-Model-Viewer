// One of the files that import three (with model.ts, shadow.ts and environments.ts). The
// frontend talks only to the public API in types.ts, so it never depends on Three.js types.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { color, float, instancedBufferAttribute, mix, modelWorldMatrix, positionWorld, step, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

import { disposeScene, outdoorScene, studioScene } from './environments';
import { Emitter } from './events';
import { fitDistance } from './framing';
import { abortError, httpStatusOf, isAbortError, modelFormat, progressPayload } from './loading';
import { ELEVATION_COLORS, boxPlanes, cameraPathView, clipBoxBounds, deadZone, dimensionEdges, distance, easeInOutCubic, isViewState, keptByBox, lerpVec3, photoFov, sectionPlane, subjectCrop } from './measure';
import { centroid, pathLength, sliceTriangle } from './geometry';
import { MIN_POINTS, POINTS_NEEDED, clipProfileSegment, measureResults, measurementShapes, type MeasureShapes } from './measurements';
import { formatQuantity, METRES, type Units } from './units';
import { disposeModel, measureModel, modelStats, orientUp, plyObject, prepareModel } from './model';
import { Overlay, type MeasureView, type PinView, type ScreenPoint } from './overlay';
import { ContactShadow } from './shadow';
import type {
  EnvironmentOptions,
  ExportOptions,
  EnvironmentPreset,
  LightingUpdate,
  LoadOptions,
  InspectedPoint,
  MeasureKind,
  Measurement,
  ProfileSegment,
  ModelInfo,
  Pin,
  RenderMode,
  RendererBackend,
  ScreenshotOptions,
  SectionOptions,
  ClipBoxOptions,
  ClipKeep,
  Navigation,
  PhotoPose,
  PointShape,
  Projection,
  ToneMappingName,
  Tool,
  TurntableOptions,
  Unsubscribe,
  Vec3,
  Viewer,
  ViewerErrorCode,
  ViewerEvents,
  ViewerOptions,
  ViewState,
} from './types';

/** Distance used to place the key light until a model has been framed. */
const DEFAULT_LIGHT_DISTANCE = 5;

/** From the model's centre towards the camera: front-right and a little above. */
const DEFAULT_VIEW_DIRECTION = new THREE.Vector3(1, 0.6, 1).normalize();

/** A pointer that moves less than this between press and release is a click, not a drag. */
const CLICK_SLOP_PX = 6;
const CLICK_MAX_MS = 500;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
/** The widest image a browser encodes as WebP. */
const MAX_WEBP_SIZE = 16383;
const FLIGHT_MS = 750;
/** A click this close to a photo's camera marker, in CSS pixels, picks it. */
const MARKER_PICK_PX = 16;
const FLY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

/** A photo's camera orientation (its columns: right, up, back) as a matrix. */
function photoBasis(pose: PhotoPose): THREE.Matrix4 {
  const r = pose.rotation;
  return new THREE.Matrix4().set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1);
}

/** Turns `point` around `pivot`: `yaw` about the up axis, `pitch` towards or away from it (radians). */
function turnAround(point: THREE.Vector3, pivot: THREE.Vector3, yaw: number, pitch: number): void {
  const spherical = new THREE.Spherical().setFromVector3(point.clone().sub(pivot));
  spherical.theta += yaw;
  spherical.phi = THREE.MathUtils.clamp(spherical.phi + pitch, 0.01, Math.PI - 0.01);
  point.copy(pivot).add(new THREE.Vector3().setFromSpherical(spherical));
}
/** Pins hidden behind the model are re-checked at most this often while the camera moves. */
const OCCLUSION_INTERVAL_MS = 120;

const TONE_MAPPING: Record<ToneMappingName, THREE.ToneMapping> = {
  neutral: THREE.NeutralToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  none: THREE.NoToneMapping,
};

type BvhGeometry = THREE.BufferGeometry & { boundsTree?: MeshBVH };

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
  await renderer.init();

  const viewer = new ViewerImpl(container, renderer, options);
  try {
    await viewer.setEnvironment(options?.environment ?? { preset: 'room' });
  } catch (err) {
    // The caller never receives a Viewer in this case, so it could not clean up itself.
    viewer.dispose();
    throw err;
  }
  return viewer;
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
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
  /** Holds the current model, so replacing it never touches lights or camera. It also clips sections. */
  private readonly modelRoot = new THREE.ClippingGroup();
  private readonly sectionPlane = new THREE.Plane();
  /** Holds modelRoot and clips it to a box; nested, so a box and a section work together. */
  private readonly boxRoot = new THREE.ClippingGroup();
  private readonly clipBox = new THREE.Box3();
  private clipKeep: ClipKeep = 'inside';
  private readonly clipBoxHelper = new THREE.Box3Helper(this.clipBox, 0xffb020);
  private readonly shadow = new ContactShadow();
  private readonly overlay: Overlay;
  private readonly raycaster = new THREE.Raycaster() as THREE.Raycaster & { firstHitOnly?: boolean };
  private readonly pins = new Map<string, Pin>();
  private readonly occluded = new Set<string>();
  /** Texture sharpness at flat viewing angles: 8 looks sharp and stays cheap on any GPU. */
  private readonly anisotropy: number;
  private readonly decoderPath: string;
  private readonly removeListeners: () => void;

  private draco: DRACOLoader | null = null;
  private ktx2: KTX2Loader | null = null;
  /** The loaded model inside modelRoot. Pins and measurements live in its coordinates. */
  private model: THREE.Object3D | null = null;
  private modelBox = new THREE.Box3();
  private currentUnits: Units = { ...METRES };
  private lightDistance = DEFAULT_LIGHT_DISTANCE;
  /** Bounding sphere of the current model; null until the first load(). */
  private modelSphere: THREE.Sphere | null = null;
  /** Set by the user's first drag or wheel turn; from then on a resize keeps their view. */
  private userMovedCamera = false;
  /** PMREM result we own: it lights the model through scene.environment. */
  private envTarget: THREE.CubeRenderTarget | null = null;
  /** Original panorama we own: PMREM output is too blurry to use as a background. */
  private equirect: THREE.Texture | null = null;
  private showBackground = false;
  private disposed = false;
  /** Belongs to the newest load(). Aborting it cancels that download. */
  private loadManager: THREE.LoadingManager | null = null;
  // Lets the newest environment win when HDR downloads overlap.
  private envRequest = 0;

  private currentTool: Tool = 'orbit';
  private measurements: Measurement[] = [];
  private measureCount = 0;
  private kind: MeasureKind = 'distance';
  /** Points of the measurement in progress, in model space. */
  private pending: Vec3[] = [];
  private hoverPoint: Vec3 | null = null;
  private showLabels = true;
  private inspected: InspectedPoint | null = null;
  private inspectHeld = false;
  private readonly texturePixels = new WeakMap<THREE.Texture, ImageData | null>();
  private pointerDown: { x: number; y: number; time: number } | null = null;
  private hoverFrame = 0;
  private activePin: string | null = null;
  private flight: { from: ViewState; to: ViewState; start: number } | null = null;
  private projectionMode: Projection = 'perspective';
  /** Follows the perspective camera's pose; the visible part matches its view at the target's distance. */
  private readonly ortho = new THREE.OrthographicCamera();
  private navigationMode: Navigation = 'orbit';
  private flySpeed = 1;
  private viewLocked = false;
  private readonly keysDown = new Set<string>();
  private readonly keysUp = new Set<string>(); // let go before a frame read them; dropped after the next steer
  private gamepadSeen = false;
  private steering = false;
  private pathPlayback: { path: ViewState[]; duration: number; loop: boolean; start: number } | null = null;
  private photoPose: PhotoPose | null = null;
  private beforePhoto: { view: ViewState; fov: number } | null = null;
  /** The cameras drawn where the photos were taken, and the middle of each one's frame, for picking. */
  private photoMarkers: { lines: THREE.LineSegments; centers: THREE.Vector3[] } | null = null;
  /** Render-on-demand: set whenever the picture may have changed. */
  private needsRender = true;
  private lastOcclusion = 0;
  private occlusionStale = false;
  private mode: RenderMode = 'standard';
  /** Each mesh's own material while another render mode replaces it. */
  private readonly ownMaterials = new Map<THREE.Mesh | THREE.Points, THREE.Material | THREE.Material[]>();
  private modeMaterials: { clay: THREE.Material; normals: THREE.Material; wire: THREE.Material; elevation: THREE.Material; elevationPoints: THREE.Material } | null = null;
  private readonly elevationLow = uniform(0);
  private readonly elevationHigh = uniform(1);
  private elevationRange: [number, number] = [0, 1];
  private readonly pointSize = uniform(1);
  private pointShape: PointShape = 'square';
  private showDimensions = false;
  private readonly boxHelper = new THREE.Box3Helper(new THREE.Box3(), 0xffffff);

  constructor(container: HTMLElement, renderer: THREE.WebGPURenderer, options?: ViewerOptions) {
    this.renderer = renderer;
    this.decoderPath = options?.decoderPath ?? '/decoders/';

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

    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.tabIndex = 0;
    canvas.setAttribute(
      'aria-label',
      `${options?.label ?? '3D model viewer'}. Drag to rotate, scroll or pinch to zoom. With the view focused, arrow keys pan and Shift with arrow keys rotates.`,
    );
    container.appendChild(canvas);
    this.overlay = new Overlay(container, (id) => this.emitter.emit('pin-click', { id }));

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.camera.position.set(3, 2, 3); // Replaced by auto-framing on the first load().

    this.modelRoot.enabled = false;
    this.modelRoot.clippingPlanes = [this.sectionPlane];
    this.boxRoot.enabled = false;
    this.boxRoot.clippingPlanes = Array.from({ length: 6 }, () => new THREE.Plane());
    this.boxRoot.add(this.modelRoot);
    this.clipBoxHelper.visible = false;
    this.scene.add(this.boxRoot, this.shadow.mesh, this.clipBoxHelper);
    this.boxHelper.visible = false;
    Object.assign(this.boxHelper.material, { transparent: true, opacity: 0.5 });
    this.scene.add(this.boxHelper);

    // A light's direction runs from its position to its target, so the target must be
    // in the scene as well for its transform to update.
    this.scene.add(this.keyLight, this.keyLight.target);
    this.updateKeyLightPosition();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    // All the way under the model, for the view from below; OrbitControls itself stops short of the pole.
    this.controls.maxPolarAngle = Math.PI;
    // The wheel zooms towards the point under the pointer, so a detail is one gesture away.
    this.controls.zoomToCursor = true;
    // A grab hand over the canvas shows that the model can be dragged.
    this.controls.cursorStyle = 'grab';
    this.controls.listenToKeyEvents(canvas);
    // 'start' fires on the first pointer or wheel input of a gesture.
    this.controls.addEventListener('start', () => {
      this.userMovedCamera = true;
      this.flight = null; // The user takes over from a running flight.
      this.stopCameraPath();
    });
    this.controls.addEventListener('change', () => {
      this.needsRender = true;
      this.emitter.emit('camera-move', this.getView());
    });
    this.controls.addEventListener('end', () => this.emitter.emit('view-change', this.getView()));

    this.raycaster.firstHitOnly = true;
    this.raycaster.layers.enable(1); // point clouds drawn as bigger points, see updatePointSprites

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
      this.placePhotoCamera(); // a new shape needs another field of view to show the whole photo
      // A layout that settles after loading must not leave the model cropped, so the camera
      // refits along its current direction. Once the user has moved it, their view stays.
      if (!this.userMovedCamera) {
        this.placeCamera(this.camera.position.clone().sub(this.controls.target).normalize());
      }
      this.needsRender = true;
    };
    resize();
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(container);

    const stopClicks = this.listenForClicks(canvas);
    const stopSharing = options?.cooperativeGestures ? this.shareGesturesWithPage(container, canvas) : () => {};
    this.removeListeners = () => {
      stopClicks();
      stopSharing();
    };

    // The timer measures the time between frames, so auto-rotate turns at the same speed on a
    // 60 Hz and a 120 Hz display. connect() makes it ignore time spent in a background tab.
    this.timer.connect(document);
    void renderer.setAnimationLoop((time) => this.frame(time));
  }

  get tool(): Tool {
    return this.currentTool;
  }

  async load(url: string, options?: LoadOptions): Promise<ModelInfo> {
    if (this.disposed) throw new Error('[viewer] load() called after dispose()');

    // The newest load() wins. Aborting the manager cancels the download that is still running.
    this.loadManager?.abort();
    const manager = new THREE.LoadingManager();
    this.loadManager = manager;

    const format = options?.format ?? modelFormat(url);
    const loader = format === 'ply' ? new PLYLoader(manager) : this.gltfLoader(manager);
    if (options?.headers) loader.setRequestHeader(options.headers);
    if (options?.withCredentials) loader.setWithCredentials(true);

    const onProgress = (event: ProgressEvent) => {
      this.emitter.emit('progress', progressPayload(url, event.loaded, event.total, event.lengthComputable));
    };

    let model: THREE.Object3D;
    try {
      model =
        loader instanceof PLYLoader
          ? plyObject(await loader.loadAsync(url, onProgress))
          : (await loader.loadAsync(url, onProgress)).scene;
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
    const { box, triangles } = measured;
    const stats = modelStats(model);

    prepareModel(model, this.anisotropy);

    // The old model is removed only now, so a failed load keeps the current model on screen.
    // Its own materials go back first, so only they are freed, not the shared render-mode ones.
    this.applyRenderMode('standard');
    disposeModel(this.modelRoot);
    this.modelRoot.clear();
    this.clearTools();

    // The model is not recentred or rescaled: pins are stored in model space and the
    // ruler needs true scale. The camera moves to the model instead.
    // modelRoot sits at the origin unrotated, so the box measured above is still correct.
    this.modelRoot.add(model);
    model.updateWorldMatrix(true, true);
    this.model = model;
    this.modelBox = box.clone();
    this.boxHelper.box.copy(box);
    this.setElevationRange(...this.elevationRange);
    if (options?.unitScale !== undefined) this.setUnits({ scale: options.unitScale });
    else if (options?.trueScale !== undefined) this.setUnits({ scale: options.trueScale ? 1 : null });
    this.applyRenderMode(this.mode);

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    // An empty model reports radius -1. Falling back to 1 keeps the camera maths valid.
    const radius = sphere.radius > 0 ? sphere.radius : 1;

    // Baked once here: the model never moves, so the shadow never needs redrawing per frame.
    this.shadow.update(this.renderer, this.scene, this.modelRoot, box);

    this.modelSphere = new THREE.Sphere(center, radius);
    this.raycaster.params.Points.threshold = radius * 0.005;
    this.placeCamera(DEFAULT_VIEW_DIRECTION);
    this.overlay.syncPins([...this.pins.values()]);
    this.needsRender = true;

    const info: ModelInfo = {
      url,
      triangles,
      stats,
      radius,
      size: toVec3(size),
      center: toVec3(center),
    };
    this.emitter.emit('loaded', info);
    return info;
  }

  resetView(): void {
    if (!this.modelSphere) return;
    this.viewFrom(toVec3(DEFAULT_VIEW_DIRECTION));
    this.userMovedCamera = false;
  }

  viewFrom(direction: Vec3, options?: { animate?: boolean }): void {
    const unit = new THREE.Vector3(...direction).normalize();
    if (!this.modelSphere || !(unit.lengthSq() > 0)) return;
    const { center, radius } = this.modelSphere;
    const distanceToFit = fitDistance(radius, THREE.MathUtils.degToRad(this.camera.fov), this.camera.aspect);
    this.setView({ position: toVec3(center.clone().addScaledVector(unit, distanceToFit)), target: toVec3(center) }, options);
  }

  get units(): Units {
    return { ...this.currentUnits };
  }

  setUnits(units: Partial<Units>): void {
    const scale = units.scale === undefined ? this.currentUnits.scale : units.scale;
    this.currentUnits = { scale: scale !== null && scale > 0 && Number.isFinite(scale) ? scale : null, unit: units.unit ?? this.currentUnits.unit };
    this.needsRender = true;
  }

  get renderMode(): RenderMode {
    return this.mode;
  }

  setRenderMode(mode: RenderMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyRenderMode(mode);
    this.needsRender = true;
  }

  setElevationRange(from: number, to: number): void {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    this.elevationRange = [Math.min(from, to), Math.max(from, to)];
    const { min, max } = this.modelBox;
    this.elevationLow.value = min.y + (max.y - min.y) * this.elevationRange[0];
    this.elevationHigh.value = min.y + (max.y - min.y) * this.elevationRange[1];
    this.needsRender = true;
  }

  setPointShape(shape: PointShape): void {
    if (shape === this.pointShape) return;
    this.pointShape = shape;
    this.updatePointSprites();
    this.needsRender = true;
  }

  setPointSize(pixels: number): void {
    if (!Number.isFinite(pixels)) return;
    const was = this.pointSize.value;
    this.pointSize.value = THREE.MathUtils.clamp(pixels, 1, 10);
    if ((was > 1) !== (this.pointSize.value > 1)) this.updatePointSprites();
    this.needsRender = true;
  }

  /** Colour by height: the elevation colours, spread between the elevation range's low and high. */
  private elevationColor(height: typeof positionWorld.y) {
    const t = height.sub(this.elevationLow).div(this.elevationHigh.sub(this.elevationLow).max(1e-9)).clamp(0, 1);
    const steps = ELEVATION_COLORS.length - 1;
    const stops = ELEVATION_COLORS.map((hex) => new THREE.Color(hex)).map(({ r, g, b }) => vec3(r, g, b)); // linear, as shaders want
    let shade = mix(stops[0], stops[1], t.mul(steps).clamp(0, 1));
    for (let i = 2; i <= steps; i++) shade = mix(shade, stops[i], t.mul(steps).sub(i - 1).clamp(0, 1));
    return shade;
  }

  /**
   * WebGPU draws point primitives 1 pixel wide, so bigger points are drawn as one instanced
   * square each, over the 1-pixel points, which stay for picking.
   */
  private updatePointSprites(): void {
    if (!this.model) return;
    this.model.traverse((object) => {
      const points = object as THREE.Points;
      if (!points.isPoints || points.userData.helper) return;
      for (const child of [...points.children]) {
        if (!child.userData.pointSprite) continue;
        points.remove(child);
        (child as THREE.Sprite).material.dispose();
      }
      points.layers.set(0);
      if (this.pointSize.value <= 1) return;
      const position = points.geometry.getAttribute('position') as THREE.BufferAttribute;
      const colors = points.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      const material = new THREE.PointsNodeMaterial({ sizeAttenuation: false });
      // Instanced copies over the same arrays: a plain attribute would not step once per point.
      const at = instancedBufferAttribute(new THREE.InstancedBufferAttribute(position.array, position.itemSize), 'vec3');
      material.positionNode = at;
      material.sizeNode = this.pointSize;
      if (this.pointShape === 'round') {
        material.opacityNode = step(uv().distance(vec2(0.5, 0.5)), float(0.5)); // 1 inside the circle
        material.alphaTest = 0.5;
      }
      const own = (this.ownMaterials.get(points) ?? points.material) as THREE.PointsMaterial;
      const centre = at as unknown as ReturnType<typeof vec3>; // the typings lose the attribute's node type
      if (this.mode === 'elevation') material.colorNode = this.elevationColor(modelWorldMatrix.mul(vec4(centre, 1)).y);
      else if (colors) material.colorNode = instancedBufferAttribute(new THREE.InstancedBufferAttribute(colors.array, colors.itemSize, colors.normalized), 'vec3');
      else material.colorNode = color(own.color ?? new THREE.Color(1, 1, 1));
      const sprite = new THREE.Sprite(material);
      sprite.count = position.count;
      sprite.frustumCulled = false;
      sprite.raycast = () => {};
      sprite.userData = { helper: true, pointSprite: true }; // not part of the model: skipped by statistics and export
      points.add(sprite);
      points.layers.set(1); // the 1-pixel points hide from the camera but not from picking (raycaster layer 1)
    });
  }

  setDimensions(show: boolean): void {
    this.showDimensions = show;
    this.boxHelper.visible = show;
    this.needsRender = true;
  }

  async exportModel(format: 'stl' | 'obj', options?: ExportOptions): Promise<Blob> {
    const model = this.model;
    let meshes = 0;
    model?.traverse((object) => {
      if ((object as THREE.Mesh).isMesh && !object.userData.helper) meshes++;
    });
    if (!model || meshes === 0) throw new Error('[viewer] Only a model with surfaces can be exported; a point cloud has none.');
    // A shallow clone shares the geometry, so this costs no copy of the vertices. Both exporters
    // write geometry only, so the render mode does not matter, but its wireframe helpers must go.
    // The clone is turned so +Y up (three) becomes +Z up (the STL and OBJ convention).
    const copy = model.clone();
    const helpers: THREE.Object3D[] = [];
    copy.traverse((object) => {
      if (object.userData.helper) helpers.push(object);
    });
    for (const helper of helpers) helper.removeFromParent();
    const root = new THREE.Group();
    root.rotation.x = Math.PI / 2;
    root.scale.setScalar(options?.scale ?? 1);
    root.add(copy);
    root.updateMatrixWorld(true);
    if (format === 'stl') {
      const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
      const data = new STLExporter().parse(root, { binary: true }) as DataView;
      return new Blob([data.buffer as ArrayBuffer], { type: 'model/stl' });
    }
    const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
    return new Blob([new OBJExporter().parse(root)], { type: 'model/obj' });
  }

  setAutoRotate(on: boolean): void {
    // OrbitControls turns 30 seconds per turn at its default speed and pauses while dragged.
    this.controls.autoRotate = on && !prefersReducedMotion();
    this.needsRender = true;
  }

  zoom(factor: number): void {
    if (!(factor > 0)) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    const length = THREE.MathUtils.clamp(offset.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    this.camera.position.copy(this.controls.target).addScaledVector(offset.normalize(), length);
    this.controls.update();
    this.userMovedCamera = true;
    this.needsRender = true;
    this.emitter.emit('view-change', this.getView());
  }

  get projection(): Projection {
    return this.projectionMode;
  }

  setProjection(projection: Projection): void {
    this.projectionMode = projection;
    this.occlusionStale = true;
    this.needsRender = true;
  }

  get fov(): number {
    return this.camera.fov;
  }

  setFov(degrees: number): void {
    if (!Number.isFinite(degrees) || this.photoPose) return; // the photo sets it
    this.camera.fov = THREE.MathUtils.clamp(degrees, 20, 100);
    this.camera.updateProjectionMatrix();
    this.occlusionStale = true;
    this.needsRender = true;
  }

  get navigation(): Navigation {
    return this.navigationMode;
  }

  setNavigation(mode: Navigation): void {
    if (mode === this.navigationMode) return;
    this.navigationMode = mode;
    this.flight = null;
    this.keysDown.clear();
    const radius = this.modelSphere?.radius ?? 1;
    const position = this.camera.position;
    const direction = this.controls.target.clone().sub(position).normalize();
    // Earth: the left button slides along the ground and the right one turns; orbit the other way round.
    const earth = mode === 'earth';
    this.controls.screenSpacePanning = !earth;
    this.controls.mouseButtons = earth
      ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
      : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.touches = earth ? { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE } : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    if (this.flying) {
      this.controls.maxTargetRadius = Infinity;
      this.controls.minDistance = 0;
      this.controls.enableZoom = false;
      this.controls.stopListenToKeyEvents(); // the arrow keys fly instead of panning
      this.keepTargetClose();
    } else {
      // Orbit around the point ahead nearest the model's centre, so the model stays in reach.
      const center = this.modelSphere?.center ?? new THREE.Vector3();
      const ahead = THREE.MathUtils.clamp(center.clone().sub(position).dot(direction), radius * 0.3, this.controls.maxDistance);
      this.controls.target.copy(position).addScaledVector(direction, ahead);
      this.controls.maxTargetRadius = this.targetReach(radius);
      this.controls.minDistance = radius * 0.2;
      this.controls.enableZoom = true;
      this.controls.listenToKeyEvents(this.renderer.domElement);
    }
    this.controls.update();
    this.needsRender = true;
  }

  private get flying(): boolean {
    return this.navigationMode === 'fly' || this.navigationMode === 'helicopter';
  }

  /** How far the orbit target may stray from the model's centre: anywhere in flight, three radii over the ground in earth mode. */
  private targetReach(radius: number): number {
    return this.flying ? Infinity : this.navigationMode === 'earth' ? radius * 3 : radius;
  }

  setFlySpeed(multiple: number): void {
    if (multiple > 0) this.flySpeed = multiple;
  }

  setViewLocked(locked: boolean): void {
    this.viewLocked = locked;
    this.controls.enabled = !locked && !this.photoPose;
    this.flight = null;
    this.keysDown.clear();
  }

  /** The camera the scene is drawn and picked with: the perspective one, or the orthographic one placed to match it. */
  private activeCamera(): THREE.Camera {
    if (this.projectionMode === 'perspective' || this.flying || this.photoPose) return this.camera;
    const target = this.controls.target;
    const distance = this.camera.position.distanceTo(target);
    const half = distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    // Set back by a few radii, so nothing between the camera and the target is cut off.
    const back = (this.modelSphere?.radius ?? 1) * 4;
    const o = this.ortho;
    o.left = -half * this.camera.aspect;
    o.right = half * this.camera.aspect;
    o.top = half;
    o.bottom = -half;
    o.near = 0;
    o.far = distance + back * 2;
    o.position.copy(this.camera.position).sub(target).setLength(back).add(this.camera.position);
    o.quaternion.copy(this.camera.quaternion);
    o.updateProjectionMatrix();
    o.updateMatrixWorld();
    return o;
  }

  /** In flight the orbit target sits just ahead of the camera, so dragging turns the camera in place. */
  private keepTargetClose(): void {
    const close = (this.modelSphere?.radius ?? 1) * 0.01;
    const offset = this.controls.target.clone().sub(this.camera.position);
    if (Math.abs(offset.length() - close) < close * 0.5) return;
    this.controls.target.copy(this.camera.position).addScaledVector(offset.normalize(), close);
    this.controls.update();
  }

  /** Moves the camera by the keys held in flight and by a game controller. True when it moved. */
  private steer(delta: number): boolean {
    const pad = this.gamepadSeen ? (navigator.getGamepads?.().find((p) => p?.connected) ?? null) : null;
    const stick = (axis: number) => deadZone(pad?.axes[axis] ?? 0);
    const trigger = (button: number) => pad?.buttons[button]?.value ?? 0;
    const key = (...codes: string[]) => (codes.some((code) => this.keysDown.has(code)) ? 1 : 0);
    const target = this.controls.target;
    const position = this.camera.position;
    const turn = 2 * delta; // radians per second at full stick
    if (this.flying) {
      const forward = key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown') - stick(1);
      const right = key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft') + stick(0);
      const up = key('KeyE') - key('KeyQ') + trigger(7) - trigger(6);
      const [yaw, pitch] = [-stick(2) * turn, -stick(3) * turn];
      if (!forward && !right && !up && !yaw && !pitch) return false;
      const speed = (this.modelSphere?.radius ?? 1) * 0.5 * this.flySpeed * (key('ShiftLeft', 'ShiftRight') ? 4 : 1) * delta;
      const ahead = target.clone().sub(position);
      if (this.navigationMode === 'helicopter') {
        // Level flight: forward is the heading on the ground, also when looking straight down.
        if (Math.abs(ahead.normalize().y) > 0.999) ahead.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
        ahead.y = 0;
      }
      ahead.normalize();
      const side = ahead.clone().cross(Y_AXIS).normalize();
      const move = ahead.multiplyScalar(forward).addScaledVector(side, right).addScaledVector(Y_AXIS, up).multiplyScalar(speed);
      position.add(move);
      target.add(move);
      if (yaw || pitch) turnAround(target, position, yaw, pitch);
    } else {
      const [yaw, pitch, zoom] = [-stick(0) * turn, -stick(1) * turn, stick(3)];
      if (!yaw && !pitch && !zoom) return false;
      turnAround(position, target, yaw, pitch);
      const offset = position.clone().sub(target);
      offset.setLength(THREE.MathUtils.clamp(offset.length() * (1 + zoom * delta), this.controls.minDistance, this.controls.maxDistance));
      position.copy(target).add(offset);
    }
    this.flight = null;
    this.userMovedCamera = true;
    this.occlusionStale = true;
    return true;
  }

  playCameraPath(path: ViewState[], options?: { duration?: number; loop?: boolean; at?: number }): void {
    if (path.length < 2 || !path.every(isViewState)) return;
    const duration = Math.max(500, options?.duration ?? (path.length - 1) * 3000);
    const at = Math.min(Math.max(options?.at ?? 0, 0), 1);
    this.flight = null;
    this.userMovedCamera = true;
    this.pathPlayback = { path: structuredClone(path), duration, loop: Boolean(options?.loop), start: performance.now() - at * duration };
    this.needsRender = true;
  }

  stopCameraPath(): void {
    const playback = this.pathPlayback;
    if (!playback) return;
    this.pathPlayback = null;
    this.emitter.emit('path-progress', { t: ((performance.now() - playback.start) / playback.duration) % 1, playing: false });
    this.emitter.emit('view-change', this.getView());
  }

  setPhotoMarkers(poses: PhotoPose[] | null): void {
    if (this.photoMarkers) {
      this.photoMarkers.lines.removeFromParent();
      this.photoMarkers.lines.geometry.dispose();
      (this.photoMarkers.lines.material as THREE.Material).dispose();
      this.photoMarkers = null;
    }
    if (poses?.length) {
      const depth = (this.modelSphere?.radius ?? 1) * 0.08;
      const points: number[] = [];
      const centers: THREE.Vector3[] = [];
      for (const pose of poses) {
        const basis = photoBasis(pose);
        const apex = new THREE.Vector3(...pose.position);
        const half = Math.tan(THREE.MathUtils.degToRad(pose.fov) / 2) * depth;
        const corner = (x: number, y: number) => new THREE.Vector3(x * half * pose.aspect, y * half, -depth).applyMatrix4(basis).add(apex);
        const corners = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
        const top = new THREE.Vector3(0, half * 1.5, -depth).applyMatrix4(basis).add(apex); // shows which way is up
        corners.forEach((c, i) => points.push(...apex.toArray(), ...c.toArray(), ...c.toArray(), ...corners[(i + 1) % 4].toArray()));
        points.push(...corners[2].toArray(), ...top.toArray(), ...top.toArray(), ...corners[3].toArray());
        centers.push(new THREE.Vector3(0, 0, -depth).applyMatrix4(basis).add(apex));
      }
      const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x4cc2ff }));
      lines.visible = !this.photoPose;
      this.scene.add(lines);
      this.photoMarkers = { lines, centers };
    }
    this.needsRender = true;
  }

  showPhoto(pose: PhotoPose | null): void {
    if (pose) {
      this.beforePhoto ??= { view: this.getView(), fov: this.camera.fov };
      this.stopCameraPath();
      this.flight = null;
      this.userMovedCamera = true; // a resize must not refit the camera away from the photo
      this.photoPose = pose;
      this.placePhotoCamera();
    } else if (this.photoPose && this.beforePhoto) {
      this.photoPose = null;
      this.camera.fov = this.beforePhoto.fov;
      this.camera.updateProjectionMatrix();
      this.applyView(this.beforePhoto.view);
      this.beforePhoto = null;
    } else {
      return; // not looking through a photo: nothing to leave
    }
    this.controls.enabled = !this.viewLocked && !this.photoPose;
    if (this.photoMarkers) this.photoMarkers.lines.visible = !this.photoPose;
    this.occlusionStale = true;
    this.needsRender = true;
    this.emitter.emit('view-change', this.getView());
  }

  private placePhotoCamera(): void {
    const pose = this.photoPose;
    if (!pose) return;
    this.camera.position.set(...pose.position);
    this.camera.quaternion.setFromRotationMatrix(photoBasis(pose));
    this.camera.fov = photoFov(pose.fov, pose.aspect, this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    // The orbit target goes ahead of the photo, so the view reads sensibly (getView, the lights).
    const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.controls.target.copy(this.camera.position).addScaledVector(ahead, this.modelSphere?.radius ?? 1);
    this.keyLight.target.position.copy(this.controls.target);
    this.updateKeyLightPosition();
  }

  private pickPhotoMarker(event: PointerEvent): void {
    if (!this.photoMarkers || this.photoPose) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const camera = this.activeCamera();
    let best = -1;
    let nearest = MARKER_PICK_PX;
    this.photoMarkers.centers.forEach((center, index) => {
      const p = center.clone().project(camera);
      if (p.z > 1) return; // behind the camera
      const gap = Math.hypot(rect.left + ((p.x + 1) / 2) * rect.width - event.clientX, rect.top + ((1 - p.y) / 2) * rect.height - event.clientY);
      if (gap < nearest) [best, nearest] = [index, gap];
    });
    if (best >= 0) this.emitter.emit('photo-pick', { index: best });
  }

  async recordCameraPath(path: ViewState[], options?: { duration?: number; fps?: number }): Promise<Blob> {
    const canvas = this.renderer.domElement;
    // VP8 before VP9: VP9 is slow to encode without hardware, and a short path could end before
    // the encoder gave anything back.
    const type = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
    if (!type || !canvas.captureStream) throw new Error('[viewer] This browser cannot record video');
    if (path.length < 2 || !path.every(isViewState)) throw new Error('[viewer] A camera path needs at least two views');
    const stream = canvas.captureStream(options?.fps ?? 30);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start(250);
    try {
      await new Promise<void>((resolve) => {
        const off = this.on('path-progress', ({ playing }) => {
          if (playing) return;
          off();
          resolve();
        });
        this.playCameraPath(path, { duration: options?.duration });
      });
    } finally {
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
    }
    if (!chunks.length) throw new Error('[viewer] The browser recorded no frames; try a longer path');
    return new Blob(chunks, { type: type.split(';')[0] });
  }

  getView(): ViewState {
    return { position: toVec3(this.camera.position), target: toVec3(this.controls.target) };
  }

  setView(view: ViewState, options?: { animate?: boolean }): void {
    if (!isViewState(view)) return;
    this.userMovedCamera = true;
    if ((options?.animate ?? true) && !prefersReducedMotion()) {
      this.flight = { from: this.getView(), to: view, start: performance.now() };
    } else {
      this.flight = null;
      this.applyView(view);
      this.emitter.emit('view-change', this.getView());
    }
    this.needsRender = true;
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
    this.needsRender = true;
  }

  /**
   * Fields left out keep their current value, so `{ intensity: 2 }` changes only the
   * intensity. An `hdrUrl` wins over `preset`.
   */
  async setEnvironment(options: EnvironmentOptions): Promise<void> {
    if (this.disposed) throw new Error('[viewer] setEnvironment() called after dispose()');

    try {
      if (options.hdrUrl !== undefined) {
        const request = ++this.envRequest;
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
      throw this.fail('environment', `Failed to set environment "${options.hdrUrl ?? options.preset}"`, cause);
    }

    if (options.intensity !== undefined) this.scene.environmentIntensity = options.intensity;
    if (options.showBackground !== undefined) this.showBackground = options.showBackground;
    this.scene.background = this.showBackground && this.equirect ? this.equirect : null;
    this.needsRender = true;
  }

  setTool(tool: Tool): void {
    if (tool === this.currentTool) return;
    this.currentTool = tool;
    this.dropPending();
    this.inspected = null;
    this.inspectHeld = false;
    // The grab hand says "drag me"; a crosshair says "click a point".
    this.controls.cursorStyle = tool === 'orbit' ? 'grab' : 'auto';
    this.renderer.domElement.style.cursor = tool === 'orbit' ? '' : 'crosshair';
    if (tool !== 'orbit') this.ensureBvh();
    this.needsRender = true;
    this.emitter.emit('tool-change', { tool });
  }

  get measureKind(): MeasureKind {
    return this.kind;
  }

  setMeasureKind(kind: MeasureKind): void {
    if (kind === this.kind) return;
    this.kind = kind;
    this.dropPending();
  }

  finishMeasurement(): void {
    if (this.pending.length < MIN_POINTS[this.kind]) return;
    const points = this.pending;
    this.pending = [];
    this.hoverPoint = null;
    const world = points.map((p) => toVec3(this.toWorld(p)));
    const computed = measureResults(this.kind, world);
    this.emitter.emit('measure-progress', { kind: this.kind, points: 0 });
    this.needsRender = true;
    if (!computed) return; // Three points on one line make no circle, and so on.
    const measurement: Measurement = {
      id: `m${++this.measureCount}`,
      kind: this.kind,
      points,
      world,
      center: computed.center,
      start: points[0],
      end: points[points.length - 1],
      distance: pathLength(points),
      value: computed.results[0].value,
      results: computed.results,
    };
    this.measurements = [...this.measurements, measurement];
    this.emitter.emit('measure', structuredClone(measurement));
    this.emitter.emit('measurements-change', { measurements: this.getMeasurements() });
  }

  getMeasurements(): Measurement[] {
    return structuredClone(this.measurements);
  }

  undoMeasurement(): void {
    if (this.pending.length > 0) {
      this.pending = this.pending.slice(0, -1);
      this.emitter.emit('measure-progress', { kind: this.kind, points: this.pending.length });
    } else if (this.measurements.length > 0) {
      this.measurements = this.measurements.slice(0, -1);
      this.emitter.emit('measurements-change', { measurements: this.getMeasurements() });
    }
    this.needsRender = true;
  }

  removeMeasurement(id: string): void {
    const kept = this.measurements.filter((m) => m.id !== id);
    if (kept.length === this.measurements.length) return;
    this.measurements = kept;
    this.emitter.emit('measurements-change', { measurements: this.getMeasurements() });
    this.needsRender = true;
  }

  focusMeasurement(id: string, options?: { animate?: boolean }): void {
    const m = this.measurements.find((item) => item.id === id);
    if (!m || !this.modelSphere) return;
    const center = new THREE.Vector3(...centroid(m.world));
    const reach = Math.max(...m.world.map((p) => center.distanceTo(new THREE.Vector3(...p))), this.modelSphere.radius * 0.05);
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();
    const away = fitDistance(reach * 1.3, THREE.MathUtils.degToRad(this.camera.fov), this.camera.aspect);
    this.setView({ position: toVec3(center.clone().addScaledVector(direction, away)), target: toVec3(center) }, options);
  }

  sectionProfile(start: Vec3, end: Vec3): ProfileSegment[] {
    const along = new THREE.Vector3(end[0] - start[0], 0, end[2] - start[2]);
    const length = along.length();
    if (!this.model || !(length > 0)) return [];
    along.divideScalar(length);
    const normal = toVec3(new THREE.Vector3().crossVectors(along, new THREE.Vector3(0, 1, 0)));
    const segments: ProfileSegment[] = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const t = (p: Vec3) => (p[0] - start[0]) * along.x + (p[2] - start[2]) * along.z;
    this.model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.helper) return;
      const position = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex();
      const count = index ? index.count : position.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const [ia, ib, ic] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2];
        a.fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld);
        const piece = sliceTriangle(toVec3(a), toVec3(b), toVec3(c), start, normal);
        if (!piece) continue;
        // Only the part between the two clicked points.
        const clipped = clipProfileSegment({ t0: t(piece[0]), y0: piece[0][1], t1: t(piece[1]), y1: piece[1][1] }, length);
        if (clipped) segments.push(clipped);
      }
    });
    return segments;
  }

  setMeasurementLabels(show: boolean): void {
    this.showLabels = show;
    this.needsRender = true;
  }

  clearMeasurements(): void {
    this.dropPending();
    if (this.measurements.length > 0) {
      this.measurements = [];
      this.emitter.emit('measurements-change', { measurements: [] });
    }
    this.needsRender = true;
  }

  setPins(pins: Pin[]): void {
    this.pins.clear();
    for (const pin of pins) this.pins.set(pin.id, pin);
    this.overlay.syncPins(pins);
    if (pins.length > 0) this.ensureBvh();
    this.occlusionStale = true;
    this.needsRender = true;
  }

  addPin(pin: Pin): void {
    this.pins.set(pin.id, pin);
    this.setPins([...this.pins.values()]);
  }

  removePin(id: string): void {
    this.pins.delete(id);
    if (this.activePin === id) this.setActivePin(null);
    this.setPins([...this.pins.values()]);
  }

  setActivePin(id: string | null): void {
    this.activePin = id;
    this.overlay.setActivePin(id);
  }

  focusPin(id: string, options?: { animate?: boolean }): void {
    const pin = this.pins.get(id);
    if (!pin || !this.model || !this.modelSphere) return;
    const point = this.toWorld(pin.position);
    const normal = this.toWorldDirection(pin.normal);
    const current = this.camera.position.clone().sub(this.controls.target).normalize();
    // Mostly in front of the surface, keeping a little of the current angle so the move feels natural.
    const direction = normal.multiplyScalar(0.75).add(current.multiplyScalar(0.25)).normalize();
    const close = Math.max(this.modelSphere.radius * 1.1, this.controls.minDistance * 1.2);
    this.setView({ position: toVec3(point.clone().addScaledVector(direction, close)), target: toVec3(point) }, options);
    this.setActivePin(id);
  }

  setSection(options: SectionOptions): void {
    this.modelRoot.enabled = options.enabled;
    if (options.enabled) {
      const plane = sectionPlane(
        toVec3(this.modelBox.min),
        toVec3(this.modelBox.max),
        options.axis ?? 'y',
        options.position ?? 0.5,
        options.flip ?? false,
      );
      this.sectionPlane.normal.set(...plane.normal);
      this.sectionPlane.constant = plane.constant;
    }
    this.raycaster.firstHitOnly = !this.clipping(); // Hits on the cut-away side must be skipped.
    this.occlusionStale = true;
    this.needsRender = true;
  }

  setClipBox(options: ClipBoxOptions): void {
    this.boxRoot.enabled = options.enabled;
    this.clipBoxHelper.visible = options.enabled;
    if (options.enabled) {
      const { min, max } = clipBoxBounds(toVec3(this.modelBox.min), toVec3(this.modelBox.max), options.from ?? [0, 0, 0], options.to ?? [1, 1, 1]);
      this.clipBox.min.set(...min);
      this.clipBox.max.set(...max);
      this.clipKeep = options.keep ?? 'inside';
      boxPlanes(min, max, this.clipKeep).forEach((plane, i) => {
        this.boxRoot.clippingPlanes[i].normal.set(...plane.normal);
        this.boxRoot.clippingPlanes[i].constant = plane.constant;
      });
      this.boxRoot.clipIntersection = this.clipKeep === 'outside';
    }
    this.raycaster.firstHitOnly = !this.clipping();
    this.occlusionStale = true;
    this.needsRender = true;
  }

  private clipping(): boolean {
    return this.modelRoot.enabled || this.boxRoot.enabled;
  }

  /** Whether a world point is on the part of the model a section or clip box leaves on screen. */
  private kept(world: THREE.Vector3): boolean {
    if (this.modelRoot.enabled && this.sectionPlane.distanceToPoint(world) < 0) return false;
    return !this.boxRoot.enabled || keptByBox(toVec3(world), toVec3(this.clipBox.min), toVec3(this.clipBox.max), this.clipKeep);
  }

  screenshot(options?: ScreenshotOptions): Promise<Blob> {
    const canvas = this.renderer.domElement;
    // Render and copy in the same task: the drawing buffer is only guaranteed until it is shown.
    this.renderer.render(this.scene, this.activeCamera());
    const crop = (options?.fit === 'subject' && this.subjectRect(options.aspect ?? 4 / 3)) || {
      x: 0,
      y: 0,
      width: canvas.width,
      height: canvas.height,
    };
    const scale = options?.maxSize ? Math.min(1, options.maxSize / Math.max(crop.width, crop.height)) : 1;
    const copy = document.createElement('canvas');
    copy.width = Math.max(1, Math.round(crop.width * scale));
    copy.height = Math.max(1, Math.round(crop.height * scale));
    const context = copy.getContext('2d');
    if (context && options?.background) {
      context.fillStyle = options.background;
      context.fillRect(0, 0, copy.width, copy.height);
    }
    context?.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, copy.width, copy.height);
    return new Promise((resolve, reject) => {
      copy.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('[viewer] The browser could not encode the screenshot'))),
        options?.type ?? 'image/webp',
        options?.quality ?? 0.9,
      );
    });
  }

  turntable(options?: TurntableOptions): Promise<Blob> {
    const frames = Math.max(2, Math.round(options?.frames ?? 36));
    const aspect = options?.aspect ?? 4 / 3;
    const canvas = this.renderer.domElement;
    const target = this.controls.target.clone();
    const start = { position: this.camera.position.clone(), quaternion: this.camera.quaternion.clone() };
    const offset = start.position.clone().sub(target);
    // The camera circles the model's up axis (+Y once loaded) at the current height and distance,
    // which looks the same as the object turning on a turntable.
    const turnTo = (frame: number) => {
      this.camera.position.copy(offset).applyAxisAngle(Y_AXIS, (2 * Math.PI * frame) / frames).add(target);
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
    };

    // One crop for every frame, so the object turns in place instead of jumping about.
    let points: { x: number; y: number }[] | null = [];
    for (let frame = 0; frame < frames && points; frame++) {
      turnTo(frame);
      const corners = this.boxOnScreen(this.camera);
      points = corners ? points.concat(corners) : null;
    }
    const whole = [
      { x: 0, y: 0 },
      { x: canvas.width, y: canvas.height },
    ];
    const crop = subjectCrop(points ?? whole, canvas.width, canvas.height, aspect, points ? undefined : 0) ?? {
      x: 0,
      y: 0,
      width: canvas.width,
      height: canvas.height,
    };
    const width = Math.max(1, Math.min(options?.frameWidth ?? 400, Math.floor(MAX_WEBP_SIZE / frames), Math.round(crop.width)));
    const height = Math.max(1, Math.round(width / aspect));

    const strip = document.createElement('canvas');
    strip.width = width * frames;
    strip.height = height;
    const context = strip.getContext('2d');
    // Only the crop is rendered, at the frame's size: about ten times fewer pixels than the screen,
    // which matters on a computer without a graphics card. Every frame is drawn and copied in this
    // one task, so the screen never shows the turn or the smaller canvas.
    const size = this.renderer.getSize(new THREE.Vector2());
    const pixelRatio = this.renderer.getPixelRatio();
    this.camera.setViewOffset(canvas.width, canvas.height, crop.x, crop.y, crop.width, crop.height);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    try {
      for (let frame = 0; frame < frames; frame++) {
        turnTo(frame);
        this.renderer.render(this.scene, this.camera);
        context?.drawImage(canvas, frame * width, 0);
      }
    } finally {
      this.camera.clearViewOffset();
      this.camera.position.copy(start.position);
      this.camera.quaternion.copy(start.quaternion);
      this.camera.updateMatrixWorld();
      this.renderer.setPixelRatio(pixelRatio);
      this.renderer.setSize(size.x, size.y, false);
      this.renderer.render(this.scene, this.activeCamera());
      this.needsRender = true;
    }

    return new Promise((resolve, reject) => {
      strip.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('[viewer] The browser could not encode the turntable'))),
        options?.type ?? 'image/webp',
        options?.quality ?? 0.85,
      );
    });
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
    cancelAnimationFrame(this.hoverFrame);
    this.removeListeners();
    this.timer.dispose();
    this.resizeObserver.disconnect();
    this.controls.dispose();

    this.applyRenderMode('standard');
    disposeModel(this.modelRoot);
    this.modelRoot.clear();
    this.model = null;
    for (const material of Object.values(this.modeMaterials ?? {})) material.dispose();
    for (const helper of [this.boxHelper, this.clipBoxHelper]) {
      helper.geometry.dispose();
      (helper.material as THREE.Material).dispose();
    }
    this.setPhotoMarkers(null);
    this.shadow.dispose();
    this.replaceEnvironment(null, null);
    this.pmrem.dispose();
    this.draco?.dispose();
    this.ktx2?.dispose();
    this.overlay.dispose();

    void this.renderer.dispose(); // Asynchronous since r186; nothing here depends on it finishing.
    this.renderer.domElement.remove();
    this.emitter.clear();
  }

  // ---------------------------------------------------------------------------------------------

  private frame(time: number): void {
    this.timer.update(time);
    const now = performance.now();
    if (this.flight) {
      const t = Math.min(1, (now - this.flight.start) / FLIGHT_MS);
      const eased = easeInOutCubic(t);
      this.applyView({
        position: lerpVec3(this.flight.from.position, this.flight.to.position, eased),
        target: lerpVec3(this.flight.from.target, this.flight.to.target, eased),
      });
      if (t >= 1) {
        this.flight = null;
        this.emitter.emit('view-change', this.getView());
      }
      this.needsRender = true;
    }
    if (this.pathPlayback) {
      const { path, duration, loop, start } = this.pathPlayback;
      const elapsed = (now - start) / duration;
      const done = elapsed >= 1 && !loop;
      const t = done ? 1 : elapsed % 1;
      this.applyView(cameraPathView(path, t));
      this.emitter.emit('path-progress', { t, playing: !done });
      if (done) {
        this.pathPlayback = null;
        this.emitter.emit('view-change', this.getView());
      }
      this.needsRender = true;
    }
    const delta = this.timer.getDelta();
    const photo = this.photoPose !== null; // the camera stays put while looking through a photo
    if (this.flying && !this.flight && !photo) this.keepTargetClose();
    const steered = !this.viewLocked && !photo && this.steer(delta);
    for (const code of this.keysUp) this.keysDown.delete(code);
    this.keysUp.clear();
    if (steered) this.stopCameraPath();
    if (steered) this.needsRender = true;
    else if (this.steering) this.emitter.emit('view-change', this.getView()); // keys or sticks let go
    this.steering = steered;
    // update() returns true while damping or auto-rotate still moves the camera.
    const moved = !photo && this.controls.update(delta); // update() would turn the photo's tilt away
    if (moved) this.occlusionStale = true;
    const occlusionDue = this.occlusionStale && now - this.lastOcclusion > OCCLUSION_INTERVAL_MS;
    if (!moved && !this.needsRender && !occlusionDue) return; // Nothing changed: skip the frame.
    this.needsRender = false;
    this.renderer.render(this.scene, this.activeCamera());
    if (occlusionDue) {
      this.updateOcclusion();
      this.lastOcclusion = now;
      this.occlusionStale = moved;
    }
    this.renderOverlay();
  }

  private applyView(view: ViewState): void {
    this.camera.position.set(...view.position);
    this.controls.target.set(...view.target);
    this.controls.update();
    this.keyLight.target.position.copy(this.controls.target);
    this.updateKeyLightPosition();
  }

  private gltfLoader(manager: THREE.LoadingManager): GLTFLoader {
    // Decoders are created on the first glTF load and fetched only if a file needs them.
    this.draco ??= new DRACOLoader().setDecoderPath(`${this.decoderPath}draco/`);
    this.ktx2 ??= new KTX2Loader().setTranscoderPath(`${this.decoderPath}basis/`).detectSupport(this.renderer);
    return new GLTFLoader(manager).setDRACOLoader(this.draco).setKTX2Loader(this.ktx2).setMeshoptDecoder(MeshoptDecoder);
  }

  private listenForClicks(canvas: HTMLCanvasElement): () => void {
    const onDown = (event: PointerEvent) => {
      if (event.button === 0) this.pointerDown = { x: event.clientX, y: event.clientY, time: performance.now() };
    };
    const onUp = (event: PointerEvent) => {
      const down = this.pointerDown;
      this.pointerDown = null;
      if (!down || event.button !== 0) return;
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (moved >= CLICK_SLOP_PX || performance.now() - down.time >= CLICK_MAX_MS) return;
      if (this.currentTool === 'orbit') this.pickPhotoMarker(event);
      else this.onClick(event);
    };
    const onMove = (event: PointerEvent) => {
      if (this.currentTool === 'inspect' && !this.inspectHeld && !this.pointerDown) {
        cancelAnimationFrame(this.hoverFrame);
        const { clientX, clientY } = event;
        this.hoverFrame = requestAnimationFrame(() => this.inspectAt(clientX, clientY));
        return;
      }
      if (this.currentTool !== 'measure' || this.pending.length === 0 || this.pointerDown) return;
      cancelAnimationFrame(this.hoverFrame);
      const { clientX, clientY } = event;
      // At most one raycast per frame while the pointer moves.
      this.hoverFrame = requestAnimationFrame(() => {
        const hit = this.pick(clientX, clientY);
        this.hoverPoint = hit ? this.toModel(hit.point) : null;
        this.needsRender = true;
      });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (this.keysDown.has(event.code)) this.keysUp.add(event.code);
    };
    const onBlur = () => this.keysDown.clear();
    const onGamepad = () => {
      this.gamepadSeen = true;
    };
    const onKey = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');
      if (this.flying && !this.viewLocked && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (FLY_KEYS.has(event.code)) {
          this.keysDown.add(event.code);
          this.keysUp.delete(event.code);
          event.preventDefault();
        }
      }
      if (event.key === 'Enter' && this.currentTool === 'measure' && this.pending.length > 0) {
        this.finishMeasurement();
        return;
      }
      if (event.key !== 'Escape' || this.currentTool === 'orbit') return;
      if (this.pending.length > 0) {
        this.dropPending();
      } else {
        this.setTool('orbit');
      }
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('gamepadconnected', onGamepad);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('gamepadconnected', onGamepad);
    };
  }

  /** See ViewerOptions.cooperativeGestures. */
  private shareGesturesWithPage(container: HTMLElement, canvas: HTMLCanvasElement): () => void {
    // The browser scrolls the page on a vertical swipe and hands sideways swipes to the controls.
    canvas.style.touchAction = 'pan-y';
    this.controls.enableZoom = false;
    // Capture phase on the container: runs before OrbitControls' own listeners on the canvas.
    // With zoom off, OrbitControls leaves the wheel event alone, so the page scrolls.
    const onWheel = (event: WheelEvent) => {
      this.controls.enableZoom = event.ctrlKey || event.metaKey;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch') this.controls.enableZoom = true; // Pinch to zoom.
    };
    container.addEventListener('wheel', onWheel, { capture: true, passive: true });
    container.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => {
      container.removeEventListener('wheel', onWheel, { capture: true });
      container.removeEventListener('pointerdown', onPointerDown, { capture: true });
    };
  }

  private onClick(event: PointerEvent): void {
    if (this.currentTool === 'inspect') {
      // A click holds the point (to read or copy it); the next click lets it follow the pointer again.
      this.inspectHeld = !this.inspectHeld;
      this.inspectAt(event.clientX, event.clientY);
      return;
    }
    const hit = this.pick(event.clientX, event.clientY);
    if (!hit) return;
    const point = this.toModel(hit.point);
    if (this.currentTool === 'annotate') {
      const faceNormal = hit.face?.normal ?? new THREE.Vector3(0, 1, 0);
      const worldNormal = faceNormal.clone().transformDirection(hit.object.matrixWorld);
      // A surface seen from behind (double-sided scans) should get a pin facing the camera.
      if (worldNormal.dot(this.raycaster.ray.direction) > 0) worldNormal.negate();
      this.emitter.emit('pin-place', { position: point, normal: this.toModelDirection(worldNormal) });
      return;
    }
    const last = this.pending[this.pending.length - 1];
    if (last && distance(last, point) < (this.modelSphere?.radius ?? 1) * 1e-3) {
      // The second click of a double-click, on the same spot: it finishes a path or an area.
      if (POINTS_NEEDED[this.kind] === Number.POSITIVE_INFINITY) this.finishMeasurement();
      return;
    }
    this.pending = [...this.pending, point];
    this.needsRender = true;
    if (this.pending.length >= POINTS_NEEDED[this.kind]) this.finishMeasurement();
    else this.emitter.emit('measure-progress', { kind: this.kind, points: this.pending.length });
  }

  /** Reads the surface under a screen point for the point inspector. */
  private inspectAt(clientX: number, clientY: number): void {
    const hit = this.pick(clientX, clientY);
    if (!hit && this.inspectHeld) this.inspectHeld = false;
    this.inspected = hit ? this.describeHit(hit) : null;
    this.needsRender = true;
    this.emitter.emit('inspect', { point: this.inspected ? { ...this.inspected } : null, held: this.inspectHeld });
  }

  private describeHit(hit: THREE.Intersection): InspectedPoint {
    const normal = (hit.face?.normal ?? new THREE.Vector3(0, 1, 0)).clone().transformDirection(hit.object.matrixWorld);
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate(); // seen from behind
    return { position: this.toModel(hit.point), world: toVec3(hit.point), normal: toVec3(normal), color: this.colorAt(hit) };
  }

  /** The surface colour at a hit: material colour × vertex colour × texture, in sRGB hex. */
  private colorAt(hit: THREE.Intersection): string | null {
    const mesh = hit.object as THREE.Mesh;
    if (!mesh.isMesh || !hit.face) return null;
    const own = this.ownMaterials.get(mesh) ?? mesh.material; // the model's own, not a render mode's
    const material = (Array.isArray(own) ? own[hit.face.materialIndex] : own) as THREE.MeshStandardMaterial;
    const color = material?.color ? material.color.clone() : new THREE.Color(1, 1, 1);
    const geometry = mesh.geometry;
    const colors = geometry.getAttribute('color');
    if (colors) {
      const position = geometry.getAttribute('position');
      const { a, b, c } = hit.face;
      const local = mesh.worldToLocal(hit.point.clone());
      const weights = THREE.Triangle.getBarycoord(
        local,
        new THREE.Vector3().fromBufferAttribute(position, a),
        new THREE.Vector3().fromBufferAttribute(position, b),
        new THREE.Vector3().fromBufferAttribute(position, c),
        new THREE.Vector3(),
      );
      if (weights) {
        const vertex = (i: number) => new THREE.Color(colors.getX(i), colors.getY(i), colors.getZ(i));
        color.multiply(vertex(a).multiplyScalar(weights.x).add(vertex(b).multiplyScalar(weights.y)).add(vertex(c).multiplyScalar(weights.z)));
      }
    }
    const map = material?.map;
    if (map && hit.uv) {
      const texel = this.sampleTexture(map, hit.uv);
      if (texel) color.multiply(texel);
    }
    return `#${color.getHexString()}`;
  }

  private sampleTexture(texture: THREE.Texture, uv: THREE.Vector2): THREE.Color | null {
    let pixels = this.texturePixels.get(texture);
    if (pixels === undefined) {
      pixels = null;
      const image = texture.image as CanvasImageSource & { width: number; height: number };
      try {
        if (image?.width && image?.height) {
          // At most 1024 px wide: enough to read a colour, small enough to keep in memory.
          const k = Math.min(1, 1024 / image.width);
          const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context?.drawImage(image, 0, 0, canvas.width, canvas.height);
          pixels = context?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
        }
      } catch {
        pixels = null; // A compressed (KTX2) texture has no pixels to read here.
      }
      this.texturePixels.set(texture, pixels);
    }
    if (!pixels) return null;
    const uvCopy = uv.clone();
    texture.transformUv(uvCopy);
    const x = Math.min(pixels.width - 1, Math.max(0, Math.floor(uvCopy.x * pixels.width)));
    const y = Math.min(pixels.height - 1, Math.max(0, Math.floor(uvCopy.y * pixels.height)));
    const i = (y * pixels.width + x) * 4;
    return new THREE.Color().setRGB(pixels.data[i] / 255, pixels.data[i + 1] / 255, pixels.data[i + 2] / 255, THREE.SRGBColorSpace);
  }

  /** Forgets the measurement in progress. */
  private dropPending(): void {
    const had = this.pending.length > 0;
    this.pending = [];
    this.hoverPoint = null;
    this.needsRender = true;
    if (had) this.emitter.emit('measure-progress', { kind: this.kind, points: 0 });
  }

  /** Builds a bounding-volume tree per mesh once, so each raycast takes microseconds, not a full scan. */
  private ensureBvh(): void {
    this.model?.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geometry = mesh.geometry as BvhGeometry;
      if (!geometry.boundsTree) {
        geometry.boundsTree = new MeshBVH(geometry);
        mesh.raycast = acceleratedRaycast;
      }
    });
  }

  private pick(clientX: number, clientY: number): THREE.Intersection | null {
    if (!this.model) return null;
    this.ensureBvh();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera());
    return this.firstVisibleHit(this.raycaster.intersectObject(this.model, true));
  }

  private firstVisibleHit(hits: THREE.Intersection[]): THREE.Intersection | null {
    if (!this.clipping()) return hits[0] ?? null;
    return hits.find((hit) => this.kept(hit.point)) ?? null;
  }

  private updateOcclusion(): void {
    this.occluded.clear();
    if (!this.model || this.pins.size === 0) return;
    const tolerance = (this.modelSphere?.radius ?? 1) * 0.02;
    const orthographic = this.activeCamera() === this.ortho;
    const toCamera = this.camera.position.clone().sub(this.controls.target).normalize();
    for (const pin of this.pins.values()) {
      const point = this.toWorld(pin.position);
      // Orthographic rays all run along the view direction, from in front of the model.
      const origin = orthographic ? point.clone().addScaledVector(toCamera, (this.modelSphere?.radius ?? 1) * 4) : this.camera.position;
      const toPin = point.clone().sub(origin);
      const length = toPin.length();
      this.raycaster.set(origin, toPin.divideScalar(length));
      this.raycaster.far = length;
      const hit = this.firstVisibleHit(this.raycaster.intersectObject(this.model, true));
      if (hit && hit.distance < length - tolerance) this.occluded.add(pin.id);
    }
    this.raycaster.far = Infinity;
  }

  private renderOverlay(): void {
    const pins: PinView[] = [...this.pins.values()].map((pin) => {
      const world = this.toWorld(pin.position);
      const point = this.project(world);
      // A pin on the part a section or clip box cuts away would float in the air, so it is hidden.
      if (!this.kept(world)) point.visible = false;
      return { id: pin.id, title: pin.title, point, occluded: this.occluded.has(pin.id) };
    });
    const measures: MeasureView[] = this.measurements.flatMap((m) => this.shapeViews(m.id, measurementShapes(m, this.currentUnits)));
    if (this.showDimensions && this.model) {
      const edges = dimensionEdges(toVec3(this.modelBox.min), toVec3(this.modelBox.max), toVec3(this.camera.position));
      for (const [id, [start, end]] of Object.entries(edges)) {
        measures.push({
          id: `dimension-${id}`,
          a: this.project(new THREE.Vector3(...start)),
          b: this.project(new THREE.Vector3(...end)),
          label: this.length(distance(start, end)),
          kind: 'dimension',
        });
      }
    }
    if (this.pending.length > 0) measures.push(...this.pendingViews());
    if (this.currentTool === 'inspect' && this.inspected) {
      const at = this.project(new THREE.Vector3(...this.inspected.world));
      const k = this.currentUnits;
      const [x, y, z] = this.inspected.world;
      const label = [x, -z, y].map((v) => formatQuantity(v, 'length', k)).join(' · '); // east, north, up
      measures.push({ id: 'inspect', a: at, b: at, label: this.showLabels ? label : '', line: false, pending: !this.inspectHeld });
    }
    this.overlay.render(pins, measures);
  }

  /** Screen elements for the shapes of one measurement. */
  private shapeViews(id: string, shapes: MeasureShapes, pending = false): MeasureView[] {
    const at = (p: Vec3) => this.project(new THREE.Vector3(...p));
    const label = (text: string) => (this.showLabels ? text : '');
    return [
      ...shapes.lines.map((line, i) => ({
        id: `${id}-line${i}`,
        a: at(line.a),
        b: at(line.b),
        label: label(line.label),
        pending,
        dots: false,
        kind: line.guide ? ('guide' as const) : undefined,
      })),
      ...shapes.dots.map((dot, i) => ({ id: `${id}-dot${i}`, a: at(dot), b: at(dot), label: '', line: false })),
      ...shapes.labels.map((text, i) => ({ id: `${id}-label${i}`, a: at(text.at), b: at(text.at), label: label(text.text), line: false, dots: false, center: true })),
    ];
  }

  /** The measurement in progress: what it would measure with the pointer's point added, as it moves. */
  private pendingViews(): MeasureView[] {
    const points = this.hoverPoint ? [...this.pending, this.hoverPoint] : this.pending;
    const world = points.map((p) => toVec3(this.toWorld(p)));
    const computed = measureResults(this.kind, world);
    if (computed) return this.shapeViews('pending', measurementShapes({ kind: this.kind, world, center: computed.center, results: computed.results }, this.currentUnits), true);
    // Not a measurement yet (two points of an angle): the line so far, with the last segment's length.
    return [
      ...this.shapeViews('pending', { lines: world.slice(1).map((b, i) => ({ a: world[i], b, label: i === world.length - 2 ? this.length(distance(world[i], b)) : '' })), labels: [], dots: world }, true),
    ];
  }

  /** A length in model units, written in the current units. */
  private length(value: number): string {
    return formatQuantity(value, 'length', this.currentUnits);
  }

  private project(world: THREE.Vector3): ScreenPoint {
    const ndc = world.clone().project(this.activeCamera());
    const canvas = this.renderer.domElement;
    return {
      x: ((ndc.x + 1) / 2) * canvas.clientWidth,
      y: ((1 - ndc.y) / 2) * canvas.clientHeight,
      visible: ndc.z > -1 && ndc.z < 1,
    };
  }

  private toWorld(point: Vec3): THREE.Vector3 {
    const vector = new THREE.Vector3(...point);
    return this.model ? this.model.localToWorld(vector) : vector;
  }

  private toModel(world: THREE.Vector3): Vec3 {
    return toVec3(this.model ? this.model.worldToLocal(world.clone()) : world);
  }

  private toWorldDirection(direction: Vec3): THREE.Vector3 {
    const vector = new THREE.Vector3(...direction);
    return this.model ? vector.transformDirection(this.model.matrixWorld) : vector.normalize();
  }

  private toModelDirection(world: THREE.Vector3): Vec3 {
    const inverse = this.model ? this.model.matrixWorld.clone().invert() : new THREE.Matrix4();
    return toVec3(world.clone().transformDirection(inverse));
  }

  /** Puts the model's own materials back, then swaps in the materials of `mode`. */
  private applyRenderMode(mode: RenderMode): void {
    for (const [mesh, material] of this.ownMaterials) {
      mesh.material = material;
      for (const child of [...mesh.children]) if (child.userData.helper) mesh.remove(child);
    }
    this.ownMaterials.clear();
    if (mode === 'standard' || !this.model) {
      this.updatePointSprites();
      return;
    }
    this.modeMaterials ??= {
      // Matte and colourless, so only the shape speaks. Pushed back a little, so wireframe lines drawn
      // at the same depth win.
      clay: new THREE.MeshStandardMaterial({ color: '#b9b3aa', roughness: 0.9, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      normals: new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }),
      wire: new THREE.MeshBasicMaterial({ color: '#1d1d1f', wireframe: true, transparent: true, opacity: 0.22, depthWrite: false }),
      // Lit, so the shape still reads through the colours.
      elevation: Object.assign(new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0, side: THREE.DoubleSide }), { colorNode: this.elevationColor(positionWorld.y) }),
      elevationPoints: Object.assign(new THREE.PointsNodeMaterial({ sizeAttenuation: false }), { colorNode: this.elevationColor(positionWorld.y) }),
    };
    const materials = this.modeMaterials;
    this.model.traverse((object) => {
      const points = object as THREE.Points;
      if (points.isPoints && !points.userData.helper && mode === 'elevation') {
        this.ownMaterials.set(points, points.material);
        points.material = materials.elevationPoints;
        return;
      }
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.helper) return;
      this.ownMaterials.set(mesh, mesh.material);
      mesh.material = mode === 'normals' ? materials.normals : mode === 'elevation' ? materials.elevation : materials.clay;
      if (mode === 'wireframe') {
        const wire = new THREE.Mesh(mesh.geometry, materials.wire);
        wire.userData.helper = true; // Not part of the model: skipped by picking, statistics and export.
        wire.raycast = () => {};
        mesh.add(wire);
      }
    });
    this.updatePointSprites();
  }

  /** The canvas pixels the model covers, padded and widened to `aspect`; null if it is off screen. */
  private subjectRect(aspect: number): { x: number; y: number; width: number; height: number } | null {
    const points = this.boxOnScreen();
    const canvas = this.renderer.domElement;
    return points && subjectCrop(points, canvas.width, canvas.height, aspect);
  }

  /** The model box's corners in canvas pixels, or null when there is no model or one is behind the camera. */
  private boxOnScreen(camera: THREE.Camera = this.activeCamera()): { x: number; y: number }[] | null {
    if (!this.model) return null;
    const { min, max } = this.modelBox;
    const canvas = this.renderer.domElement;
    const points: { x: number; y: number }[] = [];
    for (const x of [min.x, max.x])
      for (const y of [min.y, max.y])
        for (const z of [min.z, max.z]) {
          const ndc = new THREE.Vector3(x, y, z).project(camera);
          if (ndc.z < -1 || ndc.z > 1) return null; // A corner behind the camera: keep the whole view.
          points.push({ x: ((ndc.x + 1) / 2) * canvas.width, y: ((1 - ndc.y) / 2) * canvas.height });
        }
    return points;
  }

  private clearTools(): void {
    this.measurements = [];
    this.pending = [];
    this.hoverPoint = null;
    this.occluded.clear();
    this.flight = null;
    this.emitter.emit('measurements-change', { measurements: [] });
  }

  /**
   * Moves the camera so the whole model fits on screen, looking at it from `direction`
   * (a unit vector from the model's centre towards the camera; it is not modified).
   */
  private placeCamera(direction: THREE.Vector3): void {
    if (!this.modelSphere) return; // Nothing to frame before the first load().
    const { center, radius } = this.modelSphere;

    const distanceToFit = fitDistance(radius, THREE.MathUtils.degToRad(this.camera.fov), this.camera.aspect);
    this.camera.position.copy(center).addScaledVector(direction, distanceToFit);

    // Scaling near and far with the model keeps depth precision usable for any model size.
    // near comes from the radius, not the distance: a narrow container moves the camera back,
    // and a near plane taken from that distance could cut into the model when zooming in.
    this.camera.near = radius / 100;
    this.camera.far = distanceToFit * 100;
    this.camera.updateProjectionMatrix();

    this.controls.target.copy(center);
    // The target may move at most one radius from the centre, so panning cannot lose the model.
    this.controls.cursor.copy(center);
    this.controls.maxTargetRadius = this.targetReach(radius);
    this.controls.minDistance = this.flying ? 0 : radius * 0.2;
    this.controls.maxDistance = distanceToFit * 5;
    this.controls.update();

    this.keyLight.target.position.copy(center);
    this.lightDistance = distanceToFit;
    this.updateKeyLightPosition();

    // load() hands the framing back to the viewer until the user moves again.
    this.userMovedCamera = false;
    this.needsRender = true;
  }

  private updateKeyLightPosition(): void {
    this.keyLight.position
      .copy(this.keyLight.target.position)
      .addScaledVector(this.keyLightDirection, this.lightDistance);
  }

  private applyPreset(preset: EnvironmentPreset): void {
    this.envRequest++;
    if (preset === 'none') {
      this.replaceEnvironment(null, null);
      return;
    }
    if (preset === 'room') {
      const room = new RoomEnvironment();
      const target = this.pmrem.fromScene(room, 0.04);
      room.dispose(); // Only needed to bake the PMREM, which is now a separate texture.
      this.replaceEnvironment(target, null);
      return;
    }
    const scene = preset === 'studio' ? studioScene() : outdoorScene();
    const target = this.pmrem.fromScene(scene, 0.04);
    disposeScene(scene);
    this.replaceEnvironment(target, null);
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
    this.needsRender = true;
  }

  /** Reports a failure to listeners and returns the Error the caller should reject with. */
  private fail(code: ViewerErrorCode, message: string, cause: unknown): Error {
    const reason = cause instanceof Error ? `: ${cause.message}` : '';
    const fullMessage = `${message}${reason}`;
    this.emitter.emit('error', { code, message: fullMessage, httpStatus: httpStatusOf(cause), cause });
    return new Error(fullMessage, { cause });
  }
}

function toVec3(vector: THREE.Vector3): Vec3 {
  return [vector.x, vector.y, vector.z];
}
