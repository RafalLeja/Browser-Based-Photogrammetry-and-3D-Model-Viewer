/**
 * Public API contract of the viewer.
 * Units: positions and distances are in model units. A glTF model is in metres (1 unit = 1 m);
 * a photogrammetry scan gets its scale (metres per unit) once its real size is known.
 * No Three.js types appear here on purpose: the frontend must not depend on three.
 */

export type Vec3 = [number, number, number];

export type RendererBackend = 'webgpu' | 'webgl2';

export type ToneMappingName = 'neutral' | 'aces' | 'agx' | 'none';

export type EnvironmentPreset = 'room' | 'studio' | 'outdoor' | 'none';

/**
 * 'distance': two clicks give a length. 'angle': three clicks give the angle at the second.
 * 'height': two clicks give how high one is above the other, and how far apart on the level.
 */
export type MeasureTool = 'distance' | 'angle' | 'height';

/** How lengths are written: 'auto' picks millimetres, centimetres or metres by size. */
export type LengthUnit = 'auto' | 'm' | 'cm' | 'mm';

export interface Units {
  /** Metres per model unit: 1 for a model in metres, null while a scan's real size is unknown. */
  scale: number | null;
  unit: LengthUnit;
}

export interface ViewerOptions {
  /** Force the WebGL 2 backend even when WebGPU is available (to test the fallback). */
  forceWebGL?: boolean;
  /** Environment applied right after creation. Default: { preset: 'room' }. */
  environment?: EnvironmentOptions;
}

export interface ModelInfo {
  url: string;
  triangles: number;
  /** Points of a point cloud; 0 for a model with a surface. */
  points: number;
  /** Bounding-box size in model units; times `units.scale` it is metres. */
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
   * Metres per model unit, so ruler labels read real lengths. Default 1 (the glTF convention).
   * Null for a scan whose real size is not known yet: labels then read plain units.
   */
  unitScale?: number | null;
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

/** A point on screen, in CSS pixels from the canvas's top-left corner. */
export interface ScreenPoint {
  x: number;
  y: number;
  /** False when the point is behind the camera. */
  visible: boolean;
}

/** Where the camera is and what it looks at, for coming back later or for a link. */
export interface CameraView {
  /** The camera, in the file's own coordinates, like pins. */
  position: Vec3;
  /** The point in the middle of the picture, in the same coordinates. */
  target: Vec3;
  /** Width ÷ height of the canvas the view was taken on. */
  aspect: number;
}

/** A straight cut through the model that shows its inside. */
export interface Section {
  /** The direction the cut runs across, on the upright model: 'y' is its height. */
  axis: 'x' | 'y' | 'z';
  /** Where the cut is, from 0 (the low end of the model along the axis) to 1 (its high end). */
  position: number;
  /** Keep the part above `position` instead of the part below it. Default false. */
  flip?: boolean;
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
}

/**
 * What failed:
 * - 'load': a model could not be downloaded or read.
 * - 'environment': an HDR environment could not be downloaded or read.
 * - 'device-lost': the browser took the GPU away, and the viewer has stopped drawing.
 */
export type ViewerErrorCode = 'load' | 'environment' | 'device-lost';

export interface ViewerEvents {
  progress: { url: string; loaded: number; total: number | null };
  loaded: ModelInfo;
  /** `httpStatus` is set when a download failed with an HTTP status, e.g. 404. */
  error: { code: ViewerErrorCode; message: string; httpStatus?: number; cause?: unknown };
  /**
   * A finished ruler line: points in the file's own coordinates, lengths in model units.
   * `surfaceDistance` follows the surface between the points, like a tape measure laid on it;
   * null on a point cloud and from the face of a cross-section, which have no surface to lay it on.
   */
  measure: { start: Vec3; end: Vec3; distance: number; surfaceDistance: number | null };
  /**
   * A finished angle: points in the file's own coordinates, the corner is the second. Degrees
   * between the arms to the first and third point; real degrees even before calibration.
   */
  angle: { points: [Vec3, Vec3, Vec3]; degrees: number };
  /**
   * A finished height: points in the file's own coordinates; `height` (vertical) and `run`
   * (level) in model units, `slope` in degrees above level. Vertical is the viewer's up, so it
   * is only as true as the model's `up` (LoadOptions) or the file's own orientation.
   */
  height: { start: Vec3; end: Vec3; height: number; run: number; slope: number };
  /**
   * Clicks so far of a measurement still waiting for its last one; 0 once none is started (it
   * finished, was cleared, or the tool changed). For prompts such as "click the corner".
   */
  pending: { tool: MeasureTool; points: number };
  /** A pin was clicked, or activated with the keyboard. */
  'pin-click': { id: string };
  /**
   * While pin placing is on, the model was clicked: the surface point and its normal, in the
   * file's own coordinates. The page decides what to do, usually addPin() with a title.
   */
  'pin-place': { position: Vec3; normal: Vec3 };
}

export type Unsubscribe = () => void;

export interface Viewer {
  /** Which GPU backend is actually in use. */
  readonly backend: RendererBackend;
  /**
   * Load a .glb/.gltf, replacing the current model, and frame the camera on it.
   * A newer load() or dispose() cancels this one: the promise then rejects with an Error
   * whose `name` is 'AbortError', and no `error` event is emitted.
   */
  load(url: string, options?: LoadOptions): Promise<ModelInfo>;
  /** Move the camera back to the default view of the current model. */
  resetView(): void;
  /** The camera as it is now, to save or to share. Null before the first load(). */
  getView(): CameraView | null;
  /**
   * Put the camera in a view from getView(), at once. On a canvas of another shape it steps back
   * or comes closer, so the same part of the model fits. Does nothing before the first load().
   */
  setView(view: CameraView): void;
  /**
   * Slowly turn the camera around the point it looks at. It pauses while the user drags, and
   * swings back the other way where the model is in the way.
   */
  setAutoRotate(on: boolean): void;
  /**
   * Cut the model open with a plane, or show all of it again with null. Clicks, pins, the camera
   * and the shadow then keep to the part that is left. The cut stays on when a model is loaded.
   */
  setSection(section: Section | null): void;
  /** Partial update: only the given fields change. */
  setLighting(update: LightingUpdate): void;
  /** Change image-based lighting / background. Resolves when the new environment is active. */
  setEnvironment(options: EnvironmentOptions): Promise<void>;
  /**
   * Turn measuring on/off. While on, clicks on the model set points. The 'distance' tool (the
   * default) finishes a line every second click, with its straight length, and its length over
   * the surface where that is longer. The 'angle' tool finishes every third click, with the
   * angle at the second point. The 'height' tool finishes every second click, with the height
   * between the points and their level distance. Turning it off, or changing the tool, drops a started
   * measurement and keeps the finished ones.
   */
  enableMeasure(on: boolean, tool?: MeasureTool): void;
  /** Remove every measurement, and one that was started. load() does this too. */
  clearMeasurements(): void;
  /** How ruler labels write lengths. Partial update: `{ unit: 'cm' }` keeps the scale. */
  setUnits(units: Partial<Units>): void;
  readonly units: Units;
  /** While on, a click on the model (not a drag) emits 'pin-place'. */
  enablePinPlacing(on: boolean): void;
  /**
   * Replace all pins. They are drawn as numbered buttons in list order, follow the model as the
   * camera moves, and dim while the model hides them.
   */
  setPins(pins: Pin[]): void;
  /** Add a pin, or replace the one with the same id. */
  addPin(pin: Pin): void;
  removePin(id: string): void;
  /** Highlight one pin, or none. */
  setActivePin(id: string | null): void;
  /**
   * Fly the camera to a pin, facing its surface, and highlight it. The camera stays outside the
   * model on the way, and looks from the side where nothing hides the pin.
   */
  focusPin(id: string): void;

  /**
   * Where a point of the model, in the file's own coordinates (like pins), appears on the
   * canvas, for example to place the page's own label there. Null before the first load().
   */
  toScreen(point: Vec3): ScreenPoint | null;
  /** Subscribe to an event. Returns a function that unsubscribes. */
  on<K extends keyof ViewerEvents>(type: K, handler: (event: ViewerEvents[K]) => void): Unsubscribe;
  /** Stop rendering, free GPU memory, remove listeners and the canvas. */
  dispose(): void;
}
