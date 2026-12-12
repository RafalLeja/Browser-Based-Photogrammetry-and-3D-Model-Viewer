// End-to-end tests of the museum features: inspection, raking light, the object record, condition
// notes and reports, compare, kiosk, dashboard, the command palette and the photo check.
import { stat } from 'node:fs/promises';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const CURATOR = { login: 'e2e-curator', password: 'e2e-password-123' };
const jpeg = (name: string) => ({ name, mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(512)]) });

async function signIn(page: Page, next = '/collection') {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Login').fill(CURATOR.login);
  await page.getByLabel('Password').fill(CURATOR.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(new RegExp(`${next.replace(/[/?]/g, '\\$&')}$`));
}

async function waitForModel(page: Page) {
  await expect(page.getByTitle('Graphics backend and triangle count')).toContainText(/WebGPU|WebGL 2/, { timeout: 45_000 });
}

/** Publishes an object through the API (demo pipeline) and returns its id. */
async function publish(request: APIRequestContext, title: string): Promise<number> {
  const form = new FormData();
  form.append('title', title);
  for (const file of Array.from({ length: 3 }, (_, i) => jpeg(`IMG_${i}.jpg`))) form.append('files', new Blob([file.buffer], { type: file.mimeType }), file.name);
  const response = await request.post('/api/v1/uploads', { multipart: form });
  expect(response.status(), await response.text()).toBe(201);
  const { job, object } = await response.json();
  await expect.poll(async () => (await (await request.get(`/api/v1/jobs/${job.id}`)).json()).status, { timeout: 30_000 }).toBe('done');
  return object.id;
}

async function helmetId(request: APIRequestContext): Promise<number> {
  const page = await (await request.get('/api/v1/objects?q=helmet')).json();
  return page.items[0].id;
}

test('the home page scrolls over the 3D hero instead of zooming it', async ({ page }) => {
  await page.goto('/');
  const showcase = page.locator('.showcase');
  await expect(showcase.locator('canvas')).toBeVisible({ timeout: 45_000 });
  const box = (await showcase.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
});

test('Inspect switches render modes and shows dimensions and statistics', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'Inspect' }).click();
  await page.getByRole('button', { name: 'Clay' }).click();
  await expect(page.getByRole('button', { name: 'Clay' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('3');
  await expect(page.getByRole('button', { name: 'Wireframe' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.fact', { hasText: 'Vertices' })).toContainText(/\d/);
  await page.getByLabel('Show overall dimensions').check();
  await expect(page.locator('.vw-measure-label[data-kind="dimension"]')).toHaveCount(3);
});

test('a curator sets the real size from one known length, and lengths read in real units', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E real size'); // the demo scan has no real size
  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  await page.getByRole('button', { name: 'Measure' }).first().click();
  const box = (await page.locator('.stage canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 - 40, box.y + box.height / 2 - 20);
  await page.mouse.click(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20);
  await expect(page.locator('.measure-value')).toHaveText(/units$/);

  await page.getByLabel('Is really').fill('20 cm');
  await page.getByRole('button', { name: 'Set real size' }).click();
  await expect(page.locator('.measure-value')).toHaveText('20.0 cm');
  await expect(page.locator('.vw-measure-label').first()).toHaveText('20.0 cm');
  await page.getByRole('button', { name: 'mm', exact: true }).click();
  await expect(page.locator('.measure-value')).toHaveText('200.0 mm');
  await page.reload(); // saved with the object, and the unit with the browser
  await waitForModel(page);
  await expect.poll(async () => (await (await page.request.get(`/api/v1/objects/${id}`)).json()).unit_scale).toBeGreaterThan(0);

  await page.getByRole('tab', { name: 'Measure' }).click();
  await expect(page.getByRole('button', { name: 'mm', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Forget real size' }).click();
  await expect(page.getByText('This scan has no real size yet')).toBeVisible();
});

test('the measuring tools: path, angle, area, circle, point and bearing, saved as CSV', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'Measure' }).click();
  const box = (await page.locator('.stage canvas').boundingBox())!;
  const click = (dx: number, dy: number) => page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
  const tool = (name: string) => page.getByRole('group', { name: 'What to measure' }).getByRole('button', { name, exact: true }).click();

  await tool('Path');
  await click(-50, -30);
  await click(0, 10);
  await click(50, -20);
  await expect(page.getByText('3 points so far.')).toBeVisible();
  await page.keyboard.press('Enter');
  await tool('Angle');
  for (const [dx, dy] of [[-50, 0], [0, 30], [50, 0]]) await click(dx, dy);
  await tool('Area');
  for (const [dx, dy] of [[-40, -30], [40, -30], [30, 30], [-30, 30]]) await click(dx, dy);
  await page.getByRole('button', { name: 'Finish' }).click();
  await tool('Circle');
  for (const [dx, dy] of [[-45, 0], [0, -35], [45, 5]]) await click(dx, dy);
  await tool('Point');
  await click(0, 0);
  await tool('Bearing');
  await click(-30, 20);
  await click(30, -20);

  const values = page.locator('.measure-value');
  await expect(values).toHaveCount(6);
  await expect(values.nth(1)).toHaveText(/°$/);
  await expect(values.nth(2)).toHaveText(/(m|units)²$/); // the sample has no real size
  await expect(values.nth(3)).toHaveText(/^r /);
  await expect(values.nth(5)).toHaveText(/° (N|NE|E|SE|S|SW|W|NW)$/);
  await expect(page.locator('.measure-details').first()).toContainText('Segment 2');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect((await download).suggestedFilename()).toBe('damaged-helmet.csv');
  await page.getByLabel('Show labels on the model').uncheck();
  await expect(page.locator('.vw-measure-label:not([hidden])')).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete measurement 6' }).click();
  await expect(values).toHaveCount(5);
});

test('a section profile is drawn to scale and the point inspector reads the surface', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'Measure' }).click();
  const box = (await page.locator('.stage canvas').boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];

  await page.getByRole('group', { name: 'What to measure' }).getByRole('button', { name: 'Profile', exact: true }).click();
  await page.mouse.click(cx - 60, cy);
  await page.mouse.click(cx + 60, cy);
  await expect(page.locator('.measure-value')).toHaveCount(1);
  await expect(page.locator('.profile > svg > path')).toHaveAttribute('d', /^M/);
  await expect(page.getByRole('img', { name: /^Profile 1: .* long, heights from / })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save profile 1 as CSV' }).click();
  expect((await download).suggestedFilename()).toBe('damaged-helmet.csv');

  await page.getByRole('button', { name: /^Inspect a point/ }).first().click();
  await expect(page.getByRole('tab', { name: 'Inspect' })).toHaveAttribute('aria-selected', 'true');
  await page.mouse.move(cx, cy);
  await expect(page.getByText('z (up)')).toBeVisible();
  await expect(page.locator('.facts').first()).toContainText(/#[0-9a-f]{6}/);
  await page.mouse.click(cx, cy);
  await expect(page.getByText('Held. Click again to let go.')).toBeVisible();
  await page.mouse.move(cx + 80, cy + 40); // a held point stays put
  await expect(page.getByText('Held. Click again to let go.')).toBeVisible();
});

test('a clip box keeps part of the model, or cuts it away, and gives its size', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  const canvas = page.locator('.stage canvas');
  const whole = await canvas.screenshot();
  await page.getByRole('button', { name: /^Clip box/ }).click();
  await expect(page.getByRole('tab', { name: 'Inspect' })).toHaveAttribute('aria-selected', 'true');
  const readout = page.getByText(/^The box: /);
  await expect(readout).toContainText(' wide × ');
  const before = await readout.textContent();
  await page.getByLabel('Height: to').fill('0.5');
  await expect(readout).not.toHaveText(before!);
  const lowerHalf = await canvas.screenshot();
  expect(lowerHalf.equals(whole)).toBe(false);
  await page.getByRole('button', { name: 'Cut away' }).click();
  await expect(page.getByRole('button', { name: 'Cut away' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  expect((await canvas.screenshot()).equals(lowerHalf)).toBe(false);
  await page.getByRole('button', { name: 'Whole model' }).click();
  await expect(page.getByLabel('Height: to')).toHaveValue('1');
});

test('view presets, orthographic, flying and the compass, with the camera kept in the address', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  const canvas = page.locator('.stage canvas');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: /^Top/ }).click();
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeVisible();
  await expect(page).toHaveURL(/camera=/);
  await page.getByRole('button', { name: /^Right/ }).click();
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible();

  const perspective = await canvas.screenshot();
  await page.getByRole('button', { name: 'Orthographic' }).click();
  await expect(page.getByRole('button', { name: 'Orthographic' })).toHaveAttribute('aria-pressed', 'true');
  expect((await canvas.screenshot()).equals(perspective)).toBe(false);

  await page.getByRole('group', { name: 'Navigation' }).getByRole('button', { name: 'Fly' }).click();
  await expect(page.getByRole('button', { name: 'Orthographic' })).toBeDisabled();
  const before = page.url();
  await page.keyboard.down('w');
  await page.waitForTimeout(400);
  await page.keyboard.up('w');
  await expect.poll(() => page.url()).not.toBe(before);
  await page.keyboard.press('d'); // a fly key, so it must not switch the dimensions on
  await expect(page.getByRole('button', { name: /^Dimensions/ })).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('group', { name: 'Navigation' }).getByRole('button', { name: 'Orbit' }).click();
  await page.getByRole('button', { name: /^Right/ }).click();
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible();
  await page.reload();
  await waitForModel(page);
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible(); // the camera from the address
});

test('a camera path keeps views, plays through them, scrubs, and saves as a video', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: /^Front/ }).click();
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep this view' }).click();
  await page.getByRole('button', { name: /^Right/ }).click();
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep this view' }).click();
  await expect(page.getByRole('button', { name: 'Remove view 2' })).toBeVisible();

  await page.getByLabel('Along the path').fill('0.5');
  await expect(page.getByRole('img', { name: /^Facing NW, / })).toBeVisible(); // half-way round
  await page.getByLabel('Along the path').fill('0');
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeVisible();
  await page.getByLabel('Length').fill('2');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible({ timeout: 5_000 }); // played to the end
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save as video' }).click();
  const video = await download;
  expect(video.suggestedFilename()).toMatch(/^damaged-helmet\.(webm|mp4)$/);
  expect((await stat(await video.path())).size).toBeGreaterThan(1000);

  await page.reload(); // kept in this browser
  await waitForModel(page);
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove view 2' })).toBeVisible();
});

test('elevation colours with a legend, and a plain backdrop', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  const canvas = page.locator('.stage canvas');
  const colour = await canvas.screenshot();
  await page.getByRole('tab', { name: 'Inspect' }).click();
  await page.locator('.stage canvas').click(); // focus away from the panel
  await page.keyboard.press('5');
  await expect(page.getByRole('button', { name: 'Elevation' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Elevation colours from')).toBeVisible();
  expect((await canvas.screenshot()).equals(colour)).toBe(false);
  await page.getByLabel('Elevation colours to').fill('0.5');

  await page.getByRole('tab', { name: 'Light' }).click();
  await page.getByRole('group', { name: 'Background' }).getByRole('button', { name: 'White' }).click();
  await expect(page.locator('.stage')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('photos in place: cameras where they were taken, a photo over the view, crossfade, zoom, next and back', async ({ page, request }) => {
  const id = await helmetId(request);
  // Two photos: one from the south looking north, one from the east looking west.
  const photos = [
    { name: '0001.jpg', position: [0, 0, 3], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], fov: 40, aspect: 1.5 },
    { name: '0002.jpg', position: [3, 0, 0], rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0], fov: 40, aspect: 1.5 },
  ].map((pose) => ({ ...pose, url: `/api/v1/objects/${id}/photos/${pose.name}` }));
  await page.route(`**/api/v1/objects/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), photo_count: 2, photos_public: true } });
  });
  await page.route(`**/api/v1/objects/${id}/photos`, (route) => route.fulfill({ json: photos }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#c33"/></svg>';
  await page.route(`**/api/v1/objects/${id}/photos/*.jpg`, (route) => route.fulfill({ body: svg, contentType: 'image/svg+xml' }));

  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  const canvas = page.locator('.stage canvas');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Zoom out' }).click(); // the cameras stand around the helmet
  await page.waitForTimeout(500);
  const before = await canvas.screenshot();
  await page.getByLabel('Show where they were taken').check();
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false); // the cameras are drawn

  await page.getByRole('button', { name: 'Look through the photos' }).click();
  const bar = page.getByRole('group', { name: 'Photo in place' });
  await expect(bar.getByText('Photo 1 of 2')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeVisible(); // the camera stands where the photo was taken
  const photo = page.getByRole('img', { name: 'Photo 1, seen from where it was taken' });
  await expect(photo).toHaveAttribute('src', photos[0].url);

  await bar.getByLabel('Photo opacity').fill('0.3');
  await expect(photo).toHaveCSS('opacity', '0.3');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => page.locator('.stage').evaluate((stage) => Number((stage as HTMLElement).style.getPropertyValue('--photo-scale')))).toBeGreaterThan(1);

  await bar.getByRole('button', { name: 'Next photo' }).click();
  await expect(bar.getByText('Photo 2 of 2')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Facing W, 270°' })).toBeVisible();
  await page.keyboard.press('ArrowRight'); // wraps round to the first
  await expect(bar.getByText('Photo 1 of 2')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toBeHidden();
  await expect(page.locator('.photo-image')).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeHidden(); // back to the view from before
});

test('a point cloud gets bigger points and colours by height', async ({ page, request }) => {
  // A 40 × 40 grid of coloured points on a slope, served in place of the helmet.
  const rows: string[] = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) rows.push(`${i / 40 - 0.5} ${j / 80} ${j / 40 - 0.5} ${i * 6} 120 ${255 - j * 6}`);
  const ply = ['ply', 'format ascii 1.0', `element vertex ${rows.length}`, 'property float x', 'property float y', 'property float z', 'property uchar red', 'property uchar green', 'property uchar blue', 'end_header', ...rows, ''].join('\n');
  const id = await helmetId(request);
  await page.route('**/e2e-cloud.ply', (route) => route.fulfill({ body: ply, contentType: 'application/octet-stream' }));
  await page.route(`**/api/v1/objects/${id}`, async (route) => {
    const response = await route.fetch();
    const object = await response.json();
    await route.fulfill({ response, json: { ...object, model_url: '/e2e-cloud.ply', model_format: 'ply', splat_url: null } });
  });
  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'Inspect' }).click();
  const canvas = page.locator('.stage canvas');
  const small = await canvas.screenshot();
  await page.getByLabel('Point size').fill('6');
  await expect(page.locator('output[for="point-size"]')).toHaveText('6 px');
  await expect.poll(async () => (await canvas.screenshot()).equals(small)).toBe(false);
  const big = await canvas.screenshot();
  await page.getByRole('button', { name: 'Round' }).click();
  await expect(page.getByRole('button', { name: 'Round' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await canvas.screenshot()).equals(big)).toBe(false);
  await expect(page.getByRole('button', { name: 'Clay' })).toBeDisabled();
  await page.getByRole('button', { name: 'Elevation' }).click();
  await expect.poll(async () => (await canvas.screenshot()).equals(big)).toBe(false);
});

test('helicopter flies level, and earth slides over the ground', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  const camera = () => (new URL(page.url()).searchParams.get('camera') ?? '').split(',').map(Number);
  const canvas = page.locator('.stage canvas');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: /^Top/ }).click(); // looking straight down
  await expect(page.getByRole('img', { name: 'Facing N, 0°' })).toBeVisible();
  const navigation = page.getByRole('group', { name: 'Navigation' });
  await navigation.getByRole('button', { name: 'Helicopter' }).click();
  await canvas.hover();
  const above = page.url();
  await page.keyboard.down('w');
  await page.waitForTimeout(400);
  await page.keyboard.up('w');
  await expect.poll(() => page.url()).not.toBe(above);
  const [before, after] = [new URL(above).searchParams.get('camera')!.split(',').map(Number), camera()];
  expect(after[1]).toBeCloseTo(before[1], 4); // the same height
  expect(after[2]).toBeLessThan(before[2]); // northwards, the way the view faces

  await navigation.getByRole('button', { name: 'Earth' }).click();
  const box = (await canvas.boundingBox())!;
  const drag = async () => {
    const url = page.url();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 80, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => page.url()).not.toBe(url);
    return camera();
  };
  const first = await drag();
  const second = await drag();
  expect(second[4]).toBeCloseTo(first[4], 4); // the target slides along the ground: same height
  expect(Math.hypot(second[3] - first[3], second[5] - first[5])).toBeGreaterThan(0.01);
});

test('raking light lowers the key light and offers a sweep', async ({ page, request }) => {
  await page.goto(`/objects/${await helmetId(request)}`);
  await waitForModel(page);
  await page.getByRole('tab', { name: 'Light' }).click();
  await page.getByRole('button', { name: /^Raking light/ }).click();
  await expect(page.getByRole('button', { name: /^Raking light/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('output[for="elevation"]')).toHaveText('6°');
  await page.getByRole('button', { name: 'Sweep the light around' }).click();
  await expect(page.getByRole('button', { name: 'Stop sweep' })).toBeVisible();
});

test('a curator records the museum record and licence, then cites and finds the object', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E record');
  await page.goto(`/objects/${id}`);
  await waitForModel(page);

  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Accession number').fill('E2E-42');
  await page.getByLabel('Maker').fill('Test workshop');
  await page.getByLabel('Licence').selectOption('cc-by');
  await page.getByLabel('Text description').fill('A test helmet.');
  await page.getByRole('button', { name: 'Save changes' }).click();

  await expect(page.locator('.panel-eyebrow')).toHaveText('E2E-42');
  await expect(page.locator('.record')).toContainText('Test workshop');
  await expect(page.locator('.license')).toContainText('CC BY 4.0');
  await page.getByRole('button', { name: 'Cite' }).click();
  await expect(page.getByRole('dialog').locator('code').first()).toContainText('Test workshop, “E2E record”, E2E-42');
  await page.getByRole('button', { name: 'Done' }).click();

  await page.goto('/collection?q=E2E-42');
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(page.locator('.card .badge', { hasText: 'CC BY' })).toBeVisible();
});

test('the scan record links its identifier and place, grades reuse, and downloads ask for the licence first', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E scan record');
  // The demo upload has no EXIF, so the capture summary is filled in here.
  const capture = { photos: 3, devices: [{ name: 'Canon EOS 80D', photos: 3 }], first: '2026-11-20T09:00:00', last: '2026-11-21T10:00:00' };
  await page.route(`**/api/v1/objects/${id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), capture } });
  });
  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  await expect(page.getByText('Canon EOS 80D (3 photos)')).toBeVisible();
  await expect(page.getByText('20 November 2026 – 21 November 2026')).toBeVisible();
  await expect(page.getByText(/^Reuse grade D\./)).toBeVisible();

  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Persistent identifier').fill('10.26301/e2e-1');
  await page.getByLabel('Captured by').fill('E2E team');
  await page.getByLabel('Location').fill('51.1079, 17.0385');
  await page.getByLabel('Licence').selectOption('cc-by');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('link', { name: '10.26301/e2e-1' })).toHaveAttribute('href', 'https://doi.org/10.26301/e2e-1');
  await expect(page.getByRole('link', { name: '51.1079, 17.0385 (map)' })).toHaveAttribute('href', /openstreetmap\.org\/\?mlat=51\.1079&mlon=17\.0385/);
  await expect(page.getByText(/^Reuse grade C\./)).toBeVisible();

  await page.getByRole('button', { name: 'Download…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Download' });
  await expect(dialog.getByRole('button', { name: 'STL' })).toBeDisabled();
  await expect(dialog.locator('blockquote')).toContainText('3D model by E2E team, Vitrine. https://doi.org/10.26301/e2e-1');
  await dialog.getByLabel('I will follow the licence and cite the source as above').check();
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: 'GLB' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.glb$/);
});

test('a damage note gets a severity, a coloured pin and a place in the condition report', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E condition');
  await page.goto(`/objects/${id}`);
  await waitForModel(page);

  await page.getByRole('button', { name: 'Add note' }).first().click();
  const box = (await page.locator('.stage canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByLabel('Title', { exact: true }).fill('Dent on the crown');
  await page.getByLabel('Category').selectOption('damage');
  await page.getByLabel('Severity').selectOption('marked');
  await page.getByRole('button', { name: 'Save note' }).click();

  await expect(page.locator('.note-kind', { hasText: 'Damage · Marked' })).toBeVisible();
  await expect(page.locator('.vw-pin[data-kind="damage"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Condition report' }).click();
  await expect(page).toHaveURL(new RegExp(`/objects/${id}/report$`));
  await expect(page.locator('.report-note', { hasText: 'Dent on the crown' })).toContainText('Damage · Marked');
  // The print button waits for the off-screen renders of the four sides and the close-up.
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeEnabled({ timeout: 45_000 });
  await expect(page.locator('.report-sides img')).toHaveCount(4);
});

test('deleting a note during the guided tour ends the tour and keeps the page', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E tour');
  const ids: number[] = [];
  for (const title of ['First', 'Second']) {
    const response = await page.request.post(`/api/v1/objects/${id}/annotations`, { data: { position: [0, 0, 0], normal: [0, 1, 0], title } });
    expect(response.status()).toBe(201);
    ids.push((await response.json()).id);
  }
  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  // The first visit captures a cover and a turntable in one long task on software WebGL, which holds up the tour's timer.
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/objects/${id}`)).json()).turntable_url, { timeout: 30_000 })
    .toBeTruthy();
  await page.getByRole('tab', { name: /Notes/ }).click();
  await page.getByRole('button', { name: 'Tour' }).click();
  await expect(page.locator('.list-item[data-active]')).toHaveAttribute('data-id', String(ids[1]), { timeout: 10_000 });

  await page.getByRole('button', { name: 'Delete note 1' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Note deleted')).toBeVisible();
  await expect(page.locator('.panel-title')).toHaveText('E2E tour'); // the page did not go blank
});

test('the object page captures a turntable that the card plays when pointed at', async ({ page }) => {
  await signIn(page);
  const id = await publish(page.request, 'E2E turntable');
  await page.goto(`/objects/${id}`);
  await waitForModel(page);
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/objects/${id}`)).json()).turntable_url, { timeout: 30_000 })
    .toBeTruthy();

  await page.goto('/collection?q=E2E%20turntable');
  const card = page.locator('.card', { hasText: 'E2E turntable' });
  await card.hover();
  await expect(card.locator('.card-turntable')).toHaveCSS('opacity', '1');
  await expect(card.locator('.card-turntable')).toHaveCSS('animation-name', 'card-turn');
});

test('compare shows two objects side by side', async ({ page, request }) => {
  const helmet = await helmetId(request);
  await page.goto(`/compare?a=${helmet}&b=${helmet}`);
  await expect(page.locator('.compare-pane canvas')).toHaveCount(2, { timeout: 45_000 });
  await expect(page.locator('.compare-stats')).toHaveCount(2, { timeout: 45_000 });
  await expect(page.getByLabel('Link cameras')).toBeChecked();
});

test('kiosk mode presents objects and hands control to a visitor on touch', async ({ page, request }) => {
  await page.goto(`/kiosk?ids=${await helmetId(request)}`);
  await expect(page.locator('.kiosk-object h1')).toHaveText('Damaged Helmet', { timeout: 45_000 });
  await expect(page.getByText('Touch to explore')).toBeVisible();
  await page.mouse.click(200, 200);
  await expect(page.getByRole('button', { name: 'Reset the view' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Leave kiosk mode' })).toBeVisible();
});

test('the dashboard sums up the collection for curators', async ({ page }) => {
  await signIn(page, '/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('.stat-tile', { hasText: 'Published objects' }).locator('.stat-value')).toHaveText(/\d+/);
  await expect(page.getByRole('img', { name: /Reconstructions finished per day/ })).toBeVisible();
  await page.getByText('Show as a table').click();
  await expect(page.locator('.viz-table table')).toBeVisible();
});

test('the command palette finds an object and opens it', async ({ page }) => {
  await page.goto('/collection');
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search objects, pages and actions' }).fill('helmet');
  // The newest objects show first; Enter must wait until the search results replace them.
  await expect(page.getByRole('option').first()).toContainText('Damaged Helmet');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/objects\/\d+$/);
  await expect(page.getByRole('heading', { name: 'Damaged Helmet' })).toBeVisible();
});

test('the photo check flags blurry, dark and duplicate photos before upload', async ({ page }) => {
  await signIn(page, '/create');
  // Photos are drawn in the page: five sharp test cards, a blurred one, a dark one and a copy. A
  // small card is scaled up to 1800 × 1200 (over 2 megapixels): without smoothing it stays sharp,
  // and from a tiny card with smoothing it comes out blurred. Canvas filters are too slow here.
  await page.evaluate(async () => {
    const card = (size: number, low: number, high: number, shift: number) => {
      const canvas = document.createElement('canvas');
      canvas.width = size * 1.5;
      canvas.height = size;
      const g = canvas.getContext('2d')!;
      const cell = size / 40;
      g.fillStyle = `rgb(${low},${low},${low})`;
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = `rgb(${high},${high},${high})`;
      for (let y = 0; y < 40; y++) for (let x = 0; x < 60; x++) if ((x + y + shift) % 2 === 0) g.fillRect(x * cell, y * cell, cell, cell);
      g.fillStyle = 'rgb(200,80,40)';
      g.beginPath();
      g.arc(canvas.width / 2 + shift * cell * 2, size / 2, size / 4, 0, 7);
      g.fill();
      return canvas;
    };
    const photo = async (name: string, source: HTMLCanvasElement, smooth: boolean) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1800;
      canvas.height = 1200;
      const g = canvas.getContext('2d')!;
      g.imageSmoothingEnabled = smooth;
      g.drawImage(source, 0, 0, 1800, 1200);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.8));
      return new File([blob], name, { type: 'image/jpeg' });
    };
    const files: File[] = [];
    for (let i = 0; i < 5; i++) files.push(await photo(`IMG_${i}.jpg`, card(400, 30, 220, i), false));
    files.push(await photo('IMG_blurry.jpg', card(40, 30, 220, 1), true));
    files.push(await photo('IMG_dark.jpg', card(400, 0, 22, 2), false));
    files.push(new File([files[0]], 'IMG_copy.jpg', { type: 'image/jpeg' }));
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    const input = document.querySelector<HTMLInputElement>('input[type=file][multiple]')!;
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  await expect(page.getByText('3 photos may weaken the model')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.thumb-flag', { hasText: 'Duplicate' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove 3' }).click();
  await expect(page.getByText('Every photo looks sharp and well exposed')).toBeVisible();
  await expect(page.getByText(/^5 photos/)).toBeVisible();
});
