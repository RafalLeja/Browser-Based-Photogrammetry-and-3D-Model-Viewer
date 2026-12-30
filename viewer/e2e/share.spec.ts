// The link to a view: the model, the camera and the Scene tab travel in the address. The box fixture
// is 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { boxGlb } from './fixtures.ts';
import {
  camera, canvasBox, centerOf, drag, dropFile, expectUncovered, inside, meanColor, openViewer, patchAt, serveFixtures,
  setValue, settle, toScreen,
} from './helpers.ts';

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const API = [
  { id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' },
  { id: 'half', title: 'Half a cylinder', modelUrl: '/e2e-fixtures/half-cylinder.glb' },
  { id: 'gone', title: 'Gone', modelUrl: '/e2e-fixtures/gone.glb' },
];

const chip = (page: Page) => page.getByTestId('model-chip');
const picker = (page: Page) => page.getByLabel('Model', { exact: true });
const copyButton = (page: Page) => page.getByRole('button', { name: 'Copy link to this view' });
const corners = (page: Page) => Promise.all(CORNERS.map((corner) => toScreen(page, corner)));
const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Keeps copied text in the page, so the tests leave this computer's own clipboard alone. */
async function recordClipboard(page: Page) {
  await page.addInitScript(() => {
    const clipboard = { writeText: async (text: string) => void ((window as unknown as { copied: string }).copied = text) };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard });
  });
}

async function openShared(page: Page, query = 'model=box') {
  await serveFixtures(page);
  await openViewer(page, query, API);
  await expect(chip(page)).toContainText('triangles');
  await settle(page);
}

/** Copies the link and returns its query, without the question mark. */
async function copyLink(page: Page): Promise<string> {
  await copyButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible();
  const link = new URL(await page.evaluate(() => (window as unknown as { copied: string }).copied));
  expect(link.origin + link.pathname).toBe(new URL(page.url()).origin + '/viewer');
  return link.search.slice(1);
}

async function expectDefaultView(page: Page) {
  const before = await camera(page);
  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  expect(apart(await camera(page), before)).toBeLessThan(1e-3);
}

test('the link opens the same model in the same view, light and cut', async ({ page, context }) => {
  await recordClipboard(page);
  await openShared(page);
  await drag(page, centerOf(await canvasBox(page)), 170, 50);
  await settle(page);
  await page.getByLabel('Environment', { exact: true }).selectOption('Outdoor');
  await page.getByLabel('Tone mapping').selectOption('agx');
  await setValue(page.getByLabel('Environment strength'), '0.4');
  await setValue(page.getByLabel('Exposure'), '1.6');
  await setValue(page.getByLabel('Key light strength'), '3');
  await setValue(page.getByLabel('Key light colour'), '#ff4020');
  await setValue(page.getByLabel('Ground shadow'), '0.9');
  // The front shows the light, and its left end shows the cut.
  const front = await patchAt(page, [0, 0.25, 0.125]);
  const end = await patchAt(page, [-0.42, 0.25, 0.125]);
  const uncut = await meanColor(page, end);
  await page.getByLabel('Cross-section').selectOption({ label: 'Left to right' });
  await setValue(page.getByLabel('Cut position'), '0.3');
  await page.getByLabel('Keep the other side').check();
  await page.waitForTimeout(300); // The outdoor light is drawn once the renderer has baked it.
  const query = await copyLink(page);
  const [shown, view] = [await corners(page), await camera(page)];
  const colors = [...(await meanColor(page, front)), ...(await meanColor(page, end))];
  expect(Math.max(...uncut.map((value, i) => Math.abs(value - colors[3 + i]))), 'the end is cut away').toBeGreaterThan(5);

  const other = await context.newPage();
  await openShared(other, query);
  await expect(chip(other)).toContainText('Box');
  expect(apart(await camera(other), view)).toBeLessThan(1e-4);
  (await corners(other)).forEach((corner, i) => {
    expect(Math.hypot(corner.x - shown[i].x, corner.y - shown[i].y), `corner ${CORNERS[i]}`).toBeLessThan(0.5);
  });
  // The controls show the light from the link, and the picture has it too.
  await expect(other.getByLabel('Environment', { exact: true })).toHaveValue('Outdoor');
  await expect(other.getByLabel('Tone mapping')).toHaveValue('agx');
  await expect(other.getByLabel('Environment strength')).toHaveValue('0.4');
  await expect(other.getByLabel('Exposure')).toHaveValue('1.6');
  await expect(other.getByLabel('Key light strength')).toHaveValue('3');
  await expect(other.getByLabel('Key light colour')).toHaveValue('#ff4020');
  await expect(other.getByLabel('Ground shadow')).toHaveValue('0.9');
  await expect(other.getByLabel('Cross-section')).toHaveValue('x');
  await expect(other.getByLabel('Cut position')).toHaveValue('0.3');
  await expect(other.getByLabel('Keep the other side')).toBeChecked();
  const copies = [...(await meanColor(other, front)), ...(await meanColor(other, end))];
  copies.forEach((value, i) => expect(Math.abs(value - colors[i]), `colours ${copies} against ${colors}`).toBeLessThan(2));
  // Copied again, untouched, it is the same link.
  await recordClipboard(other);
  await other.reload();
  await expect(chip(other)).toContainText('triangles');
  expect(await copyLink(other)).toBe(query);
});

test('the link shows the background picture too', async ({ page }) => {
  await openShared(page, 'model=box&showBackground=true');
  await expect(page.getByLabel('Show background')).toBeChecked();
  const canvas = await canvasBox(page);
  const corner = { x: canvas.x + 10, y: canvas.y + canvas.height - 50, width: 40, height: 40 };
  const picture = await meanColor(page, corner);
  await page.getByLabel('Show background').uncheck();
  await expect.poll(async () => {
    const plain = await meanColor(page, corner);
    return Math.max(...plain.map((value, i) => Math.abs(value - picture[i])));
  }).toBeGreaterThan(10);
});

test('a link made on a wide screen fits a phone', async ({ page, browser }) => {
  await recordClipboard(page);
  await openShared(page);
  await drag(page, centerOf(await canvasBox(page)), 120, 30);
  await settle(page);
  const query = await copyLink(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await openShared(phone, query);
  const canvas = await canvasBox(phone);
  for (const [i, corner] of (await corners(phone)).entries()) {
    expect(inside(corner, canvas), `corner ${CORNERS[i]}`).toBe(true);
  }
  await phone.close();
});

test('copying a second link says so again', async ({ page }) => {
  await recordClipboard(page);
  await openShared(page);
  await copyLink(page);
  const said = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const status = document.querySelector('[role=status]')!;
        // The same words twice change nothing on the page, so nobody would see or hear them.
        new MutationObserver(() => status.textContent && resolve(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
        setTimeout(() => resolve('nothing'), 2000);
      }),
  );
  await copyButton(page).click();
  expect(await said).toBe('Link copied.');
});

test('on a phone the message about the link lies over the open sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await recordClipboard(page);
  await openShared(page);
  await page.getByRole('button', { name: 'Panel', exact: true }).click();
  await copyLink(page);
  await expectUncovered(page.locator('.vp-notice'));
});

test('a broken link opens the model in its default view and light', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openShared(page, 'model=box&camera=1_2_oops&environment=Mars&exposure=99&keyLightColor=red&toneMapping=constructor');
  await expectDefaultView(page);
  await expect(page.getByLabel('Environment', { exact: true })).toHaveValue('Studio HDR');
  await expect(page.getByLabel('Exposure')).toHaveValue('1');
  await expect(page.getByLabel('Key light colour')).toHaveValue('#ffffff');
  await expect(page.getByLabel('Tone mapping')).toHaveValue('neutral');
  expect(errors).toEqual([]);
});

for (const cameraText of ['1e300_0_0_0_0_0_1', '0_0_0_0_0_0_1', '0_0.25_0_0_0.25_0.01_1e-9', '1e-320_5_1_9e99_9e99_9e99_1e300']) {
  test(`a link with senseless numbers does not break the viewer: ${cameraText}`, async ({ page }) => {
    await openShared(page, `model=box&camera=${cameraText}`);
    expect((await camera(page)).every(Number.isFinite), 'the camera has a position').toBe(true);
    await page.getByRole('button', { name: 'Reset view' }).click();
    await settle(page);
    const canvas = await canvasBox(page);
    for (const corner of await corners(page)) expect(inside(corner, canvas)).toBe(true);
  });
}

test('the view belongs to its model: another one opens in its own default view', async ({ page }) => {
  await openShared(page, 'model=box&camera=0_0.25_1_0_0.25_0_1.78&exposure=2');
  await picker(page).selectOption('half');
  await expect(chip(page)).toContainText('Half a cylinder');
  await settle(page);
  await expectDefaultView(page);
  // The address follows, and keeps the light, which is still on screen.
  const params = new URL(page.url()).searchParams;
  expect(params.get('model')).toBe('half');
  expect(params.has('camera')).toBe(false);
  expect(params.get('exposure')).toBe('2');
  await page.reload();
  await expect(chip(page)).toContainText('Half a cylinder');
  await settle(page);
  await expectDefaultView(page);
});

test('settings of the link that were undone do not come back with a reload', async ({ page }) => {
  await openShared(page, 'model=box&environment=Outdoor&section=x&exposure=2');
  await page.getByLabel('Environment', { exact: true }).selectOption('Studio HDR');
  await page.getByLabel('Cross-section').selectOption('none');
  await setValue(page.getByLabel('Exposure'), '1.5');
  await picker(page).selectOption('half');
  await expect(chip(page)).toContainText('Half a cylinder');
  // The address says what is on screen, and starting values stay out of it.
  const params = new URL(page.url()).searchParams;
  expect([params.get('exposure'), params.has('environment'), params.has('section')]).toEqual(['1.5', false, false]);
});

for (const path of ['/viewer/', '/Viewer']) {
  test(`the viewer fills the page at ${path} too`, async ({ page }) => {
    await page.route('http://localhost:8000/api/models', (route) => route.fulfill({ json: [] }));
    await page.goto(`${path}?webgl&e2e`);
    await expect(page.locator('canvas')).toBeVisible();
    expect((await canvasBox(page)).height).toBeGreaterThan(400);
  });
}

test('a link to an upload says when the server is the problem', async ({ page }) => {
  await page.route('http://localhost:8000/api/models', (route) => route.abort());
  await page.goto('/viewer?webgl&e2e&model=7');
  await expect(page.getByRole('status').filter({ hasText: 'The server with the uploads does not answer' })).toHaveText(
    'The server with the uploads does not answer, so this model cannot be opened. Showing Damaged Helmet.',
    { timeout: 15_000 },
  );
});

test('a link to an upload opens although the server is slow', async ({ page }) => {
  await serveFixtures(page);
  await page.route('http://localhost:8000/api/models', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 6000));
    await route.fulfill({ json: [{ id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' }] });
  });
  await page.goto('/viewer?webgl&e2e&model=box');
  await expect(chip(page)).toContainText('12 triangles', { timeout: 15_000 });
});

test('an unknown model does not get the view of the link', async ({ page }) => {
  await openShared(page, 'model=nope&camera=0_0.25_1_0_0.25_0_1.78');
  await expect(page.getByRole('status').filter({ hasText: 'No model called “nope”' })).toBeVisible();
  await expectDefaultView(page);
});

test('Try again keeps the view of the link', async ({ page }) => {
  await serveFixtures(page);
  let failures = 1;
  await page.route('**/e2e-fixtures/box.glb', (route) => (failures-- > 0 ? route.fulfill({ status: 503 }) : route.fallback()));
  await openViewer(page, 'model=box&camera=0.3_0.4_1.1_0_0.25_0_1', API);
  await expect(page.getByRole('alert')).toContainText('HTTP 503');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(chip(page)).toContainText('12 triangles');
  await settle(page);
  expect(apart(await camera(page), [0.3, 0.4, 1.1])).toBeLessThan(1e-3);
});

test('after a failed load the link is still about the model on screen', async ({ page }) => {
  await recordClipboard(page);
  await openShared(page);
  await picker(page).selectOption('gone');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(new URLSearchParams(await copyLink(page)).get('model')).toBe('box');
});

test('a dropped file has no link', async ({ page }) => {
  await openShared(page);
  await expect(copyButton(page)).toBeEnabled();
  await dropFile(page, 'mine.glb', boxGlb());
  await expect(chip(page)).toContainText('mine.glb');
  await expect(copyButton(page)).toBeDisabled();
  await expect(page.getByText('A dropped file is only on this computer, so it has no link.')).toBeVisible();
  await picker(page).selectOption('box');
  await expect(copyButton(page)).toBeEnabled();
});

test('where the page may not copy, the link is in the address bar', async ({ page }) => {
  // A browser offers no clipboard on plain http, for example on a phone in the same network.
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await openShared(page);
  await drag(page, centerOf(await canvasBox(page)), 150, 0);
  await settle(page);
  const view = await camera(page);
  await copyButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'The link is in the address bar' })).toBeVisible();
  await openShared(page, new URL(page.url()).search.slice(1));
  expect(apart(await camera(page), view)).toBeLessThan(1e-4);
});
