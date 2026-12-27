# Viewer

A framework-free 3D model viewer built with Three.js. It shows the models produced by our photogrammetry pipeline (GLB, or the PLY mesh the pipeline exports today), with PBR lighting, HDR environments and a soft contact shadow. It has measuring tools (distance, angle, height), a cross-section that cuts the model open, annotation pins with a guided tour through them, and links that open a model in a given view, light and cut. The web frontend embeds it through a small API, so the frontend never depends on Three.js types.

## Requirements

- Node.js `>=22.18.0`. The unit tests run TypeScript files directly, which needs Node 22.18 or newer.
- A browser with WebGPU. Browsers without it fall back to WebGL 2 automatically.

## Run it

```powershell
npm ci
npm run dev         # Dev server. The viewer page is http://localhost:5173/viewer
npm test            # Unit tests, with Node's built-in test runner
npm run typecheck   # Type-check the source and the tests
npm run build       # Type-check, then build into dist/
npm run check       # Type-check, tests and build. Run it before committing.
npm run e2e         # Browser tests with Playwright: the pages, the 3D behaviour and the viewer page
```

`index.html` is the frontend's entry page (React). Its `/viewer` route, in `src/pages/viewerpage.tsx`, embeds the viewer.

On the viewer page:

- Add `?webgl` to the URL to force the WebGL 2 fallback.
- Drop a `.glb`, `.gltf` or `.ply` file anywhere on the page to open it; other files are refused with a message. This is the quickest way to test a pipeline export. A dropped `.ply` is flipped with `up: [0, -1, 0]`, because COLMAP's +Y points down.
- The model "eagle (pipeline PLY)" is Rafał's pipeline output (`public/models/eagle-dense.ply`, 3.2 million triangles). Its `up` is the normal of the ground it stands on, measured with PCA, so it stands level.
- Open `/viewer?model=errorTest` to see how a failed load looks: that model's file is missing on purpose.

## The viewer page

![The viewer page: model chip, step hint, panel and tool dock](../docs/images/viewer/w07/viewer-page.png)

- **Model chip** (top left): the model's name, its triangles (points for a point cloud), its real size ("Size not set" for a scan until it is calibrated) and the renderer in use (WebGPU or WebGL 2).
- **Tool dock** (bottom): Move, Distance, Angle, Height and Pin, then Reset view, Auto-turn, Fullscreen, Panel and Help. Hover a button to see its name and key.
- **Hint** (top): what to click next while a tool is on.
- **Panel** (right, a bottom sheet on phones): three tabs. The left and right arrow keys move between the tabs.
  - **Scene**: the model picker, Copy link to this view, the cross-section (None, Left to right, Bottom to top or Back to front, then Cut position and Keep the other side), the environment (Studio HDR, Studio, Outdoor, Room or None), Show background (Studio HDR only), environment strength, exposure, tone mapping, key light strength and colour, and ground shadow.
  - **Measure**: every result, newest first. "Show lengths in" picks mm, cm or m once the real size is set. Under Real size, type the real length of the last distance (for example "30 cm") and press Apply to scale the scan. Clear all removes every line.
  - **Pins**: each pin with its number, title and note. Click a pin to fly the camera to it, or delete one or all of them. Start tour leads through them.
  - Choosing a measuring tool opens the Measure tab; choosing Pin opens the Pins tab. Opening another model clears measurements and pins.
- **Guided tour**: a card with the title and note of one pin at a time. Previous and Next fly the camera to the pin before or after it; the focus is on Next, so Enter alone goes through the tour. A click on any pin makes it the current stop. The tour starts with the Move tool and Auto-turn off, and closes the bottom sheet on phones. It ends with Finish, the close button, Esc, another tool, or another model.
- **States**: a loading bar while a model downloads; a card with Try again, Choose another model and Back to the gallery when a model cannot be opened; a notice for an unknown `?model=` id or a file that cannot be opened.

| Key | Action |
| --- | --- |
| V | Move: look around without measuring |
| D, A, H | Distance, Angle, Height |
| P | Place pins |
| Esc | End the tour, or cancel a started measurement; press it again to go back to Move |
| R | Reset view |
| T | Auto-turn |
| F | Full screen |
| I | Show or hide the panel |
| ? | Help, with all the mouse, touch and keyboard controls |

The keys do nothing while you type in a field, or while Ctrl, Alt or Cmd is held.

![A stop of the guided tour: the card on the left, the pin in the middle, the list on the right](../docs/images/viewer/w08/guided-tour.jpg)

![A cross-section: the model cut open, with a distance measured across the cut face](../docs/images/viewer/w09/cross-section.jpg)

## Link to a view

Copy link to this view (Scene tab) puts a link on the clipboard that opens the same model with the same camera, light and cross-section. Everything is in the address; the backend is not involved:

```text
/viewer?model=eagle&camera=1_0.5_2_0_0.2_0_1.78&environment=Outdoor&exposure=1.5
```

- `camera` holds seven numbers: the camera's position, the point it looks at (both in the file's own coordinates), and the width ÷ height of the canvas.
- The other settings have the names of `SceneSettings` in `src/pages/viewer-link.ts`: `section`, `sectionPosition`, `sectionFlip`, `environment`, `showBackground`, `environmentStrength`, `exposure`, `toneMapping`, `keyLight`, `keyLightColor`, `groundShadow`. Only those that differ from the start are in the link.
- A value that is missing, unreadable or out of range falls back to the start, so a damaged link still opens the model.
- Pins are not in the link: they live only in the open page until the backend stores them. A dropped file has no link, because it is only on that computer.
- Browsers offer no clipboard on plain `http` (except `localhost`). The page then puts the link in the address bar and says so.

To make or read links elsewhere, for example in the gallery, use `linkParams()`, `viewFrom()` and `sceneFrom()` from `src/pages/viewer-link.ts`. They need no React and no Three.js.

## API reference

Types are in [`src/types.ts`](src/types.ts). Everything is exported from [`src/index.ts`](src/index.ts).

### Functions and methods

| API | Status | Target week |
|---|---|---|
| `createViewer(container, options?)` | implemented | W01 |
| `viewer.backend` | implemented | W01 |
| `viewer.load(url, options?)` | implemented; `options` added in W02, `.ply` files in W03 | W01–W03 |
| `viewer.resetView()` | implemented: back to the default view of the current model | W02 |
| `viewer.getView()` / `viewer.setView(view)` | implemented: the camera as `{ position, target, aspect }` in the file's own coordinates (`null` before the first model), and back to such a view at once | W08 |
| `viewer.setAutoRotate(on)` | implemented: one turn in 30 seconds, pauses while the user drags, swings back where the model is in the way | W02 |
| `viewer.setLighting(update)` | implemented | W01 |
| `viewer.setEnvironment(options)` | implemented: an HDR file, or the presets `room`, `studio`, `outdoor` (generated, nothing to download) and `none` | W01, W07 |
| `viewer.setSection(section)` | implemented: cuts the model open at `position` (0 to 1) along `axis` (`'x'`, `'y'` or `'z'`); `flip` keeps the other side; `null` shows the whole model | W09 |
| `viewer.enableMeasure(on, tool?)` | implemented: `'distance'` (2 clicks: straight line, plus the path over the surface where longer), `'angle'` (3 clicks, corner 2nd), `'height'` (2 clicks: vertical, level, slope) | W06 |
| `viewer.clearMeasurements()` | implemented; `load()` does it too | W06 |
| `viewer.setUnits(units)` / `viewer.units` | implemented: `scale` is metres per model unit (`null` until a scan is calibrated), `unit` is `'auto'`, `'mm'`, `'cm'` or `'m'` | W06 |
| `viewer.setPins(pins)` / `viewer.addPin(pin)` / `viewer.removePin(id)` | implemented: numbered buttons over the model in list order, dimmed while the model hides them | W05 |
| `viewer.enablePinPlacing(on)` | implemented: while on, a click on the model emits `pin-place`; while the measure tool is also on, it takes the click | W05 |
| `viewer.setActivePin(id)` / `viewer.focusPin(id)` | implemented: highlight a pin; fly the camera to it, facing its surface, to where nothing hides it | W05, W08 |
| `viewer.toScreen(point)` | implemented: a point in the file's own coordinates to CSS pixels on the canvas, for the page's own labels; `null` before the first model | W07 |
| `viewer.on(type, handler)` | implemented, returns an unsubscribe function | W01 |
| `viewer.dispose()` | implemented, a second call does nothing | W01 |

### Options

| Option | Type | Status | Target week |
|---|---|---|---|
| `ViewerOptions.forceWebGL` | `boolean` | implemented | W01 |
| `ViewerOptions.environment` | `EnvironmentOptions`, default `{ preset: 'room' }` | implemented | W01 |
| `LoadOptions.format` | `'gltf' \| 'ply'`, default from the URL path: `.ply` is `'ply'`, anything else `'gltf'`. Needed for `blob:` URLs | implemented | W03 |
| `LoadOptions.up` | `Vec3`, the model's up direction in its own coordinates; the viewer turns the model so it points up | implemented | W03 |
| `LoadOptions.unitScale` | `number \| null`, metres per model unit, default 1 (glTF metres); `null` for a scan of unknown size | implemented | W06 |
| `LoadOptions.headers` | `Record<string, string>`, sent with the request, for example `Authorization` | implemented | W02 |
| `LoadOptions.withCredentials` | `boolean`, sends cookies to another origin | implemented | W02 |
| `LightingUpdate.exposure` | `number` | implemented | W01 |
| `LightingUpdate.toneMapping` | `'neutral' \| 'aces' \| 'agx' \| 'none'` | implemented | W01 |
| `LightingUpdate.keyLight` | `{ intensity, color, direction }`, all optional | implemented | W01 |
| `LightingUpdate.groundShadow` | `{ opacity }`, 0 hides the shadow, 1 is the darkest, starts at 0.5 | implemented | W02 |
| `EnvironmentOptions.hdrUrl` | `string`, takes precedence over `preset` | implemented | W01 |
| `EnvironmentOptions.preset` | `'room'`, `'studio'`, `'outdoor'`, `'none'` | implemented | W01, W07 |
| `EnvironmentOptions.intensity` | `number`, starts at 1 | implemented | W01 |
| `EnvironmentOptions.showBackground` | `boolean`, starts as `false`: the canvas is transparent | implemented | W01 |

### Events

| Event | Payload | Status | Target week |
|---|---|---|---|
| `progress` | `{ url, loaded, total }`, `total` is `null` when the size is unknown or cannot be trusted | implemented | W01 |
| `loaded` | `{ url, triangles, points, size, center }`, `points` is 0 for a model with a surface | implemented; `points` added in W08 | W01, W08 |
| `error` | `{ code, message, httpStatus?, cause? }`, `code` is `'load'`, `'environment'` or `'device-lost'` | implemented; `code` and `httpStatus` added in W02 | W01, W02 |
| `measure` | `{ start, end, distance, surfaceDistance }`, model units; `surfaceDistance` is `null` on a point cloud and from the face of a cross-section | implemented | W06 |
| `angle` | `{ points, degrees }`, the corner is `points[1]` | implemented | W06 |
| `height` | `{ start, end, height, run, slope }`, model units, `slope` in degrees | implemented | W06 |
| `pending` | `{ tool, points }`: clicks so far of an unfinished measurement, 0 when none | implemented | W06 |
| `pin-click` | `{ id }`, a pin was clicked or activated with the keyboard | implemented | W05 |
| `pin-place` | `{ position, normal }`, the clicked surface point in the file's own coordinates | implemented | W05 |

### Behaviour to rely on

- **Container size:** the canvas fills the container, so the container needs a height. It follows container resizes automatically.
- **Transparent canvas:** the viewer draws only the model and its shadow. The container's CSS background is what shows behind them. `showBackground: true` shows the HDR panorama instead.
- **Camera fit:** the whole model fits in any container shape, including a tall, narrow panel, with a 20 % margin. When the container resizes, the camera refits, until the user first drags or zooms. From then on their view stays. `load()` and `resetView()` give the framing back to the viewer.
- **Camera limits:** panning keeps the orbit centre within one model radius of the model's centre, so the model cannot be lost. The mouse wheel zooms towards the pointer.
- **Solid models:** the camera cannot enter a mesh. Zooming, turning and panning stop just before the surface. Point clouds are not solid: the camera may fly into them.
- **Flights to a pin:** the camera goes around the model, not through it, and stops where nothing hides the pin. Where no way is free (out of a room, for example), and for users who asked their system for less motion, it jumps.
- **Saved views:** on a canvas of another shape `setView()` steps back or comes closer, so that the same part of the model fits. The view then stays when the container resizes, like one the user chose.
- **Cross-section:** clicks, pins, the camera and the shadow keep to the part that is left, and the cut stays on when a model is loaded. A click on the cut face measures but places no pin. While the cut is on, the back of every triangle has the colour of the cut face. A sheet without thickness shows this colour from behind, and a file whose triangles face inwards shows it on the outside.
- **PLY files:** a PLY with faces (the pipeline's Poisson mesh) becomes a lit mesh with its vertex colours, and normals are computed when the file has none. A PLY without faces (a sparse export) becomes a 1-pixel point cloud: WebGPU draws no bigger points.
- **Failed load:** `load()` rejects and emits `error` with `code: 'load'`, and the current model stays on screen. If the server answered, `httpStatus` holds its status (404, 401, ...). A model whose vertex positions are NaN or infinite, and a PLY without points, fail the same way.
- **Overlapping loads:** a newer `load()`, or `dispose()`, cancels the download in progress. The replaced call rejects with an `Error` whose `name` is `'AbortError'` and emits no `error` event. Handle it with `if (error.name === 'AbortError') return;`.
- **Progress:** `total` is `null` unless the server sent a size and `loaded` has not passed it. A compressed response announces its compressed size, while `loaded` counts the uncompressed bytes.
- **Lost graphics device:** `error` fires with `code: 'device-lost'` and the canvas stops updating. There is no automatic recovery, so offer a reload.
- **Partial updates:** `setEnvironment()` and `setLighting()` change only the fields you pass.
- **Failed creation:** if the initial environment fails to load, `createViewer()` cleans up and rejects. No `error` event is possible at that point because there is no viewer to subscribe to yet.
- **After `dispose()`:** `load()` and `setEnvironment()` reject.

## Usage from the frontend

The frontend lives in this folder too, and Vite builds both together. Import only from [`src/index.ts`](src/index.ts), with a path relative to the importing file:

```ts
import { createViewer } from '../index';

const viewer = await createViewer(container);

const offError = viewer.on('error', ({ code, httpStatus, message }) => showError(code, httpStatus, message));
viewer.on('progress', ({ loaded, total }) => updateProgressBar(total ? loaded / total : null));

try {
  const info = await viewer.load(modelUrl);
  console.log(`${info.triangles} triangles`);
} catch (error) {
  // A newer load() replaced this one: not a failure. Other failures were shown by the listener.
  if ((error as Error).name !== 'AbortError') console.debug(error);
}

// When leaving the page:
offError();
viewer.dispose();
```

## How measuring and pins work

The page owns the tools, the lists and the texts; the engine owns everything on the canvas. They talk only through the methods and events above. The engine is `viewer.ts`, the surface path `surface.ts`, the overlay `overlay.ts` and the pin layer `pins.ts`. `docs/images/viewer/w09` has both diagrams as pictures: export them again after a change here.

Measuring a distance:

```mermaid
sequenceDiagram
    actor Visitor
    participant Page as Viewer page
    participant Engine
    participant Surface as Surface path
    participant Overlay

    Visitor->>Page: Choose Distance
    Page->>Engine: enableMeasure(true, 'distance')
    Page-->>Visitor: Hint: click the first point
    Visitor->>Engine: Click the model
    Engine->>Engine: Cast a ray through the click
    Engine-->>Page: pending { points: 1 }
    Page-->>Visitor: Hint: click the second point
    Visitor->>Engine: Click the model
    Engine->>Engine: Cast a ray through the click
    Engine-->>Page: pending { points: 0 }
    Engine->>Surface: surfacePath(start, end)
    Surface-->>Engine: Path over the surface
    Engine-->>Page: measure { distance, surfaceDistance }
    Page-->>Visitor: New result in the Measure tab
    loop Every frame
        Engine->>Overlay: Points and labels in pixels
        Overlay-->>Visitor: Lines over the model
    end
    opt The scan has no real size yet
        Visitor->>Page: Type the line's real length
        Page->>Page: scale = real length<br/>/ measured length
        Page->>Engine: setUnits({ scale })
        Page-->>Visitor: All lengths in real units
    end
```

Placing a pin and going back to it:

```mermaid
sequenceDiagram
    actor Visitor
    participant Page as Viewer page
    participant Engine
    participant Pins as Pin layer

    Visitor->>Page: Choose Pin
    Page->>Engine: enablePinPlacing(true)
    Page-->>Visitor: Hint: click the model
    Visitor->>Engine: Click the model
    Engine->>Engine: Cast a ray: point<br/>and surface normal
    Engine-->>Page: pin-place { position, normal }
    Page->>Engine: addPin(pin), setActivePin(id)
    Engine->>Pins: Create a numbered button
    Page-->>Visitor: Title field, ready to type
    Visitor->>Page: Type a title and a note
    Page->>Engine: addPin(pin) with the same id
    loop Every frame
        Engine->>Engine: Ten times per second:<br/>cast a ray to every pin
        Engine->>Pins: Places in pixels, and which to dim
        Pins-->>Visitor: Numbers over the model
    end
    Visitor->>Pins: Click a pin
    Pins->>Engine: The pin's id
    Engine-->>Page: pin-click { id }
    Page->>Engine: setActivePin(id), focusPin(id)
    Engine->>Engine: Find a view that nothing<br/>blocks, and test the way
    alt The way is free
        Engine-->>Visitor: The camera flies to the pin
    else The model is in the way
        Engine-->>Visitor: The camera jumps to the pin
    end
```

The list in the Pins tab and the guided tour call `focusPin()` too.

## Units and coordinates

Positions and distances are in metres (glTF convention: 1 unit = 1 m), and +Y is up. Models are not recentred or rescaled. `ModelInfo.size` and `center` are true metres only once the pipeline outputs real scale (W05). The contact shadow lies under the model's lowest point, so a model that is not +Y up gets its shadow on the wrong plane.

COLMAP output is not +Y up: it keeps the first photo's camera frame, where +Y points down, and the camera's tilt. Until the pipeline turns models upright (W05), pass `load(url, { up })`. `up` only turns the model: `ModelInfo.size` and `center` are measured after the turn, while pins stay in the file's own coordinates and distances do not change.

## Folder layout

```text
viewer/
├─ index.html          Frontend entry page (React)
├─ vite.config.ts      The dev server answers 404 for missing model and HDR files
├─ tsconfig.json       TypeScript settings for src/
├─ tsconfig.test.json  The same settings plus Node's types, for test/
├─ README.md           This file
├─ public/
│  ├─ models/          DamagedHelmet.glb, eagle-dense.ply (Rafał's pipeline output)
│  └─ hdr/             studio_small_09_1k.hdr
├─ src/
│  ├─ index.ts         Public entry: createViewer and all API types
│  ├─ types.ts         The API contract, free of Three.js types
│  ├─ events.ts        Small typed event emitter
│  ├─ viewer.ts        The viewer: renderer, scene, camera, controls, loading
│  ├─ model.ts         Loaded-model helpers: free memory, count triangles, prepare textures,
│  │                   build a PLY mesh, turn a model upright
│  ├─ shadow.ts        Ground contact shadow
│  ├─ environments.ts  The generated studio and outdoor light
│  ├─ collision.ts     Keeps the camera outside the model
│  ├─ section.ts       The cross-section: where the plane lies, how the cut looks, what a ray meets
│  ├─ surface.ts       The path of a distance over the surface
│  ├─ measure.ts       Lengths, angles and units
│  ├─ overlay.ts       Measuring lines and labels over the canvas
│  ├─ pins.ts          Pin buttons over the canvas, where to look at a pin from, flight paths
│  ├─ loading.ts       Model format, progress payload and error helpers
│  ├─ framing.ts       Camera distance maths
│  ├─ main.tsx, app.tsx, app.css   Frontend shell and routes
│  └─ pages/           Frontend pages: gallery, upload, sign-in, and the viewer page with its
│                      tool dock, panel and tour card (viewer-parts.tsx, viewer-text.ts,
│                      viewer.css) and the link to a view (viewer-link.ts)
├─ test/               Unit tests (Node's test runner)
└─ e2e/                Browser tests (Playwright) with models generated in the test code
```

`framing.ts`, `loading.ts`, `measure.ts`, `pins.ts` and `viewer-link.ts` have no three import, so Node tests them without a browser.

## Asset credits

- **DamagedHelmet:** © 2018 ctxwing, [CC BY 4.0 International](https://creativecommons.org/licenses/by/4.0/legalcode). Based on an earlier model © 2016 theblueturtle_, [CC BY-NC 4.0 International](https://creativecommons.org/licenses/by-nc/4.0/legalcode) (non-commercial use only; this is coursework). Source: [KhronosGroup/glTF-Sample-Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/DamagedHelmet).
- **studio_small_09 HDRI:** [Poly Haven](https://polyhaven.com/a/studio_small_09), CC0.

## Open decisions to agree with Hanna

- **Who draws what:** proposed: the viewer draws the model and the 3D overlays, the frontend draws the panels and the backdrop, as `src/pages/viewerpage.tsx` does now.
- **Event payloads:** are the fields in `ViewerEvents` enough for the frontend?
- **Display units:** millimetres or centimetres for measurements shown to users.
