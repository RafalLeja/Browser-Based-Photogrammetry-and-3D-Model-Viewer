/**
 * Public API contract of the viewer.
 * Units: positions and distances are in model units. A model in metres (the glTF convention) has
 * a unit scale of 1; a photogrammetry scan gets its scale once its real size is known.
 * No Three.js types appear here on purpose: the frontend must not depend on three.
 */
import type { Quantity, Units } from './units';

export type { LengthUnit, Quantity, Units } from './units';

export type Vec3 = [number, number, number];

export type RendererBackend = 'webgpu' | 'webgl2';

export type ToneMappingName = 'neutral' | 'aces' | 'agx' | 'none';

/** 'studio' (soft boxes), 'outdoor' (sky and sun) and 'room' are generated, so they need no download. */
export type EnvironmentPreset = 'room' | 'studio' | 'outdoor' | 'none';

export interface ViewerOptions {
  /** Force the WebGL 2 backend even when WebGPU is available (to test the fallback). */
  forceWebGL?: boolean;
  /** Environment applied right after creation. Default: { preset: 'room' }. */
  environment?: EnvironmentOptions;
  /**
   * Folder (URL, ending in '/') with the Draco and Basis decoders, copied there by
   * `npm run decoders`. Fetched only when a model uses those compressions. Default '/decoders/'.
   */
  decoderPath?: string;
  /** Accessible name of the 3D view for screen readers. Default '3D model viewer'. */
  label?: string;
  /**
   * Share gestures with the page around the viewer, for a model inside a longer page (a landing
   * page, an embed): the wheel zooms only with Ctrl or ⌘ held (a trackpad pinch counts), so a
   * plain scroll moves the page, and on touch screens a vertical swipe scrolls the page while a
   * sideways swipe turns the model and a pinch zooms. Default false: the viewer owns every gesture.
   */
  cooperativeGestures?: boolean;
}

/**
 * What a click on the model does:
 * - 'orbit': nothing, dragging turns the camera (the default),
 * - 'measure': clicks measure what `setMeasureKind` chose (a distance by default),
 * - 'annotate': a click reports the surface point as a 'pin-place' event,
 * - 'inspect': the point under the pointer is reported as 'inspect' events; a click holds it.
 */
export type Tool = 'orbit' | 'measure' | 'annotate' | 'inspect';

/** What the point inspector reads at a point of the surface. */
export interface InspectedPoint {
  /** In model space. */
  position: Vec3;
  /** In the world frame (Y up). */
  world: Vec3;
  /** Surface direction, in the world frame. */
  normal: Vec3;
  /** The surface colour there (material, vertex colour and texture), as #rrggbb; null for none. */
  color: string | null;
}

/** A piece of a vertical cross-section: `t` along the profile line from its start, `y` the height (model units). */
export interface ProfileSegment {
  t0: number;
  y0: number;
  t1: number;
  y1: number;
}

/**
 * What the measure tool measures:
 * - 'distance': two points, the straight line between them,
 * - 'path': points along a line (finished with Enter or a double-click), each segment and the total,
 * - 'height': two points, the vertical difference,
 * - 'angle': three points, the angle at the middle one,
 * - 'area': the points around a surface (finished with Enter or a double-click),
 * - 'circle': three points on a rim, its centre, radius and circumference,
 * - 'point': one point, its position,
 * - 'azimuth': two points, the bearing from the first to the second, clockwise from north (-Z),
 * - 'profile': two points, the vertical cross-section of the surface between them (`sectionProfile`).
 */
export type MeasureKind = 'distance' | 'path' | 'height' | 'angle' | 'area' | 'circle' | 'point' | 'azimuth' | 'profile';

/** One number a measurement gives, in model units (lengths, areas) or degrees (angles). */
export interface MeasureResult {
  name: string;
  value: number;
  quantity: Quantity;
}

export interface Measurement {
  id: string;
  kind: MeasureKind;
  /** The clicked points on the surface, in model space. */
  points: Vec3[];
  /** The same points in the world frame: Y up, -Z north. Heights and bearings use this frame. */
  world: Vec3[];
  /** A circle's centre, in the world frame. */
  center?: Vec3;
  /** First and last point, in model space. */
  start: Vec3;
  end: Vec3;
  /** Length of the line through the points, in model units. */
  distance: number;
  /** The main result (the first of `results`). */
  value: number;
  results: MeasureResult[];
}

/** A camera placement: where it is and what it looks at, in world space. */
export interface ViewState {
  position: Vec3;
  target: Vec3;
}

export type SectionAxis = 'x' | 'y' | 'z';

export interface SectionOptions {
  enabled: boolean;
  axis?: SectionAxis;
  /** Where the cut lies across the model, from 0 (its low side) to 1 (its high side). */
  position?: number;
  /** Keep the other side of the cut. */
  flip?: boolean;
}

/** Perspective, or orthographic: no foreshortening, so parallel edges stay parallel and sizes compare across the view. */
export type Projection = 'perspective' | 'orthographic';

/**
 * 'orbit' turns around the model. 'fly' moves the camera itself: W A S D or the arrow keys
 * move, Q and E go down and up, dragging looks around, Shift goes faster. 'helicopter' flies
 * level: W and S keep the height. 'earth' slides over the ground: dragging pans along the
 * floor, right-dragging turns, scrolling zooms towards the pointer.
 */
export type Navigation = 'orbit' | 'fly' | 'helicopter' | 'earth';

/** How bigger points of a point cloud are drawn. */
export type PointShape = 'square' | 'round';

/** 'inside' keeps only what is in the clip box; 'outside' cuts the box away. */
export type ClipKeep = 'inside' | 'outside';

export interface ClipBoxOptions {
  enabled: boolean;
  /**
   * The box's low and high corners as fractions of the model's bounding box on each axis
   * (x, y, z): [0, 0, 0] to [1, 1, 1] is the whole model.
   */
  from?: Vec3;
  to?: Vec3;
  /** Default 'inside'. */
  keep?: ClipKeep;
}

export interface ScreenshotOptions {
  /** Image type for canvas.toBlob, e.g. 'image/webp' (default) or 'image/png'. */
  type?: string;
  quality?: number;
  /** Longest side of the image in pixels. Default: the canvas size. */
  maxSize?: number;
  /**
   * 'view' (default) keeps the whole canvas. 'subject' crops to the model, padded and widened to
   * `aspect`, so it fills the picture: what a cover image or a catalogue photo needs.
   */
  fit?: 'view' | 'subject';
  /** Width divided by height of a 'subject' crop. Default 4 / 3. */
  aspect?: number;
  /** CSS colour behind the model. Default none: transparent where the format allows, black in JPEG. */
  background?: string;
}

export interface TurntableOptions {
  /** Frames for one full turn. Default 36, 10 degrees apart, like a product spin. */
  frames?: number;
  /** Width of each frame in pixels, at most the model's size on screen. Default 400. */
  frameWidth?: number;
  /** Width divided by height of each frame. Default 4 / 3, the shape of a collection card. */
  aspect?: number;
  /** Image type for canvas.toBlob. Default 'image/webp'. */
  type?: string;
  quality?: number;
}

export interface ExportOptions {
  /** Multiplies every coordinate: 1000 turns metres into the millimetres 3D printers expect. Default 1. */
  scale?: number;
}

/** What a loaded model is made of. */
export interface ModelStats {
  meshes: number;
  /** Point clouds (a PLY without faces). */
  points: number;
  vertices: number;
  materials: number;
  textures: number;
  /** Longest side of the largest texture, in pixels; 0 without textures. */
  maxTextureSize: number;
  /** Whether colour is stored per vertex, as photogrammetry meshes usually do. */
  vertexColors: boolean;
}

/**
 * How surfaces are drawn: 'standard' with their own materials, 'clay' as matte grey to read the
 * shape without colour, 'wireframe' as clay with the triangle edges, 'normals' coloured by
 * surface direction, 'elevation' coloured by height (point clouds too; ELEVATION_COLORS from
 * low to high). Point clouds keep their colours in the other modes.
 */
export type RenderMode = 'standard' | 'clay' | 'wireframe' | 'normals' | 'elevation';

export interface ModelInfo {
  url: string;
  triangles: number;
  stats: ModelStats;
  /** Bounding-sphere radius in world units; useful to scale UI hints. */
  radius: number;
  /** Bounding-box size in model units. True metres once the pipeline outputs real scale (W05). */
  size: Vec3;
  /** Bounding-box centre in model units. */
  center: Vec3;
}

/** 'gltf' covers .glb and .gltf. 'ply' is what the photogrammetry pipeline exports today. */
export type ModelFormat = 'gltf' | 'ply';

export interface LoadOptions {
  /**
   * File format. Default: 'ply' when the URL path ends in .ply, otherwise 'gltf'.
   * Needed for URLs without an extension, such as a blob: URL of a dropped file.
   */
  format?: ModelFormat;
  /**
   * The model's up direction in its own coordinates (any length). The viewer turns the model
   * so this points up. For scans that are not +Y up yet: COLMAP output has +Y pointing down,
   * so `[0, -1, 0]` flips it. Pins and distances stay in the file's own coordinates.
   */
  up?: Vec3;
  /**
   * Metres per model unit, so labels read real lengths; null for a scan whose real size is not
   * known yet (labels then read plain units). Left out, the current units stay (1 at first).
   */
  unitScale?: number | null;
  /** Shorthand for `unitScale`: true is 1, false is null. */
  trueScale?: boolean;
  /** Extra HTTP request headers, for example `{ Authorization: 'Bearer <token>' }`. */
  headers?: Record<string, string>;
  /** Send cookies with a cross-origin request. Default false. */
  withCredentials?: boolean;
}

export interface KeyLightOptions {
  intensity: number;
  /** CSS colour string, e.g. '#ffffff'. */
  color: string;
  /** Direction the light comes FROM (does not need to be normalised). */
  direction: Vec3;
}

export interface GroundShadowOptions {
  /** 0 hides the shadow, 1 is the darkest. Default 0.5. */
  opacity: number;
}

export interface LightingUpdate {
  exposure?: number;
  toneMapping?: ToneMappingName;
  keyLight?: Partial<KeyLightOptions>;
  /** Soft shadow on the ground under the model. */
  groundShadow?: Partial<GroundShadowOptions>;
}

export interface EnvironmentOptions {
  /** URL of an equirectangular .hdr file. Takes precedence over preset. */
  hdrUrl?: string;
  preset?: EnvironmentPreset;
  /** Multiplier for image-based lighting strength. Default 1. */
  intensity?: number;
  /** Show the HDR panorama behind the model. Default false: the canvas is transparent. */
  showBackground?: boolean;
}

export interface Pin {
  /** Backend annotation id. */
  id: string;
  /** Point on the surface, in model space. */
  position: Vec3;
  /** Surface normal at that point, in model space. */
  normal: Vec3;
  title: string;
  text?: string;
  /** A category for styling: the overlay copies it to the pin's data-kind attribute. */
  kind?: string;
}

/**
 * What failed:
 * - 'load': a model could not be downloaded or read.
 * - 'environment': an HDR environment could not be downloaded or read.
 * - 'device-lost': the browser took the GPU away, and the viewer has stopped drawing.
 */
export type ViewerErrorCode = 'load' | 'environment' | 'device-lost';

/**
 * Where a photo was taken, in model space: the camera centre, the three.js camera's orientation
 * row by row (its columns are the camera's right, up and back directions), the vertical field of
 * view in degrees and the photo's width / height.
 */
export interface PhotoPose {
  position: Vec3;
  rotation: number[];
  fov: number;
  aspect: number;
}

export interface ViewerEvents {
  progress: { url: string; loaded: number; total: number | null };
  loaded: ModelInfo;
  /** `httpStatus` is set when a download failed with an HTTP status, e.g. 404. */
  error: { code: ViewerErrorCode; message: string; httpStatus?: number; cause?: unknown };
  /** A measurement was completed. */
  measure: Measurement;
  /** In the 'inspect' tool: the point under the pointer (null off the model), and whether a click holds it. */
  inspect: { point: InspectedPoint | null; held: boolean };
  /** A point was added to, or removed from, the measurement in progress. */
  'measure-progress': { kind: MeasureKind; points: number };
  /** The list of measurements changed (added, undone or cleared). */
  'measurements-change': { measurements: Measurement[] };
  /** The active tool changed, for example after Escape. */
  'tool-change': { tool: Tool };
  /** A pin label was clicked or activated with the keyboard. */
  'pin-click': { id: string };
  /** In the 'annotate' tool, the surface point the user clicked, in model space. */
  'pin-place': { position: Vec3; normal: Vec3 };
  /** The user finished moving the camera, or a camera flight ended. */
  'view-change': ViewState;
  /** The camera moved, on every frame it moves (drags, flights, damping): for linking two views. */
  'camera-move': ViewState;
  /** A camera path playing: how far along it is (0 to 1); `playing` is false once it ends or stops. */
  'path-progress': { t: number; playing: boolean };
  /** A photo's camera marker (setPhotoMarkers) was clicked: its index in the poses given. */
  'photo-pick': { index: number };
}

export type Unsubscribe = () => void;

export interface Viewer {
  /** Which GPU backend is actually in use. */
  readonly backend: RendererBackend;
  /**
   * Load a .glb/.gltf/.ply, replacing the current model, and frame the camera on it.
   * A newer load() or dispose() cancels this one: the promise then rejects with an Error
   * whose `name` is 'AbortError', and no `error` event is emitted.
   */
  load(url: string, options?: LoadOptions): Promise<ModelInfo>;
  /** Move the camera back to the default view of the current model. */
  resetView(): void;
  /** Slowly turn the camera around the model. It pauses while the user drags. */
  setAutoRotate(on: boolean): void;
  /** Partial update: only the given fields change. */
  setLighting(update: LightingUpdate): void;
  /** Change image-based lighting / background. Resolves when the new environment is active. */
  setEnvironment(options: EnvironmentOptions): Promise<void>;
  /** Move the camera closer (factor < 1) or further away (factor > 1). */
  zoom(factor: number): void;
  /** Current camera placement, for example to share it in a link. */
  getView(): ViewState;
  /** Move the camera; animated unless `animate` is false or the user prefers reduced motion. */
  setView(view: ViewState, options?: { animate?: boolean }): void;
  /**
   * Flies the camera along a path through keyframes (at least two), passing each in turn.
   * `duration` in milliseconds (default 3 s a leg); `at` starts part-way (0 to 1). Any pointer,
   * key or controller input stops it.
   */
  playCameraPath(path: ViewState[], options?: { duration?: number; loop?: boolean; at?: number }): void;
  /** Stops a playing camera path where it is. */
  stopCameraPath(): void;
  /** Draws a small camera where each photo was taken; a click on one emits 'photo-pick'. null removes them. */
  setPhotoMarkers(poses: PhotoPose[] | null): void;
  /**
   * Looks through a photo's camera: its place, direction and tilt, with the field of view that
   * shows the whole photo centred in the view (as CSS `object-fit: contain` draws it). The camera
   * stays there until null, which returns to the view from before.
   */
  showPhoto(pose: PhotoPose | null): void;
  /**
   * Plays a camera path once and records the 3D view as a video (WebM, or MP4 where only that
   * records). Labels and pins drawn over the view are not in it.
   */
  recordCameraPath(path: ViewState[], options?: { duration?: number; fps?: number }): Promise<Blob>;
  /** Choose what a click on the model does. Escape returns to 'orbit'. */
  setTool(tool: Tool): void;
  readonly projection: Projection;
  /** Orthographic needs orbiting: while flying the view stays in perspective. */
  setProjection(projection: Projection): void;
  /** The vertical field of view in degrees. */
  readonly fov: number;
  /** Sets the vertical field of view, 20 to 100 degrees (default 45). */
  setFov(degrees: number): void;
  readonly navigation: Navigation;
  /** Orbit or fly. A game controller steers in both: in orbit the left stick turns and the right stick zooms; in flight the left stick moves and the right stick looks, with the triggers for down and up. */
  setNavigation(mode: Navigation): void;
  /** Flying speed as a multiple of the default, which crosses the model in about four seconds. */
  setFlySpeed(multiple: number): void;
  /** Holds the camera still: pointer, keys and controller no longer move it. The tools still work. */
  setViewLocked(locked: boolean): void;
  /** The heights the elevation colours span, as fractions of the model's height (default 0 to 1). */
  setElevationRange(from: number, to: number): void;
  /** Point size in pixels for point clouds, 1 to 10 (default 1). */
  setPointSize(pixels: number): void;
  setPointShape(shape: PointShape): void;
  readonly tool: Tool;
  /** Choose what the measure tool measures. A measurement in progress is dropped. */
  setMeasureKind(kind: MeasureKind): void;
  readonly measureKind: MeasureKind;
  /** Finish a path or an area with the points clicked so far (Enter or a double-click does too). */
  finishMeasurement(): void;
  getMeasurements(): Measurement[];
  /** Remove the newest point of the measurement in progress, or else the newest measurement. */
  undoMeasurement(): void;
  removeMeasurement(id: string): void;
  clearMeasurements(): void;
  /** Fly the camera to a measurement. */
  focusMeasurement(id: string, options?: { animate?: boolean }): void;
  /**
   * The vertical cross-section of the surface along a line, between two world points (as a
   * 'profile' measurement's `world`): where a vertical plane through them cuts the model.
   */
  sectionProfile(start: Vec3, end: Vec3): ProfileSegment[];
  /** Show or hide the measurement labels on the model; the lines stay. */
  setMeasurementLabels(show: boolean): void;
  /** Replace all pins. Pins are drawn as numbered labels in list order. */
  setPins(pins: Pin[]): void;
  addPin(pin: Pin): void;
  removePin(id: string): void;
  /** Highlight one pin (or none). */
  setActivePin(id: string | null): void;
  /** Fly the camera to a pin (animated unless `animate` is false) and highlight it. */
  focusPin(id: string, options?: { animate?: boolean }): void;
  /** Look at the whole model from `direction` (from its centre towards the camera; any length). */
  viewFrom(direction: Vec3, options?: { animate?: boolean }): void;
  /** How labels write lengths: the scale (metres per model unit) and the unit. Partial update. */
  setUnits(units: Partial<Units>): void;
  readonly units: Units;
  /** Draw surfaces with their own materials, as clay, as wireframe or by surface direction. */
  setRenderMode(mode: RenderMode): void;
  readonly renderMode: RenderMode;
  /** Show the bounding box with its width, depth and height labelled. */
  setDimensions(show: boolean): void;
  /**
   * The current model as a file: binary STL for 3D printing, or OBJ (with vertex colours). Turned
   * to Z up, as both formats expect. Rejects for a point cloud, which has no surface.
   */
  exportModel(format: 'stl' | 'obj', options?: ExportOptions): Promise<Blob>;
  /** Cut the model open with a plane, to look inside. */
  setSection(options: SectionOptions): void;
  /** Clips the model to a box (or cuts a box out of it), drawn as an outline. Works with a section. */
  setClipBox(options: ClipBoxOptions): void;
  /** The current view as an image, without pins and labels. */
  screenshot(options?: ScreenshotOptions): Promise<Blob>;
  /**
   * One turn around the model, from the current height and distance, as frames side by side in one
   * image. The view on screen does not move.
   */
  turntable(options?: TurntableOptions): Promise<Blob>;
  /** Subscribe to an event. Returns a function that unsubscribes. */
  on<K extends keyof ViewerEvents>(type: K, handler: (event: ViewerEvents[K]) => void): Unsubscribe;
  /** Stop rendering, free GPU memory, remove listeners and the canvas. */
  dispose(): void;
}
