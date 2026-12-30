// The guided tour: step through the pins, with the camera flying to each. The box is 1 m wide (x),
// 0.5 m high (y, standing on y = 0) and 0.25 m deep (z); all three pins can be placed from the first view.
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Vec3 } from '../src/types.ts';
import { camera, canvasBox, centerOf, clickPoint, drag, expectUncovered, openViewer, serveFixtures, settle, toScreen } from './helpers.ts';

const STOPS: { title: string; note: string; point: Vec3 }[] = [
  { title: 'Front', note: 'Scratched at the lower edge.', point: [0, 0.25, 0.125] },
  { title: 'Side', note: '', point: [0.5, 0.25, 0] },
  { title: 'Top', note: 'Added later.', point: [0.2, 0.5, 0] },
];

const API = [
  { id: 'box', title: 'Box', modelUrl: '/e2e-fixtures/box.glb' },
  { id: 'half', title: 'Half a cylinder', modelUrl: '/e2e-fixtures/half-cylinder.glb' },
];

const tool = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name, exact: true });
const pins = (page: Page) => page.locator('.vw-pin');
const items = (page: Page) => page.getByRole('list', { name: 'Pins' }).getByRole('listitem');
const card = (page: Page) => page.getByRole('region', { name: 'Guided tour' });
const inCard = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true });
const startButton = (page: Page) => page.getByRole('button', { name: 'Start tour' });

async function openBox(page: Page) {
  await serveFixtures(page);
  await openViewer(page, '', API);
  await expect(page.getByTestId('model-chip')).toContainText('12 triangles');
  await settle(page);
}

/** Places the pins with the Pin tool and writes their titles and notes. */
async function placePins(page: Page, stops = STOPS) {
  await tool(page, 'Pin').click();
  for (const [i, { title, note, point }] of stops.entries()) {
    await clickPoint(page, point);
    await expect(pins(page)).toHaveCount(i + 1);
    await page.getByLabel(`Title of pin ${i + 1}`).fill(title);
    await page.getByLabel(`Note of pin ${i + 1}`).fill(note);
  }
}

/** The tour stands at this pin: named on the card, marked in the list and on the model, in the middle of the view. */
async function expectStop(page: Page, index: number, count = STOPS.length) {
  await expect(card(page)).toContainText(`Pin ${index + 1} of ${count}`);
  await expect(card(page).getByRole('heading')).toHaveText(STOPS[index].title);
  await expect(items(page).nth(index)).toHaveAttribute('aria-current', 'true');
  await expect(pins(page).nth(index)).toHaveAttribute('data-active');
  await settle(page);
  const c = centerOf(await canvasBox(page));
  const pin = await toScreen(page, STOPS[index].point);
  // Firefox and Safari report a click in whole pixels, and the camera then comes about five times closer.
  expect(Math.hypot(pin.x - c.x, pin.y - c.y), 'distance of the pin from the middle of the view').toBeLessThan(10);
  await expect(pins(page).nth(index)).not.toHaveAttribute('data-occluded');
}

test('the tour goes through the pins in order, forth and back', async ({ page }) => {
  await openBox(page);
  await expect(startButton(page)).toHaveCount(0); // Nothing to show yet.
  await placePins(page);
  await expect(card(page)).toHaveCount(0);

  await startButton(page).click();
  await expect(tool(page, 'Move')).toHaveAttribute('aria-pressed', 'true'); // A click on the model places no pin now.
  await expectStop(page, 0);
  await expect(card(page)).toContainText('Scratched at the lower edge.');
  await expect(inCard(page, 'Previous')).toBeDisabled();

  await inCard(page, 'Next').click();
  await expectStop(page, 1);
  await expect(card(page)).not.toContainText('Scratched');
  await inCard(page, 'Next').click();
  await expectStop(page, 2);
  await expect(card(page)).toContainText('Added later.');
  await expect(inCard(page, 'Next')).toHaveCount(0);

  await inCard(page, 'Previous').click();
  await expectStop(page, 1);
  await inCard(page, 'Next').click();
  await inCard(page, 'Finish').click();
  await expect(card(page)).toHaveCount(0);
  // The pins and the view stay as the tour left them.
  await expect(pins(page)).toHaveCount(3);
  await expect(pins(page).nth(2)).toHaveAttribute('data-active');
});

test('the note keeps its line breaks on the card', async ({ page }) => {
  await openBox(page);
  await placePins(page, [{ title: 'Front', note: 'First line.\nSecond line.\n\nNew paragraph.', point: [0, 0.25, 0.125] }]);
  await startButton(page).click();
  expect(await card(page).innerText()).toContain('First line.\nSecond line.\n\nNew paragraph.');
});

test('a long title does not push the fields out of the panel', async ({ page }) => {
  await openBox(page);
  await placePins(page, [{ title: 'A title that is far too long for one line of the list in the panel '.repeat(3), note: '', point: [0, 0.25, 0.125] }]);
  const panel = (await page.getByRole('complementary', { name: 'Panel' }).boundingBox())!;
  for (const field of [startButton(page), page.getByLabel('Title of pin 1'), page.getByRole('button', { name: 'Delete pin 1' })]) {
    const box = (await field.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
  }
});

test('the camera flies between the pins instead of jumping', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await expectStop(page, 0);
  const start = await camera(page);
  await inCard(page, 'Next').click();
  await page.waitForTimeout(450);
  const way = await camera(page);
  await expectStop(page, 1);
  const end = await camera(page);
  const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  expect(apart(way, start), 'has left the first pin').toBeGreaterThan(0.02);
  expect(apart(way, end), 'is not at the second yet').toBeGreaterThan(0.02);
});

test('the tour works with the keyboard alone', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(inCard(page, 'Next')).toBeFocused();
  // The button carries the text of the stop, so a screen reader starts with it.
  await expect(inCard(page, 'Next')).toHaveAccessibleDescription(/Pin 1 of 3.*Front.*Scratched at the lower edge\./);
  await page.keyboard.press('Enter');
  await expectStop(page, 1);
  await page.keyboard.press('Enter');
  await expectStop(page, 2);
  await expect(inCard(page, 'Finish')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(page)).toHaveCount(0);
  await expect(startButton(page)).toBeFocused();
});

test('the focus is not lost when the panel closes with it, or when the tour ends with the panel closed', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  const panelButton = page.getByRole('button', { name: 'Panel', exact: true });
  await startButton(page).focus();
  await page.keyboard.press('i');
  await expect(panelButton).toBeFocused();
  await page.keyboard.press('i');
  await startButton(page).press('Enter');
  await expect(inCard(page, 'Next')).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.press('Escape');
  await expect(panelButton).toBeFocused();
});

test('going back to the first pin with the keyboard keeps the focus in the card', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await page.keyboard.press('Enter');
  await expectStop(page, 1);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expectStop(page, 0);
  await expect(inCard(page, 'Previous')).toBeFocused();
  await page.keyboard.press('Enter'); // There is no pin before the first one.
  await expect(card(page)).toContainText('Pin 1 of 3');
  await page.keyboard.press('Tab');
  await expect(inCard(page, 'Next')).toBeFocused();
});

test('Next during a flight goes on to the pin after it', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await inCard(page, 'Next').click();
  await inCard(page, 'Next').click();
  await expectStop(page, 2);
});

test('a pin chosen by hand during the tour becomes the current stop', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await expectStop(page, 0);
  await page.getByRole('button', { name: 'Go to pin 2: Side' }).click();
  await expectStop(page, 1);
  await inCard(page, 'Next').click();
  await expectStop(page, 2);
  await page.evaluate(() => window.__viewer.resetView());
  await settle(page);
  await pins(page).first().click();
  await expectStop(page, 0);
});

test('the user may look around during the tour and then go on', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await expectStop(page, 0);
  await drag(page, centerOf(await canvasBox(page)), 0, 120);
  await tool(page, 'Reset view').click();
  await expect(card(page)).toContainText('Pin 1 of 3');
  await inCard(page, 'Next').click();
  await expectStop(page, 1);
});

test('the card shows what is typed, and the stand-in for a pin without a name', async ({ page }) => {
  await openBox(page);
  await placePins(page, [STOPS[0], { ...STOPS[1], title: '' }]);
  await startButton(page).click();
  await page.getByLabel('Title of pin 1').fill('Front, renamed');
  await expect(card(page).getByRole('heading')).toHaveText('Front, renamed');
  await inCard(page, 'Next').click();
  await expect(card(page).getByRole('heading')).toHaveText('Untitled pin');
  await expect(card(page).getByRole('paragraph')).toHaveCount(1); // Only "Pin 2 of 2": no empty note.
});

test('Esc, the close button, a tool, a deleted pin and a new model end the tour', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  const start = async () => {
    await page.getByRole('tab', { name: 'Pins' }).click();
    await startButton(page).click();
    await expect(card(page)).toBeVisible();
  };
  await start();
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await expect(startButton(page)).toBeFocused();

  await start();
  await inCard(page, 'End tour').click();
  await expect(card(page)).toHaveCount(0);

  await start();
  await page.keyboard.press('d');
  await expect(tool(page, 'Distance')).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page)).toHaveCount(0);

  await start();
  await page.getByRole('button', { name: 'Delete pin 3' }).click(); // Not where the tour is.
  await expect(card(page)).toContainText('Pin 1 of 2');
  await page.getByRole('button', { name: 'Delete pin 1' }).click();
  await expect(card(page)).toHaveCount(0);
  // The tour is over, not waiting for the next pin.
  await page.getByRole('button', { name: /^Go to pin 1/ }).click();
  await expect(card(page)).toHaveCount(0);

  await start();
  await page.getByRole('tab', { name: 'Scene' }).click();
  await page.getByLabel('Model', { exact: true }).selectOption('half');
  await expect(page.getByTestId('model-chip')).toContainText('Half a cylinder');
  await expect(card(page)).toHaveCount(0);
});

test('removing all pins ends the tour', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await startButton(page).click();
  await page.getByRole('button', { name: 'Remove all pins' }).click();
  await expect(card(page)).toHaveCount(0);
  await placePins(page, [STOPS[0]]);
  await expect(card(page)).toHaveCount(0);
});

test('the camera rests at a stop, so the tour turns Auto-turn off', async ({ page }) => {
  await openBox(page);
  await placePins(page);
  await tool(page, 'Auto-turn').click();
  await startButton(page).click();
  await expect(tool(page, 'Auto-turn')).toHaveAttribute('aria-pressed', 'false');
  await expectStop(page, 0);
  const before = await camera(page);
  await page.waitForTimeout(500);
  (await camera(page)).forEach((value, i) => expect(value).toBeCloseTo(before[i], 4));
});

test('one pin makes a short tour', async ({ page }) => {
  await openBox(page);
  await placePins(page, [STOPS[0]]);
  await startButton(page).click();
  await expectStop(page, 0, 1);
  await expect(inCard(page, 'Previous')).toBeDisabled();
  await inCard(page, 'Finish').click();
  await expect(card(page)).toHaveCount(0);
});

const LONG_NOTE = 'This part was repaired twice, and the second repair used another glue. '.repeat(12);

for (const [width, height] of [[390, 844], [320, 568], [667, 375]]) {
  test(`on a phone of ${width} × ${height} the tour goes on above the open sheet`, async ({ page }) => {
    await openBox(page);
    await placePins(page, [{ ...STOPS[0], note: LONG_NOTE }]);
    await page.setViewportSize({ width, height });
    await startButton(page).click();
    await tool(page, 'Panel').click();
    await expect(page.getByRole('complementary', { name: 'Panel' })).toBeVisible();
    for (const button of [inCard(page, 'Finish'), page.getByRole('tab', { name: 'Scene' }), page.getByRole('tab', { name: 'Pins' })]) {
      await expectUncovered(button);
    }
  });
}

for (const [width, height] of [[1280, 720], [768, 1024], [844, 390], [740, 280], [683, 310], [390, 844], [360, 640]]) {
  test(`the card fits at ${width} × ${height}, also with a long note`, async ({ page }) => {
    await openBox(page);
    await placePins(page, [{ ...STOPS[0], note: LONG_NOTE }, STOPS[1]]);
    await page.setViewportSize({ width, height });
    await startButton(page).click();
    await expect(card(page)).toBeVisible();
    await settle(page);
    const phone = width <= 720;
    // On a phone the sheet would cover half of the model.
    await expect(page.getByRole('complementary', { name: 'Panel' })).toBeVisible({ visible: !phone });

    await expectUncovered(card(page));
    // In a low window the card takes the place of the chip.
    if (height > 420) await expectUncovered(page.getByTestId('model-chip'));
    await expectUncovered(page.getByRole('toolbar', { name: 'Tools' }));
    const stage = (await page.locator('.vp').boundingBox())!;
    const box = (await card(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(stage.x);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width);
    // The card leaves the pin free, which is in the middle of the view.
    const pin = (await pins(page).first().boundingBox())!;
    expect(box.x + box.width < pin.x || box.y + box.height < pin.y, `card ${JSON.stringify(box)}, pin ${JSON.stringify(pin)}`).toBe(true);
    // Next is in reach without scrolling, and the end of the note after scrolling only the text.
    await expectUncovered(inCard(page, 'Next'));
    const text = card(page).locator('[aria-live]');
    expect((await text.boundingBox())!.height, 'room for the title and a line of the note').toBeGreaterThan(40);
    await text.hover();
    await page.mouse.wheel(0, 5000);
    const bottomOf = async (locator: Locator) => {
      const { y, height: tall } = (await locator.boundingBox())!;
      return y + tall;
    };
    await expect.poll(async () => (await bottomOf(text.getByRole('paragraph').last())) - (await bottomOf(text))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await inCard(page, 'Next').click();
    await expect(card(page)).toContainText('Pin 2 of 2');
  });
}
