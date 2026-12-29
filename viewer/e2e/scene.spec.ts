// The Scene tab: every control changes the picture the way its name says. Colours are mean RGB
// from real screenshots, over the box's rectangle on screen unless a test says otherwise.
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { boxGlb } from './fixtures.ts';
import { canvasBox, dropFile, loadFixture, meanColor, openViewer, patchAt, serveFixtures, setValue, toScreen, type Box } from './helpers.ts';

type Color = [number, number, number];

const CORNERS: Vec3[] = [-0.5, 0.5].flatMap((x) => [0, 0.5].flatMap((y) => [-0.125, 0.125].map((z): Vec3 => [x, y, z])));
const luminance = ([r, g, b]: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const difference = (a: Color, b: Color) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

async function openBox(page: Page) {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'box.glb');
}

/** The rectangle around the box's corners on screen. */
async function boxRect(page: Page): Promise<Box> {
  const points = await Promise.all(CORNERS.map((corner) => toScreen(page, corner)));
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** Waits until at least one frame has been drawn since now. */
async function nextFrame(page: Page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** The colour once the picture has stopped changing. */
async function stableColor(page: Page, clip: Box): Promise<Color> {
  await nextFrame(page);
  let last = await meanColor(page, clip);
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100);
    const now = await meanColor(page, clip);
    if (difference(now, last) < 0.2) return now;
    last = now;
  }
  return last;
}

test('more exposure gives a brighter model', async ({ page }) => {
  await openBox(page);
  const clip = await boxRect(page);
  const levels: number[] = [];
  for (const value of ['0.5', '1', '2']) {
    await setValue(page.getByLabel('Exposure'), value);
    await expect(page.locator('#vp-exposure-value')).toHaveText(Number(value).toFixed(2));
    levels.push(luminance(await stableColor(page, clip)));
  }
  expect(levels[0]).toBeLessThan(levels[1]);
  expect(levels[1]).toBeLessThan(levels[2]);
});

test('stronger environment and key light give a brighter model', async ({ page }) => {
  await openBox(page);
  const clip = await boxRect(page);
  for (const [label, low, high] of [['Environment strength', '0', '3'], ['Key light strength', '0', '5']]) {
    await setValue(page.getByLabel(label), low);
    const dim = luminance(await stableColor(page, clip));
    await setValue(page.getByLabel(label), high);
    const bright = luminance(await stableColor(page, clip));
    expect(bright, label).toBeGreaterThan(dim + 1);
    await setValue(page.getByLabel(label), '1');
  }
});

test('each environment looks different and None is darkest', async ({ page }) => {
  await openBox(page);
  const patch = await patchAt(page, [0, 0.25, 0.125]);
  const environment = page.getByLabel('Environment', { exact: true });
  await expect(environment).toHaveValue('Studio HDR');
  const colors: Record<string, Color> = { 'Studio HDR': await stableColor(page, patch) };
  let previous = colors['Studio HDR'];
  for (const name of ['Studio', 'Outdoor', 'Room', 'None']) {
    await environment.selectOption(name);
    // A new environment can take a moment: wait for the picture to change, then to settle.
    await expect.poll(async () => difference(await meanColor(page, patch), previous), { timeout: 10_000 }).toBeGreaterThan(1);
    previous = colors[name] = await stableColor(page, patch);
  }
  const names = Object.keys(colors);
  for (const a of names) {
    for (const b of names) if (a < b) expect(difference(colors[a], colors[b]), `${a} against ${b}`).toBeGreaterThan(2);
  }
  for (const name of names.filter((other) => other !== 'None')) {
    expect(luminance(colors.None), `None against ${name}`).toBeLessThan(luminance(colors[name]));
  }
});

test('show background changes the backdrop', async ({ page }) => {
  await openBox(page);
  const canvas = await canvasBox(page);
  const corner = { x: canvas.x + 10, y: canvas.y + canvas.height - 50, width: 40, height: 40 };
  const before = await stableColor(page, corner);
  await page.getByLabel('Show background').check();
  await expect.poll(async () => difference(await meanColor(page, corner), before), { timeout: 5000 }).toBeGreaterThan(10);
  // Only the HDR environment is a picture that can stand behind the model.
  await page.getByLabel('Environment', { exact: true }).selectOption('Room');
  await expect(page.getByLabel('Show background')).toBeDisabled();
});

test('a darker ground shadow darkens the floor', async ({ page }) => {
  await openBox(page);
  // The contact shadow fades out within about 5 cm of the box, so the patch sits on the floor
  // 1.5 cm in front of the front face, small enough to leave the face itself out.
  const floor = await patchAt(page, [0, 0, 0.14], 6);
  await setValue(page.getByLabel('Ground shadow'), '0');
  const bare = luminance(await stableColor(page, floor));
  await setValue(page.getByLabel('Ground shadow'), '1');
  const shaded = luminance(await stableColor(page, floor));
  expect(shaded).toBeLessThan(bare - 1);
});

test('a red key light makes the model redder', async ({ page }) => {
  await openBox(page);
  const clip = await boxRect(page);
  const redness = ([r, g]: Color) => r - g;
  const white = redness(await stableColor(page, clip));
  await setValue(page.getByLabel('Key light colour'), '#ff0000');
  const red = redness(await stableColor(page, clip));
  expect(red - white).toBeGreaterThan(5);
});

test('the colour popup has room to open', async ({ page }) => {
  await openViewer(page);
  const left = await page.getByLabel('Key light colour').evaluate((field) => field.getBoundingClientRect().left);
  // The browser hangs the popup on the field's left edge, and not every desktop moves it back onto
  // the screen. Chrome's popup is 232 px wide.
  expect(await page.evaluate(() => innerWidth) - left).toBeGreaterThan(240);
});

test('tone mapping changes the image', async ({ page }) => {
  await openBox(page);
  const clip = await boxRect(page);
  const tone = page.getByLabel('Tone mapping');
  await expect(tone).toHaveValue('neutral');
  const neutral = await stableColor(page, clip);
  await tone.selectOption('none');
  const none = await stableColor(page, clip);
  expect(difference(none, neutral)).toBeGreaterThan(2);
});

test('the model picker never merges two models with the same title', async ({ page }) => {
  await serveFixtures(page);
  await openViewer(page, '', [
    { id: 1, title: 'Mug', modelUrl: '/e2e-fixtures/box.glb' },
    { id: 2, title: 'Mug', modelUrl: '/e2e-fixtures/box.glb' },
  ]);
  const picker = page.getByLabel('Model', { exact: true });
  await expect(picker.locator('optgroup[label="Your uploads"] option')).toHaveText(['Mug', 'Mug']);
  await expect(picker.locator('optgroup[label="Samples"] option')).toContainText(['Damaged Helmet']);
  await picker.selectOption('2');
  await expect(picker).toHaveValue('2');
  // A dropped file is in neither list: the picker says so instead of naming another model.
  await dropFile(page, 'box.glb', boxGlb());
  await expect(picker.locator('option:checked')).toHaveText('Other file');
  await expect(picker.locator('option:checked')).toBeDisabled();
});
