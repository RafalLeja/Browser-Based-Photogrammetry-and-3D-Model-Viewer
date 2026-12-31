// The viewer page around the engine: model chip, tool dock, panel, states and keyboard.
// The box fixture is 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { boxGlb, dracoGlb, pyramidPly } from './fixtures.ts';
import {
  canvasBox, centerOf, clickPoint, drag, dropFile, expectUncovered, loadFixture, openViewer, serveFixtures, settle, toScreen,
} from './helpers.ts';

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const FRONT: Vec3 = [0, 0.25, 0.125];
const BOX_FROM_API = { id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' };
const GONE_FROM_API = { id: 'gone', title: 'Gone', modelUrl: '/e2e-fixtures/gone.glb' };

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

test('the error card fits a page that is enlarged to 400 %', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 }); // A window of 1280 × 1024.
  await openViewer(page, 'model=errorTest');
  const card = (await page.getByRole('alert').boundingBox())!;
  const room = (await page.locator('.vp').boundingBox())!;
  expect(card.y).toBeGreaterThanOrEqual(room.y);
  expect(card.y + card.height).toBeLessThanOrEqual(room.y + room.height);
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

test('after a failed load the chip still describes the model on screen', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, '', [BOX_FROM_API, GONE_FROM_API]);
  await expect(chip(page)).toContainText('12 triangles');
  const picker = page.getByLabel('Model', { exact: true });
  await picker.selectOption('gone');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  // The box is still on screen: its name and its numbers stay together.
  await expect(chip(page)).toContainText('Box');
  await expect(chip(page)).toContainText('12 triangles');
  // Try again is about the model that failed, not about the one on screen.
  await expect(picker).toHaveValue('gone');
  const retry = page.waitForRequest('**/e2e-fixtures/gone.glb');
  await alert.getByRole('button', { name: 'Try again' }).click();
  await retry;
  await expect(alert).toBeVisible();
  await picker.selectOption('box');
  await expect(alert).toHaveCount(0);
  await expect(chip(page)).toContainText('12 triangles');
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

for (const id of ['nope', 'constructor']) {
  test(`an unknown model id says so: ${id}`, async ({ page }) => {
    await openViewer(page, `model=${id}`);
    await expect(page.getByRole('status').filter({ hasText: 'No model called' })).toHaveText(
      `No model called “${id}”. Showing Damaged Helmet.`,
    );
    await expect(chip(page)).toContainText('Damaged Helmet');
  });
}

test('a sample opens although the backend never answers', async ({ page }) => {
  await page.route('http://localhost:8000/api/models', () => {}); // No answer, no error.
  // With a model in the address the page's own time limit never comes here, so waiting for the backend is no way out.
  await page.addInitScript(() => {
    if (location.search.includes('model=')) AbortSignal.timeout = () => new AbortController().signal;
  });
  await page.goto('/viewer?webgl&e2e&model=DamagedHelmet');
  await expect(chip(page)).toContainText('15,452 triangles', { timeout: 30_000 });
  // Without a model in the address the page gives the backend a few seconds, then shows a sample.
  await page.goto('/viewer?webgl&e2e');
  await expect(chip(page)).toContainText('15,452 triangles', { timeout: 30_000 });
});

test('without its lighting file the viewer still shows the model', async ({ page }) => {
  await page.route('**/hdr/*', (route) => route.fulfill({ status: 404 }));
  await openViewer(page);
  await expect(chip(page)).toContainText('15,452 triangles', { timeout: 30_000 });
  await expect(page.getByRole('status').filter({ hasText: 'studio_small_09_1k.hdr' })).toBeVisible();
});

test('a lighting file that never answers does not keep the model away', async ({ page }) => {
  await page.route('**/hdr/*', () => {}); // No answer, no error.
  await openViewer(page);
  await expect(chip(page)).toContainText('15,452 triangles', { timeout: 30_000 });
});

for (const way of ['picked', 'dropped']) {
  test(`a model ${way} while the light is still loading is the one that opens`, async ({ page }) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/hdr/*', async (route) => {
      await released;
      await route.continue();
    });
    await serveFixtures(page);
    await page.route('http://localhost:8000/api/models', (route) => route.fulfill({ json: [BOX_FROM_API] }));
    await page.goto('/viewer?webgl&e2e&model=DamagedHelmet');
    const picker = page.getByLabel('Model', { exact: true });
    await expect(picker.locator('option[value=box]')).toBeAttached();
    if (way === 'picked') await picker.selectOption('box');
    else await dropFile(page, 'mine.glb', boxGlb());
    await expect(chip(page)).toContainText('12 triangles');
    release();
    await page.waitForFunction(() => window.__viewer !== undefined); // The start has ended.
    await expect(chip(page)).toContainText(way === 'picked' ? 'Box' : 'mine.glb');
    await expect(chip(page)).toContainText('12 triangles');
    await expect(picker).toHaveValue(way === 'picked' ? 'box' : '');
  });
}

test('an upload without a file shows the error card', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, '', [BOX_FROM_API, { id: 'lost', title: 'Lost' }]);
  await expect(chip(page)).toContainText('12 triangles');
  await page.getByLabel('Model', { exact: true }).selectOption('lost');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test('the page says so when the browser cannot draw in 3D', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.route('http://localhost:8000/api/models', (route) => route.fulfill({ json: [] }));
  await page.goto('/viewer?webgl&e2e');
  await expect(page.getByRole('status').filter({ hasText: 'The 3D view could not start: this browser offers neither WebGPU nor WebGL 2' })).toBeVisible();
  // Nothing is loading any more, so nothing says it is.
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(chip(page)).toHaveText('No model');
  await page.getByLabel('Model', { exact: true }).selectOption('eagle'); // Nothing can open it.
  await expect(chip(page)).toHaveText('No model');
  // What needs no 3D still works.
  await tool(page, 'Panel').click();
  await expect(panel(page)).toBeHidden();
  await tool(page, 'Help').click();
  await expect(page.getByRole('dialog', { name: 'Viewer help' })).toBeVisible();
});

test('text can be dragged into a field, and a link dropped elsewhere does not leave the page', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  await clickPoint(page, FRONT);
  const taken = (place: Locator) => place.evaluate((element) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/uri-list', 'http://localhost/elsewhere');
    // dispatchEvent() is false when the page has cancelled the event.
    return ['dragover', 'drop'].map((type) => element.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true })));
  });
  expect(await taken(page.getByLabel('Title of pin 1'))).toEqual([true, true]);
  // The length field is still switched off, and the browser would open the link there too.
  for (const place of [page.getByLabel('Real length'), page.getByLabel('Exposure'), page.locator('.vp-stage canvas')]) {
    expect(await taken(place)).toEqual([false, false]);
  }
  await expect(page.getByText('Drop a .glb, .gltf or .ply file to open it')).toBeHidden();
});

test('the chip counts the points of a point cloud', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, '', [{ id: 'cloud', title: 'Cloud', modelUrl: '/e2e-fixtures/points.ply' }]);
  await expect(chip(page)).toContainText('1,000 points');
  await expect(chip(page)).not.toContainText('triangles');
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
  await dropFile(page, `${'long_name_'.repeat(20)}.jpeg`, Buffer.from('not a model'));
  await expect(page.getByText('long_name_long_name_')).toBeVisible();
  const { x, width } = (await page.getByRole('button', { name: 'Dismiss' }).boundingBox())!;
  expect(x + width).toBeLessThan(page.viewportSize()!.width);
});

test('an upload without a name does not take the page down', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, '', [{ ...BOX_FROM_API, title: null }]);
  await expect(chip(page)).toContainText('Untitled');
});

test('a file can be dropped on a greyed-out control', async ({ page }) => {
  await openViewer(page);
  await page.getByRole('tab', { name: 'Measure' }).click();
  const field = page.getByLabel('Real length');
  await expect(field).toBeDisabled();
  const { x, y } = centerOf((await field.boundingBox())!);
  // Firefox sends no drag events to a disabled control, so while a file is over the page none may be hit.
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([''], 'box.glb'));
    document.querySelector('.vp-stage')!.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => page.evaluate(([left, top]) => document.elementFromPoint(left, top)!.matches(':disabled'), [x, y])).toBe(false);
});

test('a compressed file is explained in plain words', async ({ page }) => {
  await openViewer(page);
  await dropFile(page, 'small.glb', dracoGlb());
  await expect(page.getByRole('alert')).toContainText(
    'This file is compressed. Save it without Draco, meshopt or KTX2 compression and try again.',
  );
});

test('a file opens by what is in it, not by its name', async ({ page }) => {
  await openViewer(page);
  // The pipeline writes a GLB under any name it is given.
  await dropFile(page, 'model.ply', boxGlb());
  await expect(chip(page)).toContainText('12 triangles');
  await dropFile(page, 'pyramid.glb', Buffer.from(pyramidPly()));
  await expect(chip(page)).toContainText('6 triangles');
});

test('a damaged file is explained in plain words', async ({ page }) => {
  await openViewer(page);
  const glb = boxGlb();
  for (const bytes of [Buffer.alloc(0), Buffer.from('hello world'), glb.subarray(0, 200), glb.subarray(0, glb.length - 100)]) {
    await dropFile(page, 'scan.glb', bytes);
    await expect(page.getByRole('alert')).toContainText('Failed to load model: the file is damaged, not complete, or not a 3D model');
    await page.getByRole('button', { name: 'Choose another model' }).click();
  }
});

test('when the graphics card is taken away, the page offers to reload', async ({ page }) => {
  await openViewer(page, 'webgl');
  await page.evaluate(() =>
    document.querySelector<HTMLCanvasElement>('.vp-stage canvas')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext(),
  );
  await expect(page.getByRole('alert')).toContainText('The 3D view has stopped');
  await page.getByRole('button', { name: 'Reload the page' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(chip(page)).toContainText('triangles', { timeout: 30_000 });
});

test('a click goes through the hint to the model behind it', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  const { x, y } = centerOf((await hint(page).boundingBox())!);
  expect(await page.evaluate(([left, top]) => document.elementFromPoint(left, top)!.tagName, [x, y])).toBe('CANVAS');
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

test('after a look into the list of models a letter is a shortcut, not another choice', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, 'model=gone', [BOX_FROM_API, GONE_FROM_API]);
  await page.getByRole('button', { name: 'Choose another model' }).click();
  const picker = page.getByLabel('Model', { exact: true });
  await expect(picker).toBeFocused();
  await picker.selectOption('box');
  await expect(chip(page)).toContainText('12 triangles');
  await page.keyboard.press('d'); // In the list this letter would open the Damaged Helmet.
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('v');
  await page.getByRole('tab', { name: 'Scene' }).click();
  await picker.click();
  await page.keyboard.press('Escape'); // Closed again without a choice.
  await page.keyboard.down('d');
  await page.keyboard.down('d'); // Held down, the key comes again and again.
  await page.keyboard.up('d');
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  await expect(picker).toHaveValue('box');
});

test('with the keyboard the list of models keeps the focus from choice to choice', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, 'model=box', [BOX_FROM_API, { ...BOX_FROM_API, id: 'second', title: 'Second box' }, { ...BOX_FROM_API, id: 'third', title: 'Third box' }]);
  await expect(chip(page)).toContainText('12 triangles');
  const picker = page.getByLabel('Model', { exact: true });
  await picker.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(picker).toHaveValue('third');
  await expect(picker).toBeFocused();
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

test('in a low window the help begins at its first line', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 641 });
  await openViewer(page);
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Viewer help' });
  await expect(help).toBeVisible();
  const [scrolled, more] = await help.evaluate((dialog) => [dialog.scrollTop, dialog.scrollHeight - dialog.clientHeight]);
  expect(more).toBeGreaterThan(0);
  expect(scrolled).toBe(0);
});

test('on a phone the model stands above the open sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBox(page);
  const { height } = await canvasBox(page);
  await tool(page, 'Panel').click();
  const sheet = (await page.getByRole('complementary', { name: 'Panel' }).boundingBox())!;
  await expect.poll(async () => (await toScreen(page, [0, 0, 0.125])).y).toBeLessThan(sheet.y); // Its lower edge.
  await tool(page, 'Panel').click();
  await expect.poll(async () => (await canvasBox(page)).height).toBe(height);
});

test('help opens, lists the keys and closes with Esc', async ({ page }) => {
  await openBox(page);
  const help = page.getByRole('dialog', { name: 'Viewer help' });
  await page.keyboard.press('d');
  await page.keyboard.press('?');
  await expect(help).toBeVisible();
  await expect(help.getByRole('heading', { name: 'Controls' })).toBeVisible();
  await expect(help.getByRole('row', { name: /Distance/ })).toContainText('D');
  await expect(help.getByRole('row', { name: /end the tour/ })).toContainText('Esc');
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

test('the name of a dock button lies over the panel and the messages', async ({ page }) => {
  await page.setViewportSize({ width: 683, height: 620 });
  await openBox(page);
  await tool(page, 'Panel').click();
  await expect(panel(page)).toBeVisible();
  await dropFile(page, 'notes.txt', Buffer.from('not a model'));
  await tool(page, 'Help').hover();
  // The name cannot be hit by the pointer, so its layer is compared instead.
  const layer = (selector: string) => page.locator(selector).evaluate((element) => Number(getComputedStyle(element).zIndex) || 0);
  expect(await layer('.vp-dock')).toBeGreaterThan(Math.max(await layer('.vp-panel'), await layer('.vp-notice')));
});

test('with forced colours the chosen tool and the open tab can be told apart', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openViewer(page);
  const outline = (element: Locator) => element.evaluate((node) => getComputedStyle(node).outlineStyle);
  expect(await outline(tool(page, 'Move'))).toBe('solid');
  expect(await outline(tool(page, 'Distance'))).toBe('none');
  expect(await outline(page.getByRole('tab', { name: 'Scene' }))).toBe('solid');
  expect(await outline(page.getByRole('tab', { name: 'Pins' }))).toBe('none');
});

test('with forced colours the first point of a measurement can be seen', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openBox(page);
  await tool(page, 'Distance').click();
  await clickPoint(page, FRONT);
  // It is only a ring, drawn as a shadow, and forced colours take the shadows of a page away.
  const dot = page.locator('.vw-dot.vw-pending:visible').first();
  expect(await dot.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
});

test('with the wider letters of Linux the model chip still ends above the hint', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openViewer(page, '', [{ ...BOX_FROM_API, title: 'A box with a name that is much too long for the chip in the corner' }]);
  await serveFixtures(page);
  await page.addStyleTag({ content: '.vp, .vp * { font-family: Verdana, sans-serif !important; }' });
  await loadFixture(page, 'box.glb');
  // The size and the count of a real scan are longer than those of the box.
  await page.evaluate(() => {
    document.querySelector('.vp-chip-count')!.textContent = '1,154,520 triangles';
    document.querySelector('.vp-chip-size')!.textContent = '1.89 m × 1.80 m × 1.90 m';
  });
  await tool(page, 'Height').click();
  const chipBox = (await chip(page).boundingBox())!;
  expect(chipBox.y + chipBox.height).toBeLessThanOrEqual((await hint(page).boundingBox())!.y);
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

for (const width of [360, 320]) {
  test(`the dock fits on a phone ${width} px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await openViewer(page);
    const dock = (await page.getByRole('toolbar', { name: 'Tools' }).boundingBox())!;
    expect(dock.x).toBeGreaterThanOrEqual(0);
    expect(dock.x + dock.width).toBeLessThanOrEqual(width);
    for (const button of await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.x + box.width).toBeLessThanOrEqual(dock.x + dock.width);
    }
  });
}

test('pulling the page down on a phone does not reload it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBox(page);
  // Only a phone has this gesture. A reload would lose the pins and measurements, which live in the page.
  const behaviour = await page.evaluate(() =>
    [document.documentElement, document.body].map((element) => getComputedStyle(element).overscrollBehaviorY),
  );
  expect(behaviour).toEqual(['none', 'none']);
});

for (const [width, height] of [[1101, 800], [768, 1024], [390, 844]]) {
  test(`no message is covered at ${width} px, with the panel open`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await serveFixtures(page, 1000);
    // A long title makes the chip as wide as it gets.
    const title = 'A box with a name that is much too long for the chip in the corner';
    await openViewer(page, '', [{ ...BOX_FROM_API, title }, GONE_FROM_API]);
    await expect(chip(page)).toContainText('12 triangles');
    if (await panel(page).isHidden()) await tool(page, 'Panel').click();
    await expect(panel(page)).toBeVisible();

    await tool(page, 'Height').click(); // The longest hint.
    await expect(hint(page)).toBeVisible();
    await expectUncovered(hint(page));
    await expectUncovered(chip(page));
    await tool(page, 'Move').click();

    await page.getByRole('tab', { name: 'Scene' }).click();
    const picker = page.getByLabel('Model', { exact: true });
    await picker.selectOption('gone');
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expectUncovered(alert);
    await alert.getByRole('button', { name: 'Choose another model' }).click();
    await expectUncovered(picker);
    await picker.selectOption('box');
    await expect(page.getByRole('progressbar')).toBeVisible();
    await expectUncovered(page.getByRole('progressbar'));
    await expect(page.getByRole('progressbar')).toHaveCount(0);

    await dropFile(page, 'notes.txt', Buffer.from('not a model'));
    await expectUncovered(page.locator('.vp-notice'));
  });
}
