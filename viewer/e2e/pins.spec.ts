// Pins through the page: placed with the Pin tool, named and removed in the Pins tab, on a box
// 1 m wide (x), 0.5 m high (y, standing on y = 0) and 0.25 m deep (z).
import { expect, test, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { canvasBox, centerOf, clickPoint, drag, loadFixture, openViewer, serveFixtures, settle, toScreen, type WithCamera } from './helpers.ts';

const FRONT: Vec3 = [0, 0.25, 0.125];
const EMPTY = 'No pins yet. Choose Pin in the toolbar and click the model.';

const insideBox = ([x, y, z]: Vec3) => Math.abs(x) < 0.5 && y > 0 && y < 0.5 && Math.abs(z) < 0.125;
const tool = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const pins = (page: Page) => page.locator('.vw-pin');
const items = (page: Page) => page.getByRole('list', { name: 'Pins' }).getByRole('listitem');

async function openBox(page: Page) {
  await serveFixtures(page);
  await openViewer(page);
  await loadFixture(page, 'box.glb');
}

async function placePin(page: Page, point: Vec3) {
  const count = await pins(page).count();
  await clickPoint(page, point);
  await expect(pins(page)).toHaveCount(count + 1);
}

/** Half the canvas height sideways turns the camera half way round: from the front to the back. */
async function turnAround(page: Page, direction = 1) {
  const box = await canvasBox(page);
  await drag(page, centerOf(box), (direction * box.height) / 2, 0);
  await settle(page);
}

test('a pin lands where you click', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  // Choosing Pin shows the Pins tab, where the new pin gets its title.
  await expect(page.getByRole('tab', { name: 'Pins' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(EMPTY)).toBeVisible();
  await placePin(page, FRONT);
  const pin = (await pins(page).boundingBox())!;
  const target = await toScreen(page, FRONT);
  expect(Math.abs(pin.x + pin.width / 2 - target.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(pin.y + pin.height / 2 - target.y)).toBeLessThanOrEqual(2);
  await expect(page.getByLabel('Title of pin 1')).toBeFocused();
});

test('typing a pin title does not switch tools', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  await placePin(page, FRONT);
  // "Door handle" holds d, h and a: the keys for Distance, Height and Angle.
  await page.keyboard.type('Door handle');
  await expect(tool(page, 'Pin')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Go to pin 1: Door handle' })).toBeVisible();
  await expect(pins(page)).toHaveAttribute('aria-label', 'Pin 1: Door handle');
  await page.getByLabel('Note of pin 1').fill('Brass, worn on the left');
  await expect(page.getByLabel('Note of pin 1')).toHaveValue('Brass, worn on the left');
  await expect(tool(page, 'Pin')).toHaveAttribute('aria-pressed', 'true');
});

test('a pin dims behind the model and clears', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  await placePin(page, FRONT);
  await tool(page, 'Move').click();
  await turnAround(page);
  await expect(pins(page)).toHaveAttribute('data-occluded', { timeout: 500 });
  await turnAround(page, -1);
  await expect(pins(page)).not.toHaveAttribute('data-occluded', { timeout: 500 });
});

test('going to a pin flies around to face it', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  await placePin(page, FRONT);
  await tool(page, 'Move').click();
  await turnAround(page);
  await expect(pins(page)).toHaveAttribute('data-occluded', { timeout: 500 });
  // Records the camera every frame while it flies.
  await page.evaluate(() => {
    const samples: number[][] = [];
    (window as unknown as { samples: number[][] }).samples = samples;
    const position = (window.__viewer as unknown as WithCamera).camera.position;
    const step = () => {
      samples.push([position.x, position.y, position.z]);
      if (samples.length < 300) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await page.getByRole('button', { name: /^Go to pin 1: / }).click();
  await settle(page);
  const samples = await page.evaluate(() => (window as unknown as { samples: Vec3[] }).samples);
  expect(samples.length).toBeGreaterThan(10);
  for (const sample of samples) expect(insideBox(sample), `camera at ${sample}`).toBe(false);
  const box = await canvasBox(page);
  const pin = await toScreen(page, FRONT);
  expect(Math.abs(pin.x - (box.x + box.width / 2))).toBeLessThanOrEqual(box.width * 0.15);
  expect(Math.abs(pin.y - (box.y + box.height / 2))).toBeLessThanOrEqual(box.height * 0.15);
  await expect(pins(page)).not.toHaveAttribute('data-occluded', { timeout: 500 });
});

test('clicking a pin on the model selects it in the list', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  await placePin(page, FRONT);
  await placePin(page, [0.3, 0.25, 0.125]);
  await expect(items(page).nth(1)).toHaveAttribute('aria-current', 'true');
  await tool(page, 'Move').click();
  await pins(page).first().click();
  await expect(items(page).first()).toHaveAttribute('aria-current', 'true');
  await expect(items(page).nth(1)).not.toHaveAttribute('aria-current', 'true');
  await expect(pins(page).first()).toHaveAttribute('data-active');
});

test('the list shows the entry of the pin that was clicked', async ({ page }) => {
  await openBox(page);
  await tool(page, 'Pin').click();
  for (let i = 0; i < 6; i++) await placePin(page, [-0.4 + i * 0.16, 0.25, 0.125]);
  await tool(page, 'Move').click();
  await expect(items(page).last()).toBeInViewport();
  await expect(items(page).first()).not.toBeInViewport();
  await pins(page).first().click();
  await expect(items(page).first()).toBeInViewport({ ratio: 0.9 });
});

test('pins are deleted, cleared, and reset by a new model', async ({ page }) => {
  await serveFixtures(page);
  // Served as an upload, so the page itself opened the box and the picker can leave it.
  await openViewer(page, '', [{ id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' }]);
  await expect(page.getByTestId('model-chip')).toContainText('12 triangles');
  await settle(page);
  await tool(page, 'Pin').click();
  await placePin(page, FRONT);
  await page.getByRole('button', { name: 'Delete pin 1' }).click();
  await expect(pins(page)).toHaveCount(0);
  await expect(page.getByText(EMPTY)).toBeVisible();

  await placePin(page, FRONT);
  await placePin(page, [0.3, 0.25, 0.125]);
  await expect(items(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove all pins' }).click();
  await expect(pins(page)).toHaveCount(0);

  await placePin(page, FRONT);
  await page.getByRole('tab', { name: 'Scene' }).click();
  await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Damaged Helmet' });
  await expect(page.getByTestId('model-chip')).toContainText('15,452 triangles', { timeout: 30_000 });
  await expect(pins(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Pins' }).click();
  await expect(page.getByText(EMPTY)).toBeVisible();
});
