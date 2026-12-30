// The 3D behaviour of the viewer engine, checked against a box of known size:
// 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { CameraView, Pin, Vec3 } from '../src/types.ts';
import {
  camera, canvasBox, centerOf, drag, fingers, inside, loadFixture, meanColor, openViewer, patchAt, PHONE,
  serveFixtures, settle, toScreen, type WithCamera,
} from './helpers.ts';

/** Auto-turn takes half a minute per turn; the tests speed it up through the private controls. */
type WithControls = { controls: { autoRotateSpeed: number } };
/** The tree that makes clicks on a big scan fast. Building it stops the page, so it must wait for the first use. */
type WithTree = { modelRoot: { traverse(visit: (part: { geometry?: { boundsTree?: object } }) => void): void } };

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

test('close to the model its surface is never cut open', async ({ page }) => {
  await openBox(page);
  await zoomIn(page);
  const c = centerOf(await canvasBox(page));
  for (const [dx, dy] of [[80, -40], [-60, 60], [120, 20], [-30, -90], [200, 0], [-90, 40], [40, 80], [-160, -30]]) {
    await drag(page, c, dx, dy);
    await settle(page);
    // Nothing in front of the near plane is drawn, so nothing of the box may be there.
    const { from, plane } = await page.evaluate(() => {
      const { camera } = window.__viewer as unknown as { camera: import('three').PerspectiveCamera };
      const points: Vec3[] = [];
      for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) points.push(camera.position.clone().set(x, y, -1).unproject(camera).toArray());
      return { from: camera.position.toArray() as Vec3, plane: points };
    });
    for (const point of plane) expect(segmentHitsBox(from, point), `after dragging by ${dx}, ${dy}, from ${from}`).toBe(false);
  }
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

test('opening a model does not build its search tree, wherever the camera was', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'slot.glb');
  // In the gap between the walls: the next model appears around the camera.
  await setView(page, { position: [0, 0.25, 0.4], target: [0, 0.25, 0], aspect: 1 });
  const built = await page.evaluate(async () => {
    await window.__viewer.load('/e2e-fixtures/box.glb');
    let found = false;
    (window.__viewer as unknown as WithTree).modelRoot.traverse((part) => {
      found ||= part.geometry?.boundsTree !== undefined;
    });
    return found;
  });
  expect(built).toBe(false);
});

test('a wheel notch against the surface does not turn auto-turn round', async ({ page }) => {
  await openBox(page);
  await zoomIn(page);
  const { x, y } = centerOf(await canvasBox(page));
  const speeds = await page.evaluate(([clientX, clientY]) => {
    const { controls } = window.__viewer as unknown as WithControls;
    window.__viewer.setAutoRotate(true);
    // All in one go, so that no frame turns the model in between.
    return Array.from({ length: 20 }, () => {
      document.querySelector('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, clientX, clientY, cancelable: true }));
      return controls.autoRotateSpeed;
    });
  }, [x, y]);
  expect(new Set(speeds).size, `speeds ${speeds}`).toBe(1);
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

const getView = (page: Page) => page.evaluate(() => window.__viewer.getView());
const setView = (page: Page, view: CameraView) => page.evaluate((v) => window.__viewer.setView(v), view);

/** On a phone the open panel takes half of the height, and the canvas would not be tall. */
const closePanel = (page: Page) => page.getByRole('button', { name: 'Panel', exact: true }).click();

/** Resizes the window and waits until the canvas has followed. */
async function resize(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect.poll(async () => (await getView(page))?.aspect).toBeCloseTo(await page.evaluate(() => {
    const stage = document.querySelector('.vp-stage')!;
    return stage.clientWidth / stage.clientHeight;
  }), 3);
}

test('there is no view to save before the first model', async ({ page }) => {
  await serveFixtures(page, 1500);
  await openViewer(page, '', [{ id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' }]);
  expect(await getView(page)).toBeNull();
  // Nothing to look at yet, so this does nothing; the model still opens in its default view.
  await setView(page, { position: [9, 9, 9], target: [0, 0, 0], aspect: 1 });
  await expect(page.getByTestId('model-chip')).toContainText('12 triangles');
  expect(apart((await getView(page))!.target, [0, 0.25, 0])).toBeLessThan(1e-6);
});

test('toScreen is right at once after a load and after setView', async ({ page }) => {
  await openBox(page);
  const corner = CORNERS[7];
  const places = await page.evaluate(async (point) => {
    const twoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pairs = [];
    for (const change of [
      () => window.__viewer.setView({ position: [0.4, 0.9, 1.6], target: [0, 0.25, 0], aspect: 1 }),
      () => window.__viewer.load('/e2e-fixtures/half-cylinder.glb'),
    ]) {
      await change();
      const atOnce = window.__viewer.toScreen(point)!;
      await twoFrames();
      pairs.push([atOnce, window.__viewer.toScreen(point)!]);
    }
    return pairs;
  }, corner);
  for (const [atOnce, drawn] of places) expect(gap(atOnce, drawn)).toBeLessThan(0.01);
});

test('a saved view comes back to the pixel, also during a glide', async ({ page }) => {
  await openBox(page);
  const box = await canvasBox(page);
  await drag(page, centerOf(box), 180, 60);
  await drag(page, centerOf(box), 60, 40, 'right');
  await page.mouse.move(centerOf(box).x + 80, centerOf(box).y - 40);
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -300);
  await settle(page);
  const view = (await getView(page))!;
  const before = await Promise.all(CORNERS.map((corner) => toScreen(page, corner)));

  await page.evaluate(() => window.__viewer.resetView());
  await drag(page, centerOf(box), -300, 0);
  await setView(page, view);
  await settle(page);
  const after = await Promise.all(CORNERS.map((corner) => toScreen(page, corner)));
  after.forEach((corner, i) => expect(gap(corner, before[i]), `corner ${CORNERS[i]}`).toBeLessThan(0.5));
});

test('a view is kept in the coordinates of the file, not of the screen', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  // This scan's up is -y, so a camera above it has a negative y in the file.
  await loadFixture(page, 'pyramid.ply', { up: [0, -1, 0], unitScale: 1 });
  expect((await camera(page))[1]).toBeGreaterThan(0.5);
  const view = (await getView(page))!;
  expect(view.position[1]).toBeLessThan(-0.5);
  expect(apart(view.target, [0, -0.5, 0])).toBeLessThan(1e-5);
  const before = await camera(page);
  await page.evaluate(() => window.__viewer.resetView());
  await setView(page, view);
  expect(apart(await camera(page), before)).toBeLessThan(1e-4);
});

test('a view from a wide screen fits a tall one, and the other way round', async ({ page }) => {
  await openBox(page);
  await closePanel(page);
  // Two corners near the left and right edge of the middle square of a wide canvas.
  const ends: Vec3[] = [[-0.5, 0.25, 0], [0.5, 0.25, 0]];
  const wide: CameraView = { position: [0, 0.25, 1.4], target: [0, 0.25, 0], aspect: 16 / 9 };
  await setView(page, wide);
  await settle(page);
  const start = await camera(page);
  const shown = (await getView(page))!;

  await resize(page, 390, 844);
  await setView(page, shown);
  await settle(page);
  const canvas = await canvasBox(page);
  for (const end of ends) expect(inside(await toScreen(page, end), canvas), `${end} on the tall screen`).toBe(true);
  expect(apart(await camera(page), start), 'the camera stepped back').toBeGreaterThan(0.5);
  const tall = (await getView(page))!;

  // Back on the wide screen, the view saved on the tall one is the first view again.
  await resize(page, 1280, 720);
  await setView(page, tall);
  await settle(page);
  expect(apart(await camera(page), start)).toBeLessThan(1e-3);
});

test('stepping back for a tall screen does not go through a wall', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'slot.glb');
  // In the gap between two walls, looking at the right one: the left one is close behind.
  await setView(page, { position: [-0.06, 0.3, 0], target: [0.1, 0.3, 0], aspect: 16 / 9 });
  await settle(page);
  expect(apart(await camera(page), [-0.06, 0.3, 0])).toBeLessThan(1e-3);
});

test('a saved view stays when the canvas changes size', async ({ page }) => {
  await openBox(page);
  const view: CameraView = { position: [0.4, 0.6, 1.2], target: [0.1, 0.3, 0], aspect: 16 / 9 };
  await setView(page, view);
  const before = await camera(page);
  await resize(page, 1100, 700);
  await settle(page);
  expect(apart(await camera(page), before)).toBeLessThan(1e-3);
});

test('every pin placed on the helmet is in plain sight after going to it', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' }); // No flights, so no waiting for them.
  await openViewer(page, 'model=DamagedHelmet');
  await expect(page.getByTestId('model-chip')).toContainText('15,452 triangles', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  const { target, aspect } = (await getView(page))!;
  const c = centerOf(await canvasBox(page));
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const up = [0.8, -0.4, 1.6][i % 3];
    await setView(page, { position: [target[0] + 3 * Math.sin(angle), target[1] + up, target[2] + 3 * Math.cos(angle)], target, aspect });
    await settle(page); // The pins placed so far move with the model, out of the way of the clicks.
    for (const [x, y] of [[0, 0], [-90, -60], [80, 70], [-60, 90]]) await page.mouse.click(c.x + x, c.y + y);
  }
  const ids = await page.locator('.vw-pin').evaluateAll((pins) => pins.map((pin) => (pin as HTMLElement).dataset.id!));
  expect(ids.length).toBeGreaterThan(20);
  const hidden = await page.evaluate(async (all) => {
    const found: string[] = [];
    for (const id of all) {
      window.__viewer.focusPin(id);
      // Pins check what hides them in the first frame after 100 ms; frames can be slow, so count them.
      const start = performance.now();
      for (let frames = 0; frames < 2; ) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (performance.now() - start > 100) frames++;
      }
      if (document.querySelector(`.vw-pin[data-id="${id}"]`)!.hasAttribute('data-occluded')) found.push(id);
    }
    return found;
  }, ids);
  expect(hidden, `of ${ids.length} pins`).toEqual([]);
});

test('a file without a scene is an error, and the model on screen stays', async ({ page }) => {
  await openBox(page);
  const errors = await page.evaluate(async () => {
    const seen: string[] = [];
    window.__viewer.on('error', ({ code, message }) => seen.push(`${code}: ${message}`));
    await window.__viewer.load('/e2e-fixtures/no-scene.glb').catch(() => {});
    return seen;
  });
  expect(errors).toEqual(['load: Failed to load model "/e2e-fixtures/no-scene.glb": it has no scene']);
  expect((await toScreen(page, [0, 0.25, 0])).visible).toBe(true);
});

test('a part without positions does not stop the drawing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'no-positions.glb');
  await zoomIn(page);
  expect(insideBox(await camera(page))).toBe(false);
  expect(errors).toEqual([]);
});

/** Places pins by clicking on these points of the model, or of the canvas where there is no model. */
async function pinsAt(page: Page, ...points: Vec3[]): Promise<Pick<Pin, 'position' | 'normal'>[]> {
  await page.evaluate(() => {
    const placed: unknown[] = ((window as unknown as { placed: unknown[] }).placed = []);
    window.__viewer.enablePinPlacing(true);
    window.__viewer.on('pin-place', (pin) => placed.push(pin));
  });
  for (const point of points) {
    const { x, y } = await toScreen(page, point);
    await page.mouse.click(x, y);
  }
  return page.evaluate(() => (window as unknown as { placed: Pick<Pin, 'position' | 'normal'>[] }).placed);
}

test('lines in a model do not pull clicks away from its surface', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'lines.glb');
  // The middle of the front, then the air 20 cm above the box.
  const pins = await pinsAt(page, [0, 0.25, 0.125], [0, 0.7, 0]);
  expect(pins).toHaveLength(1);
  expect(apart(pins[0].position, [0, 0.25, 0.125])).toBeLessThan(0.005);
});

test('on a part that is stretched one way a pin still stands square on the surface', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'high-cylinder.glb');
  // An ellipse 0.5 wide and 1 high. Its normal at (x, y) runs along (x / 0.5², y / 1²).
  const [pin] = await pinsAt(page, [0.5 * Math.SQRT1_2, Math.SQRT1_2, 0]);
  const [x, y, z] = pin.position;
  const slope = Math.hypot(x / 0.25, y);
  expect(Math.abs(z)).toBeLessThan(0.01);
  expect(apart(pin.normal, [x / 0.25 / slope, y / slope, 0])).toBeLessThan(0.03);
});

test('both places where a model uses the same mesh are searched with its tree', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'twins.glb');
  await pinsAt(page, [0.6, 0.25, 0.125]);
  const own = await page.evaluate(() => {
    const found: boolean[] = [];
    (window.__viewer as unknown as WithTree).modelRoot.traverse((part) => {
      if (part.geometry) found.push(Object.hasOwn(part, 'raycast'));
    });
    return found;
  });
  expect(own).toEqual([true, true]);
});

test('a part that is drawn elsewhere than its vertices lie is hit where one sees it', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'morph.glb');
  // Every side of the box is drawn 1 m further out: the front lies at z = 1.125.
  const pins = await pinsAt(page, [0, 0.25, 1.125]);
  expect(pins).toHaveLength(1);
  expect(apart(pins[0].position, [0, 0.25, 1.125])).toBeLessThan(0.01);
});

test('on a character a pin stands square on the side one sees', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'character.glb');
  const [pin] = await pinsAt(page, [0.125, 0.25, 0]); // Its front looks to +x.
  expect(apart(pin.position, [0.125, 0.25, 0])).toBeLessThan(0.005);
  expect(apart(pin.normal, [1, 0, 0])).toBeLessThan(0.01);
});

test('a texture that is too large for the graphics card is scaled down', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await page.evaluate(() => {
    const make = window.createImageBitmap;
    const open = ((window as unknown as { __open: Set<ImageBitmap> }).__open = new Set<ImageBitmap>());
    window.createImageBitmap = async (...args: unknown[]) => {
      const picture = await (make as (...all: unknown[]) => Promise<ImageBitmap>)(...args);
      open.add(picture);
      picture.close = () => {
        open.delete(picture);
        ImageBitmap.prototype.close.call(picture);
      };
      return picture;
    };
  });
  await loadFixture(page, '16k-texture.glb');
  // The large original is given back at once.
  expect(await page.evaluate(() => (window as unknown as { __open: Set<ImageBitmap> }).__open.size)).toBe(0);
  const [red, green] = await meanColor(page, await patchAt(page, [0, 0.25, 0.125]));
  expect(red).toBeGreaterThan(green + 40);
  const widths = await page.evaluate(() => {
    const found: number[] = [];
    (window.__viewer as unknown as { modelRoot: { traverse(visit: (part: { material?: { map?: { image: { width: number } } } }) => void): void } })
      .modelRoot.traverse((part) => part.material?.map && found.push(part.material.map.image.width));
    return found;
  });
  expect(widths).toEqual([8192]);
});

test('a click with a tool does not keep the model from fitting a new window', async ({ page }) => {
  await openBox(page);
  await pinsAt(page, [0, 0.25, 0.125]);
  await resize(page, 390, 844);
  await settle(page);
  const canvas = await canvasBox(page);
  for (const corner of CORNERS) expect(inside(await toScreen(page, corner), canvas), `${corner}`).toBe(true);
});

test('on a tiny model a pan is kept too when the window changes its size', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'centimetre.glb');
  await drag(page, centerOf(await canvasBox(page)), 60, 0, 'right'); // About a millimetre in the scene.
  await settle(page);
  const target = () => page.evaluate(() => window.__viewer.getView()!.target);
  const panned = await target();
  await resize(page, 1000, 720);
  expect(apart(await target(), panned)).toBeLessThan(2e-5); // settle() takes a glide of 0.01 mm for standing.
});

test('the model stays in the picture while the window changes its size', async ({ page }) => {
  await openBox(page);
  // An observer made later is called later in the same frame: it sees what the browser is about to show.
  const middle = await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('.vp-stage canvas')!;
    const copy = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
    const seen: number[] = [];
    const observer = new ResizeObserver(() => {
      copy.clearRect(0, 0, 1, 1);
      copy.drawImage(canvas, canvas.width / 2, canvas.height / 2, 1, 1, 0, 0, 1, 1);
      seen.push(copy.getImageData(0, 0, 1, 1).data[3]);
    });
    observer.observe(canvas.parentElement!);
    for (let i = 1; i <= 5; i++) {
      canvas.parentElement!.style.width = `calc(100% - ${10 * i}px)`;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    return seen;
  });
  expect(middle.length).toBeGreaterThan(4);
  expect(Math.min(...middle)).toBe(255);
});

test('on an upright phone the camera stands further from a pin than on a wide screen', async ({ page }) => {
  await openBox(page);
  await closePanel(page);
  const distances: number[] = [];
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    await resize(page, width, height);
    await page.evaluate((pin) => { window.__viewer.setPins([pin]); window.__viewer.focusPin(pin.id); }, FRONT_PIN);
    await settle(page);
    distances.push(apart(await camera(page), FRONT_PIN.position));
  }
  expect(distances[1]).toBeGreaterThan(distances[0] * 1.5);
});

test('a drag that comes back to where it began is no click', async ({ page }) => {
  await openBox(page);
  await pinsAt(page);
  const { x, y } = await toScreen(page, [0, 0.25, 0.125]);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const dx of [40, 80, 40, 0]) await page.mouse.move(x + dx, y);
  await page.mouse.up();
  expect(await page.evaluate(() => (window as unknown as { placed: unknown[] }).placed)).toEqual([]);
});

test('after Ctrl+A a drag turns the model as before', async ({ page }) => {
  await openBox(page);
  const c = centerOf(await canvasBox(page));
  await page.mouse.click(c.x, c.y);
  await page.keyboard.press('Control+a');
  await drag(page, c, 300, 0);
  await settle(page);
  const selected = await camera(page);
  // The same drag from the same place, with nothing selected.
  await page.evaluate(() => {
    getSelection()!.removeAllRanges();
    window.__viewer.resetView();
  });
  await settle(page);
  await drag(page, c, 300, 0);
  await settle(page);
  expect(apart(selected, await camera(page))).toBeLessThan(0.05);
});

test('a pan that ends over the panel does not open the menu of the browser', async ({ page }) => {
  await openBox(page);
  // Counts the menus that would open, once every other listener has had its say.
  await page.evaluate(() => {
    const counter = window as unknown as { menus: number };
    counter.menus = 0;
    window.addEventListener('contextmenu', (event) => setTimeout(() => (counter.menus += event.defaultPrevented ? 0 : 1)));
  });
  const menus = () => page.evaluate(() => new Promise((resolve) => setTimeout(() => resolve((window as unknown as { menus: number }).menus), 50)));
  const c = centerOf(await canvasBox(page));
  const panel = centerOf((await page.getByRole('complementary', { name: 'Panel' }).boundingBox())!);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(panel.x, panel.y, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  expect(await menus()).toBe(0);
  // A right click on the panel itself is the browser's business.
  await page.mouse.click(panel.x, panel.y, { button: 'right' });
  expect(await menus()).toBe(1);
});

test('the focus on a pin outside the picture does not shift the others', async ({ page }) => {
  await openBox(page);
  await page.evaluate(() => {
    window.__viewer.setPins([
      { id: 'near', position: [0, 0.25, 0.125], normal: [0, 0, 1], title: 'Near' },
      { id: 'far', position: [0.5, 0.25, 0.125], normal: [0, 0, 1], title: 'Far' },
    ]);
    window.__viewer.setView({ position: [0, 0.25, 0.4], target: [0, 0.25, 0.125], aspect: 1.5 });
  });
  await settle(page);
  const [near, far] = [page.getByRole('button', { name: 'Pin 1: Near' }), page.getByRole('button', { name: 'Pin 2: Far' })];
  const picture = await canvasBox(page);
  expect(inside((await far.boundingBox())!, picture)).toBe(false);
  await far.focus();
  await settle(page);
  const [drawn, wanted] = [centerOf((await near.boundingBox())!), await toScreen(page, [0, 0.25, 0.125])];
  expect(Math.hypot(drawn.x - wanted.x, drawn.y - wanted.y)).toBeLessThan(1);
});

test('pins set before the first model wait for it', async ({ page }) => {
  await serveFixtures(page, 1500);
  await openViewer(page, '', [{ id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' }]);
  await page.evaluate((pin) => window.__viewer.setPins([pin]), FRONT_PIN);
  await expect(page.locator('.vw-pin')).toHaveCount(1);
  await expect(page.locator('.vw-pin')).toBeHidden();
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

test('a pin placed with a finger is named next, and the camera stays', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const page = await context.newPage();
  await openBox(page);
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  const before = await camera(page);
  const { x, y } = await toScreen(page, [0, 0.25, 0.125]);
  await page.touchscreen.tap(x, y);
  await expect(page.locator('.vw-pin')).toHaveCount(1);
  // The browser sends the events of a mouse click after a tap. They must not reach the new pin under the finger.
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Title of pin 1')).toBeFocused();
  expect(apart(await camera(page), before)).toBeLessThan(0.001);
  await context.close();
});

test('a tap counts though the finger rolls by 8 px, and a longer way turns the model', async ({ browser }) => {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await openBox(page);
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  const touch = await fingers(page);
  const slide = async (dx: number) => {
    const { x, y } = await toScreen(page, [0, 0.25, 0.125]);
    await touch('touchStart', [{ x, y, id: 1 }]);
    await touch('touchMove', [{ x: x + dx, y, id: 1 }]);
    await touch('touchEnd', []);
    await settle(page);
  };
  await slide(20);
  await expect(page.locator('.vw-pin')).toHaveCount(0);
  await slide(8);
  await expect(page.locator('.vw-pin')).toHaveCount(1);
  await context.close();
});

test('a drag or a pinch can begin on a pin, and only a click goes to the pin', async ({ browser }) => {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await openBox(page);
  await page.evaluate((pin) => {
    const clicks = ((window as unknown as { clicks: string[] }).clicks = []) as string[];
    window.__viewer.setPins([pin]);
    window.__viewer.on('pin-click', ({ id }) => clicks.push(id));
  }, FRONT_PIN);
  await settle(page);
  const clicks = () => page.evaluate(() => (window as unknown as { clicks: string[] }).clicks.length);
  const pin = page.locator('.vw-pin');
  const place = async () => centerOf((await pin.boundingBox())!);
  const away = (position: Vec3) => apart(position, [0, 0.25, 0]); // From the point the camera looks at.
  const touch = await fingers(page);

  const begin = await camera(page);
  let { x, y } = await place();
  await touch('touchStart', [{ x, y, id: 1 }]);
  for (let step = 1; step <= 5; step++) await touch('touchMove', [{ x: x + step * 10, y, id: 1 }]);
  await touch('touchEnd', []);
  await settle(page);
  const turned = await camera(page);
  expect(apart(turned, begin)).toBeGreaterThan(0.2);
  expect(away(turned)).toBeCloseTo(away(begin), 2);

  ({ x, y } = await place());
  const [thumb, finger] = [{ x, y, id: 1 }, { x: x + 50, y: y - 50, id: 2 }];
  await touch('touchStart', [thumb]);
  await touch('touchStart', [thumb, finger]);
  for (let step = 1; step <= 5; step++) await touch('touchMove', [thumb, { ...finger, x: finger.x + step * 10, y: finger.y - step * 10 }]);
  await touch('touchEnd', []);
  await settle(page);
  const near = await camera(page);
  expect(away(near)).toBeLessThan(0.8 * away(turned));

  ({ x, y } = await place());
  await drag(page, { x: x - 40, y }, -80, 0); // drag() takes the middle of the way.
  await settle(page);
  expect(apart(await camera(page), near)).toBeGreaterThan(0.2);
  expect(await clicks()).toBe(0);
  await pin.click();
  expect(await clicks()).toBe(1);
  await pin.press('Enter');
  expect(await clicks()).toBe(2);
  await context.close();
});

test('a pinch is not a click: it places no pin, whichever finger lifts first', async ({ browser }) => {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await openBox(page);
  await page.evaluate(() => {
    const placed = ((window as unknown as { placed: number[] }).placed = []) as number[];
    window.__viewer.enablePinPlacing(true);
    window.__viewer.on('pin-place', () => placed.push(1));
  });
  const placed = () => page.evaluate(() => (window as unknown as { placed: number[] }).placed.length);
  const { x, y } = await toScreen(page, [0, 0.25, 0.125]);
  const touch = await fingers(page);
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
