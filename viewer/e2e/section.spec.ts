// The cross-section: a plane cuts the model open, and clicks, pins, the camera and the shadow keep
// to the part that is left. The box fixture is 1 m wide (x), 0.5 m high (y, standing on y = 0) and
// 0.25 m deep (z), and the default view shows it from the front right, a little from above.
import { expect, test, type Page } from '@playwright/test';
import type { Section, Vec3, ViewerEvents } from '../src/types.ts';
import {
  camera, canvasBox, centerOf, clickPoint, inside, loadFixture, meanColor, openViewer, patchAt, serveFixtures, setValue,
  settle, toScreen,
} from './helpers.ts';

type Color = [number, number, number];

/** On the front of the box, in its left and in its right half. */
const LEFT: Vec3 = [-0.3, 0.25, 0.125];
const RIGHT: Vec3 = [0.3, 0.25, 0.125];
/** Inside the box: only the cut between those halves lays it open. */
const MIDDLE: Vec3 = [0, 0.25, 0];
/** Keeps the left half. */
const HALF: Section = { axis: 'x', position: 0.5 };

const tool = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const pins = (page: Page) => page.locator('.vw-pin');
const difference = (a: Color, b: Color) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
/** The cut face is orange; the box and the page behind it are grey. */
const isCutFace = ([red, , blue]: Color) => red - blue > 100;
const insideBox = ([x, y, z]: Vec3) => Math.abs(x) < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.125;

async function open(page: Page, model = 'box.glb') {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, model);
}

async function cut(page: Page, section: Section | null) {
  await page.evaluate((next) => window.__viewer.setSection(next), section);
  await settle(page);
}

/** The colour on screen where a point of the model is, or would be. */
const colorAt = async (page: Page, point: Vec3, size = 10): Promise<Color> => meanColor(page, await patchAt(page, point, size));

/** Keeps the lengths of finished distances, to compare them without rounding. */
async function recordDistances(page: Page): Promise<() => Promise<ViewerEvents['measure'][]>> {
  await page.evaluate(() => {
    const lines: ViewerEvents['measure'][] = [];
    (window as unknown as { lines: ViewerEvents['measure'][] }).lines = lines;
    window.__viewer.on('measure', (line) => lines.push(line));
  });
  return () => page.evaluate(() => (window as unknown as { lines: ViewerEvents['measure'][] }).lines);
}

test('a cross-section takes one part away and fills the cut', async ({ page }) => {
  await open(page);
  const [left, right] = [await colorAt(page, LEFT), await colorAt(page, RIGHT)];
  await cut(page, { axis: 'x', position: 0 });
  // The page behind the box, which is not the same everywhere.
  const [noLeft, noRight] = [await colorAt(page, LEFT), await colorAt(page, RIGHT)];
  expect(difference(noLeft, left), 'position 0 leaves nothing').toBeGreaterThan(10);
  expect(difference(noRight, right), 'position 0 leaves nothing').toBeGreaterThan(10);

  await cut(page, HALF);
  expect(difference(await colorAt(page, LEFT), left), 'the left half is as before').toBeLessThan(2);
  expect(difference(await colorAt(page, RIGHT), noRight), 'the right half is gone').toBeLessThan(2);
  expect(isCutFace(await colorAt(page, MIDDLE)), 'the cut is filled').toBe(true);

  await cut(page, { ...HALF, flip: true });
  expect(difference(await colorAt(page, LEFT), noLeft), 'the left half is gone').toBeLessThan(2);
  expect(difference(await colorAt(page, RIGHT), right), 'the right half is as before').toBeLessThan(2);

  for (const whole of [{ axis: 'x', position: 1 }, null] satisfies (Section | null)[]) {
    await cut(page, whole);
    expect(difference(await colorAt(page, LEFT), left)).toBeLessThan(2);
    expect(difference(await colorAt(page, RIGHT), right)).toBeLessThan(2);
  }
});

test('the cut face is one even colour down to the ground', async ({ page }) => {
  await open(page);
  await cut(page, { axis: 'z', position: 0.5 });
  const face = await colorAt(page, [0, 0.25, 0], 4);
  expect(isCutFace(face)).toBe(true);
  // Low on the cut face one sees the inner side of the box's floor, which lies in the shadow's plane.
  for (const x of [-0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3]) {
    expect(difference(await colorAt(page, [x, 0, -0.06], 4), face), `at x = ${x}`).toBeLessThan(4);
  }
});

test('the ground shadow loses the part that is cut away', async ({ page }) => {
  await open(page);
  const [floorLeft, floorRight]: Vec3[] = [[-0.3, 0, 0.14], [0.3, 0, 0.14]];
  const shadow = (opacity: number) => page.evaluate((value) => window.__viewer.setLighting({ groundShadow: { opacity: value } }), opacity);
  await shadow(0);
  await settle(page);
  const bare = await colorAt(page, floorRight, 6);
  await shadow(1);
  await settle(page);
  const [left, right] = [await colorAt(page, floorLeft, 6), await colorAt(page, floorRight, 6)];
  expect(difference(right, bare)).toBeGreaterThan(10);
  await cut(page, HALF);
  expect(difference(await colorAt(page, floorRight, 6), bare), 'under the half that is gone').toBeLessThan(3);
  expect(difference(await colorAt(page, floorLeft, 6), left), 'under the half that stays').toBeLessThan(3);
  await cut(page, null);
  expect(difference(await colorAt(page, floorRight, 6), right), 'with the whole box again').toBeLessThan(2);
});

test('the next model is cut in the same way, a scan that was turned upright too', async ({ page }) => {
  await open(page);
  await cut(page, { axis: 'y', position: 0.5 });
  // The pyramid's file has its tip at y = -1, so half its height is y = -0.5.
  await loadFixture(page, 'pyramid.ply', { up: [0, -1, 0], unitScale: 1 });
  expect(isCutFace(await colorAt(page, [0, -0.5, 0]))).toBe(true);
  const tip = await colorAt(page, [0, -0.95, 0], 6);
  await cut(page, null);
  expect(difference(await colorAt(page, [0, -0.95, 0], 6), tip), 'the tip was gone').toBeGreaterThan(10);
});

test('a point cloud loses the points that are cut away', async ({ page }) => {
  await open(page, 'points.ply');
  // On the right side, where no point of the left half shows behind it.
  const place: Vec3 = [0.5, 0, -0.35];
  const whole = await colorAt(page, place, 60);
  await cut(page, { axis: 'x', position: 0 });
  const nothing = await colorAt(page, place, 60);
  expect(whole).not.toEqual(nothing);
  await cut(page, HALF);
  expect(await colorAt(page, place, 60)).toEqual(nothing);
  await cut(page, null);
  expect(await colorAt(page, place, 60)).toEqual(whole);
});

test('distances on the cut face are true, and have no way along the surface', async ({ page }) => {
  await open(page);
  await cut(page, HALF);
  const distances = await recordDistances(page);
  await tool(page, 'Distance').click();
  await clickPoint(page, [0, 0.1, -0.05]);
  await clickPoint(page, [0, 0.4, 0.05]);
  const [line] = await distances();
  expect(line.start[0]).toBeCloseTo(0, 5);
  expect(line.end[0]).toBeCloseTo(0, 5);
  expect(Math.abs(line.distance - Math.hypot(0.3, 0.1))).toBeLessThan(0.005);
  expect(line.surfaceDistance).toBeNull();
  await expect(page.getByRole('list', { name: 'Measurements' })).toHaveText(/^Distance 31\.\d cm$/);
});

test('a click goes through the part that is cut away', async ({ page }) => {
  // Two walls with a gap between them. The right one stands in front of the left one's inner side.
  await open(page, 'slot.glb');
  const distances = await recordDistances(page);
  await tool(page, 'Distance').click();
  const measure = async () => {
    await clickPoint(page, [-0.1, 0.3, 0.1]);
    await clickPoint(page, [-0.1, 0.3, 0.3]);
    return (await distances()).at(-1)!;
  };
  expect((await measure()).start[0], 'on the right wall').toBeGreaterThan(0.09);
  await cut(page, HALF);
  const line = await measure();
  expect(line.start[0], 'on the inner side of the left wall').toBeCloseTo(-0.1, 4);
  expect(line.distance).toBeCloseTo(0.2, 2);
  expect(line.surfaceDistance).toBeCloseTo(0.2, 2);
});

test('a pin goes on the surface that is left, never on the cut face', async ({ page }) => {
  await open(page);
  await page.getByLabel('Cross-section').selectOption({ label: 'Left to right' });
  await tool(page, 'Pin').click();
  await expect(page.getByTestId('hint')).toHaveText('Pin: click the surface, not the cut face. Esc stops.');
  await clickPoint(page, MIDDLE);
  await settle(page);
  await expect(pins(page)).toHaveCount(0);
  await clickPoint(page, LEFT);
  await expect(pins(page)).toHaveCount(1);
});

test('pins dim on the part that is cut away, and clear where it hid them', async ({ page }) => {
  await open(page, 'slot.glb');
  await page.evaluate(() => window.__viewer.setPins([
    { id: 'gone', position: [0.3, 0.25, 0.5], normal: [0, 0, 1], title: 'On the right wall' },
    { id: 'freed', position: [-0.1, 0.3, 0.1], normal: [1, 0, 0], title: 'Inside the gap' },
  ]));
  const [gone, freed] = [pins(page).nth(0), pins(page).nth(1)];
  await expect(gone).not.toHaveAttribute('data-occluded');
  await expect(freed).toHaveAttribute('data-occluded');
  await cut(page, HALF);
  await expect(gone).toHaveAttribute('data-occluded');
  await expect(freed).not.toHaveAttribute('data-occluded');
  await cut(page, null);
  await expect(gone).not.toHaveAttribute('data-occluded');
  await expect(freed).toHaveAttribute('data-occluded');
});

test('the camera goes into the cut, stops at the cut face, and steps out when the cut closes', async ({ page }) => {
  await open(page);
  await cut(page, HALF);
  // From the right, looking at a point behind the cut face.
  await page.evaluate(() => window.__viewer.setView({ position: [1.5, 0.25, 0], target: [-0.3, 0.25, 0], aspect: 16 / 9 }));
  const center = centerOf(await canvasBox(page));
  await page.mouse.move(center.x, center.y);
  const zoomIn = async () => {
    for (let step = 0; step < 40; step++) await page.mouse.wheel(0, -400);
    await settle(page);
  };
  /** The camera is out of the box, still on its right side, and shows all of it. */
  const expectOutside = async () => {
    const [x, y, z] = await camera(page);
    expect(insideBox([x, y, z]), `the camera is at ${[x, y, z]}`).toBe(false);
    expect(x).toBeGreaterThan(0.5);
    const canvas = await canvasBox(page);
    for (const corner of [[-0.5, 0, -0.125], [0.5, 0.5, 0.125]] satisfies Vec3[]) expect(inside(await toScreen(page, corner), canvas)).toBe(true);
  };

  await zoomIn();
  const [x] = await camera(page);
  expect(x, 'in front of the cut face').toBeGreaterThan(0);
  expect(x, 'where the right half was').toBeLessThan(0.1);

  // The cut moves on and leaves the camera inside the box.
  await cut(page, { axis: 'x', position: 0.9 });
  await expectOutside();
  await cut(page, HALF);
  await zoomIn();
  expect((await camera(page))[0], 'where the right half was').toBeLessThan(0.4);
  await cut(page, null);
  await expectOutside();
});

test('a cut that closes during a flight to a pin does not leave the camera in the model', async ({ page }) => {
  await open(page, 'slot.glb');
  await cut(page, HALF);
  const goToPin = async (close: boolean) => {
    await page.evaluate((closeNow) => {
      window.__viewer.setPins([{ id: 'p', position: [-0.1, 0.3, 0.1], normal: [1, 0, 0], title: 'Inside the gap' }]);
      window.__viewer.focusPin('p');
      if (closeNow) window.__viewer.setSection(null);
    }, close);
    await settle(page);
    const [x, y, z] = await camera(page);
    return x > 0.1 && x < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.5;
  };
  expect(await goToPin(false), 'the flight ends where the right wall was').toBe(true);
  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  expect(await goToPin(true), 'the camera is in the right wall').toBe(false);
});

test('the Scene tab sets the cut, and None shows the whole model', async ({ page }) => {
  await open(page);
  const whole = await colorAt(page, RIGHT);
  const section = page.getByLabel('Cross-section');
  const position = page.getByLabel('Cut position');
  await expect(section).toHaveValue('none');
  await expect(position, 'nothing to move without a cut').toHaveCount(0);

  await section.selectOption({ label: 'Left to right' });
  await expect(position).toHaveValue('0.5');
  await settle(page);
  expect(isCutFace(await colorAt(page, MIDDLE))).toBe(true);

  await setValue(position, '0.9');
  await settle(page);
  expect(difference(await colorAt(page, RIGHT), whole)).toBeLessThan(2);
  await page.getByLabel('Keep the other side').check();
  await settle(page);
  expect(difference(await colorAt(page, RIGHT), whole)).toBeGreaterThan(10);

  await section.selectOption({ label: 'None' });
  await expect(position).toHaveCount(0);
  await settle(page);
  expect(difference(await colorAt(page, RIGHT), whole)).toBeLessThan(2);
});
