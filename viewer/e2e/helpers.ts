// Shared steps for the viewer tests. The viewer page exposes its viewer as window.__viewer when it
// runs on the dev server or with ?e2e, so tests can project known 3D points to the screen.
import { expect, type Locator, type Page } from '@playwright/test';
import type { LoadOptions, ModelInfo, ScreenPoint, Vec3, Viewer } from '../src/types.ts';
import {
  boxGlb, characterGlb, halfCylinderGlb, linesGlb, morphGlb, noPositionsGlb, noSceneGlb, panelGlb, pointsPly,
  pyramidPly, slotGlb, texturedGlb, twinsGlb,
} from './fixtures.ts';

declare global {
  interface Window {
    __viewer: Viewer;
  }
}

/** The camera is private in the viewer API; tests read it to check where the camera really is. */
export type WithCamera = { camera: { position: { x: number; y: number; z: number } } };

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const FIXTURES: Record<string, () => Buffer> = {
  'box.glb': () => boxGlb(),
  'half-cylinder.glb': () => halfCylinderGlb(),
  '16k-texture.glb': () => texturedGlb(16384, [200, 30, 30]),
  'centimetre.glb': () => boxGlb(0.01, 0.005, 0.0025),
  'character.glb': () => characterGlb(),
  'high-cylinder.glb': () => halfCylinderGlb(0.5, 1, 128, 2),
  'lines.glb': () => linesGlb(),
  'morph.glb': () => morphGlb(),
  'no-positions.glb': () => noPositionsGlb(),
  'no-scene.glb': () => noSceneGlb(),
  'pyramid.ply': () => Buffer.from(pyramidPly()),
  'panel.glb': () => panelGlb(),
  'points.ply': () => Buffer.from(pointsPly()),
  'slot.glb': () => slotGlb(),
  'twins.glb': () => twinsGlb(),
};

/** Opens the viewer page on WebGL 2, with the backend's model list answered by `apiModels`. */
export async function openViewer(page: Page, query = '', apiModels: unknown[] = []): Promise<void> {
  await page.route('http://localhost:8000/api/models', (route) => route.fulfill({ json: apiModels }));
  await page.goto(`/viewer?webgl&e2e${query ? `&${query}` : ''}`);
  await page.waitForFunction(() => window.__viewer !== undefined);
}

/** Answers /e2e-fixtures/<name> with the models above, each after `delayMs`. */
export async function serveFixtures(page: Page, delayMs = 0): Promise<void> {
  await page.route('**/e2e-fixtures/*', async (route) => {
    const make = FIXTURES[new URL(route.request().url()).pathname.split('/').pop() ?? ''];
    if (!make) return route.fulfill({ status: 404 });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return route.fulfill({ body: make(), contentType: 'application/octet-stream' });
  });
}

export async function loadFixture(page: Page, name: string, options: LoadOptions = { unitScale: 1 }): Promise<ModelInfo> {
  const info = await page.evaluate(
    ([url, opts]) => window.__viewer.load(url, opts),
    [`/e2e-fixtures/${name}`, options] as const,
  );
  await settle(page);
  return info;
}

/** A point in the file's own coordinates, in viewport pixels (what page.mouse uses). */
export async function toScreen(page: Page, point: Vec3): Promise<ScreenPoint> {
  return page.evaluate((p) => {
    const screen = window.__viewer.toScreen(p);
    if (!screen) throw new Error('No model is loaded.');
    const rect = (document.querySelector('canvas') as HTMLCanvasElement).getBoundingClientRect();
    return { x: rect.left + screen.x, y: rect.top + screen.y, visible: screen.visible };
  }, point);
}

export async function clickPoint(page: Page, point: Vec3, button: 'left' | 'right' = 'left'): Promise<void> {
  const { x, y } = await toScreen(page, point);
  await page.mouse.click(x, y, { button });
}

export async function canvasBox(page: Page): Promise<Box> {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('The canvas is not on the page.');
  return box;
}

export const centerOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

export const inside = (point: { x: number; y: number }, box: Box) =>
  point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;

/** Drags by (dx, dy) in ten moves, centred on `around`. */
export async function drag(
  page: Page,
  around: { x: number; y: number },
  dx: number,
  dy: number,
  button: 'left' | 'right' = 'left',
): Promise<void> {
  const start = { x: around.x - dx / 2, y: around.y - dy / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= 10; i++) await page.mouse.move(start.x + (dx * i) / 10, start.y + (dy * i) / 10);
  await page.mouse.up({ button });
}

export const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** Real touches. A start or a move names every finger that is down; an end names those that lift, or none for all. */
export async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number; id: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
}

/** Resolves once the camera has not moved for 10 frames (damping and flights have ended), 15 s at most. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const camera = (window.__viewer as unknown as WithCamera).camera;
        const begin = performance.now();
        let last = '';
        let still = 0;
        const step = () => {
          const { x, y, z } = camera.position;
          const now = `${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`;
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 10 || performance.now() - begin > 15_000) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
}

export async function camera(page: Page): Promise<Vec3> {
  return page.evaluate(() => {
    const { x, y, z } = (window.__viewer as unknown as WithCamera).camera.position;
    return [x, y, z] as Vec3;
  });
}

/** Mean red, green and blue (0–255) of a screen rectangle, from a real screenshot. */
export async function meanColor(page: Page, clip: Box): Promise<[number, number, number]> {
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const { width, height } = bitmap;
    const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += pixels[i + c];
    const count = pixels.length / 4;
    return [sum[0] / count, sum[1] / count, sum[2] / count] as [number, number, number];
  }, png);
}

/** A square of `size` px centred on where `point` appears. */
export async function patchAt(page: Page, point: Vec3, size = 30): Promise<Box> {
  const { x, y } = await toScreen(page, point);
  return { x: x - size / 2, y: y - size / 2, width: size, height: size };
}

/** Drops a file with these bytes on the stage, the way a file dragged from the desktop arrives. */
export async function dropFile(page: Page, name: string, bytes: Buffer) {
  const dataTransfer = await page.evaluateHandle(
    async ({ name, data }) => {
      const blob = await (await fetch(`data:application/octet-stream;base64,${data}`)).blob();
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], name));
      return transfer;
    },
    { name, data: bytes.toString('base64') },
  );
  await page.dispatchEvent('.vp-stage', 'dragover', { dataTransfer });
  await expect(page.getByText('Drop a .glb, .gltf or .ply file to open it')).toBeVisible();
  await page.dispatchEvent('.vp-stage', 'drop', { dataTransfer });
  await expect(page.getByText('Drop a .glb, .gltf or .ply file to open it')).toBeHidden();
}

/** Passes once nothing lies over the element, checked at 45 places inside it. */
export async function expectUncovered(element: Locator): Promise<void> {
  await expect(async () => {
    const covers = await element.evaluate((node: HTMLElement) => {
      node.style.pointerEvents = 'auto'; // elementFromPoint looks through text that lets clicks pass.
      const { left, top, width, height } = node.getBoundingClientRect();
      const found = new Set<string>();
      for (let i = 1; i < 10; i++) {
        for (let j = 1; j < 6; j++) {
          const hit = document.elementFromPoint(left + (width * i) / 10, top + (height * j) / 6);
          if (!hit) found.add('nothing: it is off screen');
          else if (!node.contains(hit)) found.add(`<${hit.tagName.toLowerCase()} class="${hit.getAttribute('class') ?? ''}">`);
        }
      }
      node.style.pointerEvents = '';
      return [...found];
    });
    expect(covers, 'elements over it').toEqual([]);
  }).toPass({ timeout: 3000 });
}

/** Sets a slider or colour input the way a person does, so React sees the change. */
export async function setValue(input: Locator, value: string): Promise<void> {
  await input.evaluate((element, next) => {
    // The prototype's setter skips React's own copy of the value, so the input event counts.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, next);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}
