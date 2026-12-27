// The 3D behaviour of the viewer engine, checked against a box of known size:
// 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import {
  camera, canvasBox, centerOf, drag, inside, loadFixture, meanColor, openViewer, patchAt,
  serveFixtures, settle, toScreen, type WithCamera,
} from './helpers.ts';

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const BOX_MIN: Vec3 = [-0.5, 0, -0.125];
const BOX_MAX: Vec3 = [0.5, 0.5, 0.125];
const FRONT_PIN = { id: 'p1', position: [0, 0.1, 0.125] as Vec3, normal: [0, 0, 1] as Vec3, title: 'Front' };

const insideBox = ([x, y, z]: Vec3) => Math.abs(x) < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.125;
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** True when the straight segment from a to b passes through the box (slab test). */
function segmentHitsBox(a: Vec3, b: Vec3): boolean {
  let enter = 0;
  let leave = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-12) {
      if (a[i] <= BOX_MIN[i] || a[i] >= BOX_MAX[i]) return false;
      continue;
    }
    const t1 = (BOX_MIN[i] - a[i]) / d;
    const t2 = (BOX_MAX[i] - a[i]) / d;
    enter = Math.max(enter, Math.min(t1, t2));
    leave = Math.min(leave, Math.max(t1, t2));
    if (enter >= leave) return false;
  }
  return true;
}

async function openBox(page: Page, delayMs = 0) {
  await serveFixtures(page, delayMs);
  await openViewer(page);
  await loadFixture(page, 'box.glb');
}

async function zoomIn(page: Page, check?: (step: number) => Promise<void>) {
  const c = centerOf(await canvasBox(page));
  await page.mouse.move(c.x, c.y);
  for (let step = 1; step <= 60; step++) {
    await page.mouse.wheel(0, -400);
    if (check && step % 10 === 0) await check(step);
  }
  await settle(page);
}

test('toScreen puts the whole box on screen after loading', async ({ page }) => {
  await openBox(page);
  const box = await canvasBox(page);
  for (const corner of CORNERS) {
    const screen = await toScreen(page, corner);
    expect(screen.visible).toBe(true);
    expect(inside(screen, box), `corner ${corner}`).toBe(true);
  }
});

test('a drag turns the model and damping settles it', async ({ page }) => {
  await openBox(page);
  const corner: Vec3 = [0.5, 0.5, 0.125];
  const c = centerOf(await canvasBox(page));
  const before = await toScreen(page, corner);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(c.x + i * 20, c.y);
  await page.mouse.up();
  await page.waitForTimeout(50);
  const early = await toScreen(page, corner);
  await page.waitForTimeout(250);
  const late = await toScreen(page, corner);
  expect(gap(early, before)).toBeGreaterThan(5);
  expect(gap(late, early), 'keeps gliding after release').toBeGreaterThan(0.5);
  await settle(page);
  const a = await toScreen(page, corner);
  await page.waitForTimeout(200);
  expect(gap(await toScreen(page, corner), a)).toBeLessThan(0.5);
});

test('the model never turns upside down', async ({ page }) => {
  await openBox(page);
  const c = centerOf(await canvasBox(page));
  // Up first (the camera goes under the floor to its limit), then down (over the top).
  for (const dy of [-400, 400]) {
    for (let i = 0; i < 4; i++) await drag(page, c, 0, dy);
    await settle(page);
    const top = await toScreen(page, [0, 0.5, 0]);
    const bottom = await toScreen(page, [0, 0, 0]);
    expect(top.y, `after dragging ${dy > 0 ? 'down' : 'up'}`).toBeLessThanOrEqual(bottom.y + 1);
  }
});

test('zooming in stops at the surface', async ({ page }) => {
  await openBox(page);
  await zoomIn(page, async (step) => {
    const position = await camera(page);
    expect(insideBox(position), `after ${step} wheel steps the camera is at ${position}`).toBe(false);
  });
  expect(insideBox(await camera(page))).toBe(false);
});

test('orbiting close to the box cannot pass through it', async ({ page }) => {
  await openBox(page);
  await zoomIn(page);
  const c = centerOf(await canvasBox(page));
  for (let i = 0; i < 12; i++) {
    await drag(page, c, 50, 0);
    const position = await camera(page);
    expect(insideBox(position), `after ${(i + 1) * 50} px the camera is at ${position}`).toBe(false);
  }
  await settle(page);
  expect(insideBox(await camera(page))).toBe(false);
});

test('zooming out keeps the model in view', async ({ page }) => {
  await openBox(page);
  const box = await canvasBox(page);
  const c = centerOf(box);
  await page.mouse.move(c.x, c.y);
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 400);
  await settle(page);
  const corners = await Promise.all(CORNERS.map((corner) => toScreen(page, corner)));
  expect(corners.some((corner) => inside(corner, box))).toBe(true);
});

test('panning cannot push the model off screen', async ({ page }) => {
  await openBox(page);
  const box = await canvasBox(page);
  for (let i = 0; i < 10; i++) await drag(page, centerOf(box), 300, 0, 'right');
  await settle(page);
  expect(inside(await toScreen(page, [0, 0.25, 0]), box)).toBe(true);
});

test('a point cloud is not solid: the camera may fly into it', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'points.ply');
  await zoomIn(page);
  const [x, y, z] = await camera(page);
  expect(Math.hypot(x, y, z)).toBeLessThan(0.5);
});

test('a COLMAP scan is turned upright', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'pyramid.ply', { up: [0, -1, 0], unitScale: 1 });
  const tip = await toScreen(page, [0, -1, 0]);
  const base = await toScreen(page, [0, 0, 0]);
  expect(tip.y).toBeLessThan(base.y);
});

test('flying to a pin goes around the model, not through it', async ({ page }) => {
  await openBox(page);
  await page.evaluate((pin) => window.__viewer.addPin(pin), FRONT_PIN);
  const box = await canvasBox(page);
  // Half the canvas height sideways is half a turn: the camera ends up behind the box.
  await drag(page, centerOf(box), box.height / 2, 0);
  await settle(page);

  const path = await page.evaluate(
    () =>
      new Promise<Vec3[]>((resolve) => {
        const viewer = window.__viewer;
        const position = (viewer as unknown as WithCamera).camera.position;
        const samples: Vec3[] = [];
        const begin = performance.now();
        viewer.focusPin('p1');
        const step = () => {
          samples.push([position.x, position.y, position.z]);
          if (performance.now() - begin < 900) requestAnimationFrame(step);
          else resolve(samples);
        };
        step();
      }),
  );
  for (let i = 1; i < path.length; i++) {
    expect(segmentHitsBox(path[i - 1], path[i]), `from ${path[i - 1]} to ${path[i]}`).toBe(false);
  }
  await settle(page);
  const pin = await toScreen(page, FRONT_PIN.position);
  const c = centerOf(box);
  expect(Math.abs(pin.x - c.x)).toBeLessThan(box.width * 0.15);
  expect(Math.abs(pin.y - c.y)).toBeLessThan(box.height * 0.15);
});

test('loading a model cancels a flight to a pin', async ({ page }) => {
  await openBox(page, 200);
  const fresh = await camera(page);
  await page.evaluate(async (pin) => {
    window.__viewer.addPin(pin);
    window.__viewer.focusPin(pin.id);
    await window.__viewer.load('/e2e-fixtures/box.glb', { unitScale: 1 });
  }, FRONT_PIN);
  await settle(page);
  const after = await camera(page);
  after.forEach((value, i) => expect(value, `camera ${after} vs a fresh load's ${fresh}`).toBeCloseTo(fresh[i], 3));
});

test('studio and outdoor light the model differently from the room', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await openBox(page);
  const patch = await patchAt(page, [0, 0.25, 0.125]);
  const colors: Record<string, number[]> = {};
  for (const preset of ['room', 'studio', 'outdoor'] as const) {
    await page.evaluate((p) => window.__viewer.setEnvironment({ preset: p }), preset);
    await settle(page);
    colors[preset] = await meanColor(page, patch);
  }
  const difference = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
  expect(difference(colors.studio, colors.room)).toBeGreaterThan(3);
  expect(difference(colors.outdoor, colors.room)).toBeGreaterThan(3);
  expect(difference(colors.studio, colors.outdoor)).toBeGreaterThan(3);
  expect(warnings.filter((warning) => warning.includes('not implemented'))).toEqual([]);
});

test('the canvas tells screen readers what it is', async ({ page }) => {
  await openBox(page);
  const canvas = page.locator('canvas');
  await expect(canvas).toHaveAttribute('role', 'img');
  await expect(canvas).toHaveAttribute('aria-label', /3D model/);
});

test('the cursor is a crosshair while a tool waits for clicks', async ({ page }) => {
  await openBox(page);
  const cursor = () => page.locator('canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).style.cursor);
  await page.evaluate(() => window.__viewer.enableMeasure(true, 'distance'));
  expect(await cursor()).toBe('crosshair');
  await page.evaluate(() => window.__viewer.enableMeasure(false));
  expect(await cursor()).toBe('grab');
  await page.evaluate(() => window.__viewer.enablePinPlacing(true));
  expect(await cursor()).toBe('crosshair');
  await page.evaluate(() => window.__viewer.enablePinPlacing(false));
  expect(await cursor()).toBe('grab');
});
