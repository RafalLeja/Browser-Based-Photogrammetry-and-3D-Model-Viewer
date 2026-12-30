// Measuring through the page: the tools in the dock, the results in the Measure tab, checked
// against a box of known size: 1 m wide (x), 0.5 m high (y, standing on y = 0), 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { boxGlb } from './fixtures.ts';
import { canvasBox, centerOf, clickPoint, drag, dropFile, loadFixture, openViewer, serveFixtures, settle, toScreen } from './helpers.ts';

// Points on the top face, 1 cm in from the box's ends and half a centimetre from its long edges.
const LEFT_FRONT: Vec3 = [-0.49, 0.5, 0.12];
const RIGHT_FRONT: Vec3 = [0.49, 0.5, 0.12];
const RIGHT_BACK: Vec3 = [0.49, 0.5, -0.12];
const EMPTY = 'No measurements yet. Choose Distance, Angle or Height in the toolbar.';

const METRES: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, units: 1 };

/** Every length in a line of text, in metres (or model units). */
const lengthsIn = (text: string) =>
  [...text.matchAll(/(\d+(?:\.\d+)?) (mm|cm|m|units)\b/g)].map(([, value, unit]) => Number(value) * METRES[unit]);
const degreesIn = (text: string) => Number(/(\d+(?:\.\d+)?)°/.exec(text)?.[1]);
const near = (value: number, expected: number, share: number) => Math.abs(value - expected) <= expected * share;

const tool = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const results = (page: Page) => page.getByRole('list', { name: 'Measurements' }).getByRole('listitem');

async function openBox(page: Page) {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'box.glb');
}

/** Picks the tool, clicks the points, and returns the newest result line. */
async function measure(page: Page, name: string, points: Vec3[]): Promise<string> {
  await tool(page, name).click();
  const before = await results(page).count();
  for (const point of points) await clickPoint(page, point);
  await expect(results(page)).toHaveCount(before + 1);
  return (await results(page).first().textContent()) ?? '';
}

test('a box edge measures its true length', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Distance').click();
  // Choosing a measuring tool shows the Measure tab, where the results appear.
  await expect(page.getByRole('tab', { name: 'Measure' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(EMPTY)).toBeVisible();
  const text = await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  expect(text).toMatch(/^Distance /);
  expect(near(lengthsIn(text)[0], 0.98, 0.005), text).toBe(true);
});

test('choosing the tool again goes on with the started measurement', async ({ page }) => {
  await openBox(page);
  const hint = page.getByTestId('hint');
  await tool(page, 'Distance').click();
  await clickPoint(page, LEFT_FRONT);
  await expect(hint).toHaveText('Distance: click the second point. Esc cancels.');
  await page.keyboard.press('d');
  // The first point is still set, so the next click ends the line, and the hint has to say so.
  await expect(page.locator('.vw-dot.vw-pending:visible')).not.toHaveCount(0);
  await expect(hint).toHaveText('Distance: click the second point. Esc cancels.');
  await clickPoint(page, RIGHT_FRONT);
  await expect(results(page)).toHaveCount(1);
  await expect(hint).toHaveText('Distance: click the first point. Esc cancels.');
});

test('a box corner measures 90 degrees', async ({ page }) => {
  await openBox(page);
  const text = await measure(page, 'Angle', [LEFT_FRONT, RIGHT_FRONT, RIGHT_BACK]);
  expect(text).toMatch(/^Angle /);
  expect(Math.abs(degreesIn(text) - 90), text).toBeLessThanOrEqual(0.5);
});

test('height splits into rise, run and slope', async ({ page }) => {
  await openBox(page);
  const text = await measure(page, 'Height', [[-0.49, 0.01, 0.125], RIGHT_FRONT]);
  const [high, level] = lengthsIn(text);
  expect(near(high, 0.49, 0.01), text).toBe(true);
  expect(near(level, 0.98, 0.01), text).toBe(true);
  expect(Math.abs(degreesIn(text) - 26.6), text).toBeLessThanOrEqual(0.5);
});

test('a curved path follows the surface', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'half-cylinder.glb');
  // From above, both points face the camera; from the first view one is on the far side.
  await drag(page, centerOf(await canvasBox(page)), 0, 400);
  await settle(page);
  const text = await measure(page, 'Distance', [[-0.433, 0.25, 0], [0.433, 0.25, 0]]);
  expect(text).toContain('along the surface');
  const [straight, surface] = lengthsIn(text);
  expect(near(straight, 0.866, 0.01), text).toBe(true);
  expect(near(surface, 1.047, 0.02), text).toBe(true);
});

test('units convert the same length', async ({ page }) => {
  await openBox(page);
  const auto = await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  const unit = page.getByLabel('Show lengths in');
  const readings: number[] = [];
  for (const [value, pattern] of [['cm', /^Distance \d+\.\d cm$/], ['mm', /^Distance \d+\.\d mm$/], ['m', /^Distance \d\.\d{3} m$/]] as const) {
    await unit.selectOption(value);
    await expect(results(page).first()).toHaveText(pattern);
    readings.push(lengthsIn((await results(page).first().textContent())!)[0]);
  }
  expect(near(readings[0], 0.98, 0.005), auto).toBe(true);
  for (const reading of readings) expect(Math.abs(reading - readings[0])).toBeLessThanOrEqual(0.001);
  // The label on the line follows the same unit.
  await expect(page.locator('.vw-measure-label:visible')).toHaveText(/^\d\.\d{3} m$/);
});

test('calibrating a scan scales every length', async ({ page }) => {
  await openViewer(page);
  await dropFile(page, 'box.glb', boxGlb());
  await expect(page.getByTestId('model-chip')).toContainText('Size not set');
  await settle(page);
  const edge = await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  expect(edge).toMatch(/ units$/);
  expect(near(lengthsIn(edge)[0], 0.98, 0.005), edge).toBe(true);
  const unit = page.getByLabel('Show lengths in');
  await expect(unit).toBeDisabled();
  await expect(page.getByText('Set the real size first')).toBeVisible();
  await expect(page.getByText('Not set: lengths are in model units')).toBeVisible();

  await page.getByLabel('Real length of the last distance').fill('49 cm');
  await page.getByRole('button', { name: 'Apply' }).click();
  // The distance the scale was set from now reads its real length, in the list and on the line.
  await expect(results(page).first()).toHaveText('Distance 49.0 cm');
  await expect(page.locator('.vw-measure-label:visible')).toHaveText('49.0 cm');
  const scale = page.getByText(/^Set from your 49\.0 cm distance: 1 unit = /);
  await expect(scale).toBeVisible();
  expect(near(lengthsIn((await scale.textContent())!.split('=')[1])[0], 0.5, 0.006)).toBe(true);
  await expect(unit).toBeEnabled();

  const depth = await measure(page, 'Distance', [RIGHT_FRONT, RIGHT_BACK]);
  expect(near(lengthsIn(depth)[0], 0.12, 0.01), depth).toBe(true);
});

test('a bad real length shows why', async ({ page }) => {
  await openBox(page);
  await page.getByRole('tab', { name: 'Measure' }).click();
  const field = page.getByLabel('Real length of the last distance');
  await expect(field).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  await expect(field).toHaveAttribute('placeholder', 'e.g. 30 cm');
  // Typing letters that are also shortcuts (a for Angle) stays in the field.
  await field.fill('abc');
  await field.press('Enter');
  await expect(page.getByText('Could not read “abc” as a length. Type one such as 30 cm, 450 mm or 1.2 m.')).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
});

test('labels and dots stay on their points as the camera moves', async ({ page }) => {
  await openBox(page);
  await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  const label = page.locator('.vw-measure-label:visible');
  const dots = page.locator('.vw-dot:visible');
  // The page's reset of every element's padding must not squeeze the text against the pill.
  await expect(label).toHaveCSS('padding', '4px 8px');
  // The overlay puts a straight line's label halfway between its ends on screen, and a dot on each end.
  async function onPoints(): Promise<number> {
    const [a, b] = await Promise.all([toScreen(page, LEFT_FRONT), toScreen(page, RIGHT_FRONT)]);
    const box = (await label.boundingBox())!;
    const centre = box.x + box.width / 2;
    expect(Math.abs(centre - (a.x + b.x) / 2)).toBeLessThanOrEqual(2);
    await expect(dots).toHaveCount(2);
    // 3 px, because Firefox and Safari report the click in whole pixels.
    for (const [index, end] of [a, b].entries()) {
      const dot = (await dots.nth(index).boundingBox())!;
      expect(Math.abs(dot.x + dot.width / 2 - end.x)).toBeLessThanOrEqual(3);
      expect(Math.abs(dot.y + dot.height / 2 - end.y)).toBeLessThanOrEqual(3);
    }
    return centre;
  }
  const before = await onPoints();
  await tool(page, 'Move').click();
  await drag(page, centerOf(await canvasBox(page)), 200, 60);
  await settle(page);
  const after = await onPoints();
  expect(Math.abs(after - before)).toBeGreaterThan(20);
});

test('clear all removes lines and results', async ({ page }) => {
  await openBox(page);
  await measure(page, 'Distance', [LEFT_FRONT, RIGHT_FRONT]);
  await measure(page, 'Angle', [LEFT_FRONT, RIGHT_FRONT, RIGHT_BACK]);
  await expect(results(page)).toHaveCount(2);
  await expect(results(page).first()).toContainText('Angle'); // Newest first.
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.locator('.vw-measure')).toHaveCount(0);
  await expect(results(page)).toHaveCount(0);
  await expect(page.getByText(EMPTY)).toBeVisible();
});
