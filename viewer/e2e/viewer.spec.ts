// The viewer page around the engine: model chip, tool dock, panel, states and keyboard.
// The box fixture is 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { boxGlb } from './fixtures.ts';
import { canvasBox, centerOf, clickPoint, drag, dropFile, loadFixture, openViewer, serveFixtures, settle, toScreen } from './helpers.ts';

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const FRONT: Vec3 = [0, 0.25, 0.125];
const BOX_FROM_API = { id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' };

const tool = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const chip = (page: Page) => page.getByTestId('model-chip');
const hint = (page: Page) => page.getByTestId('hint');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });

async function openBox(page: Page) {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'box.glb');
}

async function corners(page: Page) {
  return Promise.all(CORNERS.map((corner) => toScreen(page, corner)));
}

test('the page shows stage, chip, dock and panel without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await openViewer(page);
  await expect(page.locator('.vp-stage canvas')).toBeVisible();
  await expect(chip(page)).toContainText('Damaged Helmet');
  await expect(chip(page)).toContainText('triangles', { timeout: 30_000 });
  await expect(page.getByRole('toolbar', { name: 'Tools' })).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Panel' }).getByRole('tab')).toHaveText(['Scene', 'Measure', 'Pins']);
  expect(errors).toEqual([]);
});

test('the chip reads the box size and triangles', async ({ page }) => {
  await openBox(page);
  await expect(chip(page)).toContainText('12 triangles');
  await expect(chip(page)).toContainText('1.00 m × 50.0 cm × 25.0 cm');
  await expect(chip(page)).toContainText('WebGL 2');
});

test('a loading bar shows while a model downloads', async ({ page }) => {
  await serveFixtures(page, 800);
  await openViewer(page, '', [BOX_FROM_API]);
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(chip(page)).toContainText('12 triangles');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test('a missing file shows the error card and recovers', async ({ page }) => {
  await openViewer(page, 'model=errorTest');
  const alert = page.getByRole('alert');
  await expect(alert.getByRole('heading', { name: 'Could not open this model' })).toBeVisible();
  await expect(alert).toContainText('HTTP 404');
  await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(alert.getByRole('link', { name: 'Back to the gallery' })).toHaveAttribute('href', '/');
  await alert.getByRole('button', { name: 'Choose another model' }).click();
  const picker = page.getByLabel('Model', { exact: true });
  await expect(picker).toBeFocused();
  await picker.selectOption({ label: 'Damaged Helmet' });
  await expect(alert).toHaveCount(0);
  await expect(chip(page)).toContainText('triangles', { timeout: 30_000 });
});

test('a web page sent in place of a scan is an error, and the model on screen stays', async ({ page }) => {
  await serveFixtures(page);
  // Hosts of single-page sites answer a missing file with their start page and status 200.
  await page.route('**/lost.ply', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>\n<html></html>\n' }));
  await openViewer(page, '', [BOX_FROM_API, { id: 'lost', title: 'Lost', modelUrl: '/e2e-fixtures/lost.ply' }]);
  await expect(chip(page)).toContainText('12 triangles');
  await page.getByLabel('Model', { exact: true }).selectOption('lost');
  await expect(page.getByRole('alert')).toContainText('no points');
  await expect(chip(page)).toContainText('12 triangles');
});

test('the dev server answers 404 for a missing file of every kind the viewer opens', async ({ request }) => {
  for (const file of ['models/none.glb', 'models/none.gltf', 'models/none.ply', 'hdr/none.hdr']) {
    expect((await request.get(`/${file}`)).status(), file).toBe(404);
  }
});

test('an unknown model id says so', async ({ page }) => {
  await openViewer(page, 'model=nope');
  await expect(page.getByRole('status').filter({ hasText: 'No model called' })).toHaveText(
    'No model called “nope”. Showing Damaged Helmet.',
  );
  await expect(chip(page)).toContainText('Damaged Helmet');
});

test('dropping a .glb opens it, other files are refused', async ({ page }) => {
  await openViewer(page);
  await dropFile(page, 'box.glb', boxGlb());
  await expect(chip(page)).toContainText('box.glb');
  await expect(chip(page)).toContainText('12 triangles');
  await expect(chip(page)).toContainText('Size not set');
  await dropFile(page, 'notes.txt', Buffer.from('not a model'));
  await expect(page.getByText('“notes.txt” can\'t be opened. Use a .glb, .gltf or .ply file.')).toBeVisible();
  await expect(chip(page)).toContainText('box.glb');
});

test('dock tools switch and Esc cancels then returns to Move', async ({ page }) => {
  await openBox(page);
  await expect(tool(page, 'Move')).toHaveAttribute('aria-pressed', 'true');
  await expect(hint(page)).toBeHidden();
  await tool(page, 'Distance').click();
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool(page, 'Move')).toHaveAttribute('aria-pressed', 'false');
  await expect(hint(page)).toHaveText('Distance: click the first point. Esc cancels.');
  // A started measurement shows hollow dots; Esc drops it and keeps the tool.
  const pendingDots = page.locator('.vw-dot.vw-pending:visible');
  await clickPoint(page, FRONT);
  await expect(hint(page)).toHaveText('Distance: click the second point. Esc cancels.');
  await expect(pendingDots).not.toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(hint(page)).toHaveText('Distance: click the first point. Esc cancels.');
  await expect(pendingDots).toHaveCount(0);
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  // A finished line stays when a later one is cancelled.
  const labels = page.locator('.vw-measure-label:visible');
  await clickPoint(page, FRONT);
  await clickPoint(page, [0.25, 0.25, 0.125]);
  await expect(labels).toHaveCount(1);
  await clickPoint(page, FRONT);
  await expect(pendingDots).not.toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pendingDots).toHaveCount(0);
  await expect(labels).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(tool(page, 'Move')).toHaveAttribute('aria-pressed', 'true');
  await expect(hint(page)).toBeHidden();
});

test('keyboard shortcuts switch tools and toggle the view', async ({ page }) => {
  await openBox(page);
  for (const [key, name] of [['d', 'Distance'], ['a', 'Angle'], ['h', 'Height'], ['p', 'Pin'], ['v', 'Move']]) {
    await page.keyboard.press(key);
    await expect(tool(page, name)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.keyboard.press('p');
  await expect(hint(page)).toHaveText('Pin: click the model to place a pin. Esc stops.');
  await page.keyboard.press('Escape');
  await expect(tool(page, 'Move')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('t');
  await expect(tool(page, 'Auto-turn')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('t');
  await expect(tool(page, 'Auto-turn')).toHaveAttribute('aria-pressed', 'false');
  await expect(tool(page, 'Panel')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('i');
  await expect(tool(page, 'Panel')).toHaveAttribute('aria-expanded', 'false');
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('i');
  await expect(panel(page)).toBeVisible();
  for (const name of ['Move', 'Distance', 'Angle', 'Height', 'Pin', 'Reset view', 'Auto-turn', 'Fullscreen', 'Panel', 'Help']) {
    await expect(tool(page, name)).toHaveAttribute('aria-keyshortcuts', /.+/);
  }
});

test('reset view returns to the first view', async ({ page }) => {
  await openBox(page);
  const first = await corners(page);
  await drag(page, centerOf(await canvasBox(page)), 240, 90);
  await settle(page);
  const moved = await corners(page);
  expect(Math.hypot(moved[0].x - first[0].x, moved[0].y - first[0].y)).toBeGreaterThan(20);
  await tool(page, 'Reset view').click();
  await settle(page);
  const after = await corners(page);
  after.forEach((point, i) => {
    expect(Math.abs(point.x - first[i].x), `corner ${CORNERS[i]} x`).toBeLessThan(1);
    expect(Math.abs(point.y - first[i].y), `corner ${CORNERS[i]} y`).toBeLessThan(1);
  });
});

test('auto-turn moves the model and stops', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Auto-turn').click();
  const before = await toScreen(page, CORNERS[0]);
  await page.waitForTimeout(1000);
  const turned = await toScreen(page, CORNERS[0]);
  expect(Math.hypot(turned.x - before.x, turned.y - before.y)).toBeGreaterThan(2);
  await tool(page, 'Auto-turn').click();
  await settle(page);
  const stopped = await toScreen(page, CORNERS[0]);
  await page.waitForTimeout(500);
  const later = await toScreen(page, CORNERS[0]);
  expect(Math.hypot(later.x - stopped.x, later.y - stopped.y)).toBeLessThan(0.5);
});

test('fullscreen toggles', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Fullscreen').click();
  await expect(tool(page, 'Fullscreen')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  await tool(page, 'Fullscreen').click();
  await expect(tool(page, 'Fullscreen')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
});

test('help opens, lists the keys and closes with Esc', async ({ page }) => {
  await openBox(page);
  const help = page.getByRole('dialog', { name: 'Viewer help' });
  await page.keyboard.press('d');
  await page.keyboard.press('?');
  await expect(help).toBeVisible();
  await expect(help.getByRole('heading', { name: 'Controls' })).toBeVisible();
  await expect(help.getByRole('row', { name: /Distance/ })).toContainText('D');
  // Keys go to the dialog while it is open: Esc closes it and leaves the tool alone.
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  await tool(page, 'Help').click();
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(tool(page, 'Help')).toBeFocused();
  await tool(page, 'Help').click();
  await help.getByRole('button', { name: 'Close' }).click();
  await expect(help).toBeHidden();
});

test('a phone gets a bottom sheet and no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBox(page);
  await expect(panel(page)).toBeHidden();
  await expect(tool(page, 'Panel')).toHaveAttribute('aria-expanded', 'false');
  await tool(page, 'Panel').click();
  await expect(panel(page)).toBeVisible();
  const sheet = (await panel(page).boundingBox())!;
  expect(sheet.width).toBeGreaterThan(340);
  expect(sheet.y).toBeGreaterThan(844 / 3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const button of await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
});
