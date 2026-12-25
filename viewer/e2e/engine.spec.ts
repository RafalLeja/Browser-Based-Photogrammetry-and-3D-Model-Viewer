// The 3D behaviour of the viewer engine, checked against a box of known size:
// 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import {
  camera, canvasBox, centerOf, drag, inside, loadFixture, meanColor, openViewer, patchAt,
  serveFixtures, settle, toScreen, type WithCamera,
} from './helpers.ts';

/** Auto-turn takes half a minute per turn; the tests speed it up through the private controls. */
type WithControls = { controls: { autoRotateSpeed: number } };

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const BOX_MIN: Vec3 = [-0.5, 0, -0.125];
const BOX_MAX: Vec3 = [0.5, 0.5, 0.125];
const FRONT_PIN = { id: 'p1', position: [0, 0.1, 0.125] as Vec3, normal: [0, 0, 1] as Vec3, title: 'Front' };
const BACK_PIN = { id: 'p2', position: [0, 0.25, -0.125] as Vec3, normal: [0, 0, -1] as Vec3, title: 'Back' };

const insideBox = ([x, y, z]: Vec3) => Math.abs(x) < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.125;
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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

/** Goes to a pin and returns where the camera was in every frame of the flight. */
async function flightPath(page: Page, id: string): Promise<Vec3[]> {
  return page.evaluate(
    (pin) =>
      new Promise<Vec3[]>((resolve) => {
        const position = (window.__viewer as unknown as WithCamera).camera.position;
        const samples: Vec3[] = [];
        const begin = performance.now();
        window.__viewer.focusPin(pin);
        const step = () => {
          samples.push([position.x, position.y, position.z]);
          if (performance.now() - begin < 1800) requestAnimationFrame(step);
          else resolve(samples);
        };
        step();
      }),
    id,
  );
}

/** Fails when the camera passed through the box between two frames. */
function expectOutside(path: Vec3[]) {
  expect(path.length).toBeGreaterThan(10);
  for (let i = 1; i < path.length; i++) {
    expect(segmentHitsBox(path[i - 1], path[i]), `from ${path[i - 1]} to ${path[i]}`).toBe(false);
  }
}

async function expectCentred(page: Page, point: Vec3) {
  const box = await canvasBox(page);
  const screen = await toScreen(page, point);
  const c = centerOf(box);
  expect(Math.abs(screen.x - c.x)).toBeLessThan(box.width * 0.15);
  expect(Math.abs(screen.y - c.y)).toBeLessThan(box.height * 0.15);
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
  expectOutside(await flightPath(page, 'p1'));
  await expectCentred(page, FRONT_PIN.position);
});

test('flying from pin to pin close to the model stays outside it', async ({ page }) => {
  await openBox(page);
  const front = { ...FRONT_PIN, position: [0, 0.25, 0.125] as Vec3 };
  await page.evaluate((pins) => window.__viewer.setPins(pins), [front, BACK_PIN]);
  await flightPath(page, front.id);
  // Both pins are looked at from closer than the box is wide, so a level half turn would cut it.
  for (const pin of [BACK_PIN, front]) {
    const path = await flightPath(page, pin.id);
    expectOutside(path);
    expect(path.some(([x]) => Math.abs(x) > 0.5), 'flies round the side instead of jumping').toBe(true);
    await expectCentred(page, pin.position);
  }
});

test('a flight to the far side turns sideways, not under the floor or over the top', async ({ page }) => {
  await openBox(page);
  // One pin lies a little lower than the other, so the shortest way round is under the box.
  await page.evaluate((pins) => window.__viewer.setPins(pins), [FRONT_PIN, BACK_PIN]);
  await flightPath(page, 'p1');
  const heights = (await flightPath(page, 'p2')).map(([, y]) => y);
  const [start, end] = [heights[0], heights[heights.length - 1]];
  expect(Math.min(...heights)).toBeGreaterThan(Math.min(start, end) - 0.05);
  expect(Math.max(...heights)).toBeLessThan(Math.max(start, end) + 0.05);
});

test('a pin with something in front of it is still in plain sight after flying to it', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'slot.glb');
  // On the left wall of a gap 0.2 wide. Straight ahead, the camera would be inside the right wall.
  const pin = { id: 'gap', position: [-0.1, 0.3, 0] as Vec3, normal: [1, 0, 0] as Vec3, title: 'Gap' };
  await page.evaluate((p) => window.__viewer.setPins([p]), pin);
  await flightPath(page, 'gap');
  const [x, y, z] = await camera(page);
  const insideWall = Math.abs(x) > 0.1 && Math.abs(x) < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.5;
  expect(insideWall, `the camera is at ${[x, y, z]}`).toBe(false);
  await expectCentred(page, pin.position);
  await expect(page.locator('.vw-pin')).not.toHaveAttribute('data-occluded');
});

test('a pin behind a one-sided panel is looked at past the panel', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'panel.glb');
  // From the pin the panel is seen from behind, where it is not drawn; from the front it hides the pin.
  const pin = { id: 'behind', position: [0, 0.2, 0.1] as Vec3, normal: [0, 0, 1] as Vec3, title: 'Behind' };
  await page.evaluate((p) => window.__viewer.setPins([p]), pin);
  await flightPath(page, 'behind');
  await expectCentred(page, pin.position);
  await expect(page.locator('.vw-pin')).not.toHaveAttribute('data-occluded');
});

test('with reduced motion the camera is at the pin at once, even during a glide', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openBox(page);
  await page.evaluate((pin) => window.__viewer.setPins([pin]), BACK_PIN);
  await drag(page, centerOf(await canvasBox(page)), 200, 0);
  await page.evaluate(() => window.__viewer.focusPin('p2'));
  const first = await camera(page);
  await settle(page);
  expect(apart(await camera(page), first)).toBeLessThan(1e-3);
  await expectCentred(page, BACK_PIN.position);
});

test('the view can be reset during a flight and during a glide', async ({ page }) => {
  await openBox(page);
  const fresh = await camera(page);
  await page.evaluate((pin) => {
    window.__viewer.setPins([pin]);
    window.__viewer.focusPin(pin.id);
  }, BACK_PIN);
  await page.waitForTimeout(200);
  expect(apart(await camera(page), fresh), 'the flight has started').toBeGreaterThan(0.01);
  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  expect(apart(await camera(page), fresh), 'after a reset in flight').toBeLessThan(1e-3);

  await drag(page, centerOf(await canvasBox(page)), 300, 0);
  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  expect(apart(await camera(page), fresh), 'after a reset in a glide').toBeLessThan(1e-3);
});

test('a model loaded during a glide starts in the default view', async ({ page }) => {
  await openBox(page);
  const fresh = await camera(page);
  await drag(page, centerOf(await canvasBox(page)), 300, 0);
  await loadFixture(page, 'box.glb');
  expect(apart(await camera(page), fresh)).toBeLessThan(1e-3);
});

test('auto-turn close to the model swings back instead of sticking to it', async ({ page }) => {
  await openBox(page);
  await page.evaluate((pin) => {
    window.__viewer.setPins([pin]);
    window.__viewer.setAutoRotate(true);
  }, FRONT_PIN);
  await flightPath(page, 'p1');
  const path = await page.evaluate(async () => {
    const viewer = window.__viewer as unknown as WithCamera & WithControls;
    viewer.controls.autoRotateSpeed = 40; // A turn in 1.5 s.
    const samples: Vec3[] = [];
    const end = performance.now() + 5000;
    while (performance.now() < end) {
      const { x, y, z } = viewer.camera.position;
      samples.push([x, y, z]);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return samples;
  });
  for (const position of path) expect(insideBox(position), `the camera is at ${position}`).toBe(false);
  // It turns both ways, and it is still turning at the end.
  const xs = path.map(([x]) => x);
  expect(Math.min(...xs)).toBeLessThan(-0.1);
  expect(Math.max(...xs)).toBeGreaterThan(0.1);
  const last = xs.slice(-20);
  expect(Math.max(...last) - Math.min(...last), 'moves in the last two seconds').toBeGreaterThan(0.1);
});

test('the wheel zooms over a pin too', async ({ page }) => {
  await openBox(page);
  await page.evaluate((pin) => window.__viewer.setPins([pin]), FRONT_PIN);
  await flightPath(page, 'p1');
  const before = await camera(page);
  const pin = await toScreen(page, FRONT_PIN.position);
  await page.mouse.move(pin.x, pin.y);
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)!.className, [pin.x, pin.y])).toBe('vw-pin');
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 200);
  await settle(page);
  expect(apart(await camera(page), FRONT_PIN.position)).toBeGreaterThan(apart(before, FRONT_PIN.position) * 1.1);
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

test('a pinch is not a click: it places no pin, whichever finger lifts first', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openBox(page);
  await page.evaluate(() => {
    const placed = ((window as unknown as { placed: number[] }).placed = []) as number[];
    window.__viewer.enablePinPlacing(true);
    window.__viewer.on('pin-place', () => placed.push(1));
  });
  const placed = () => page.evaluate(() => (window as unknown as { placed: number[] }).placed.length);
  const { x, y } = await toScreen(page, [0, 0.25, 0.125]);
  const cdp = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number; id: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const still = { x, y, id: 1 };
  const moving = (step: number) => ({ x: x + 60 + step * 16, y: y + 40 + step * 10, id: 2 });

  // For touchEnd the list names the fingers that lift.
  for (const [down, up] of [[[still], [still]], [[moving(0)], [moving(4)]]]) {
    await touch('touchStart', down);
    await touch('touchStart', [still, moving(0)]);
    for (let step = 1; step <= 4; step++) await touch('touchMove', [still, moving(step)]);
    await touch('touchEnd', up);
    await touch('touchEnd', []);
    // The other finger may lift first as well.
    await touch('touchStart', down);
    await touch('touchStart', [still, moving(0)]);
    for (let step = 1; step <= 4; step++) await touch('touchMove', [still, moving(step)]);
    await touch('touchEnd', [up[0].id === 1 ? moving(4) : still]);
    await touch('touchEnd', []);
  }
  expect(await placed(), 'pins placed by pinches').toBe(0);

  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  const again = await toScreen(page, [0, 0.25, 0.125]);
  await touch('touchStart', [{ ...again, id: 1 }]);
  await touch('touchEnd', []);
  await expect.poll(placed, { message: 'a tap still places one' }).toBe(1);
  await context.close();
});
