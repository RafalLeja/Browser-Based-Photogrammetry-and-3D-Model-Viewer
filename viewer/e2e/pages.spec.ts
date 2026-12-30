import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const API = 'http://localhost:8000/api';
const ADA = { name: 'Ada Lovelace', role: 'Curator', initials: 'AL', token: 't0k3n' };
const UPLOAD = {
  id: 'mug_ab12cd',
  title: 'Clay Mug',
  date: 'Dec 19, 2026',
  thumbnail: null,
  modelUrl: 'http://localhost:8000/files/models/mug_ab12cd.glb',
  tags: ['Photogrammetry', '3D Scan'],
};
// The smallest valid PNG: one transparent pixel.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

async function mockModels(page: Page, models: unknown[] = []) {
  await page.route(`${API}/models`, (route) => route.fulfill({ json: models }));
}

async function signIn(page: Page) {
  await mockModels(page);
  await page.goto('/');
  await page.evaluate((user) => localStorage.setItem('session', JSON.stringify(user)), ADA);
}

function photoFolder(names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'photos-'));
  for (const name of names) writeFileSync(join(dir, name), PIXEL);
  return dir;
}

function sse(...events: object[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

test('the gallery lists uploads and samples, searches and sorts', async ({ page }) => {
  await mockModels(page, [UPLOAD]);
  await page.goto('/');
  const titles = page.locator('.card-title');
  await expect(titles).toHaveText(['Clay Mug', 'Damaged Helmet', 'Eagle (Pipeline PLY)']);

  await page.getByPlaceholder('Search by title, type, or period').fill('eagle');
  await expect(titles).toHaveText(['Eagle (Pipeline PLY)']);

  await page.getByPlaceholder('Search by title, type, or period').fill('');
  await page.locator('.sort-box select').selectOption('name-desc');
  await expect(titles).toHaveText(['Eagle (Pipeline PLY)', 'Damaged Helmet', 'Clay Mug']);
});

test('/collection opens the gallery', async ({ page }) => {
  await mockModels(page);
  await page.goto('/collection');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Objects, preserved in three dimensions.' })).toBeVisible();
});

test('an unknown address shows a 404 page', async ({ page }) => {
  await page.goto('/nope');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await mockModels(page);
  await page.getByRole('link', { name: 'Back to the gallery' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('sign-in errors read as text', async ({ page }) => {
  let status = 401;
  await page.route(`${API}/login`, (route) =>
    status === 401
      ? route.fulfill({ status, json: { detail: 'Invalid email or password.' } })
      : route.fulfill({ status, contentType: 'text/plain', body: 'Internal Server Error' }),
  );
  await page.goto('/login');
  await page.getByLabel('Email').fill('ada@example.org');
  await page.getByLabel('Password').fill('secret1');
  await page.getByRole('button', { name: 'Log In' }).click();
  await expect(page.locator('.error-message')).toHaveText('Invalid email or password.');

  status = 500;
  await page.getByRole('button', { name: 'Log In' }).click();
  await expect(page.locator('.error-message')).toHaveText('Sign-in failed (HTTP 500).');
});

test('sign-in survives a reload and logs out', async ({ page }) => {
  await mockModels(page);
  await page.route(`${API}/login`, (route) => route.fulfill({ json: ADA }));
  await page.goto('/login');
  await page.getByLabel('Email').fill('ada@example.org');
  await page.getByLabel('Password').fill('secret1');
  await page.getByRole('button', { name: 'Log In' }).click();
  await expect(page.locator('.user-name')).toHaveText('Ada Lovelace');

  await page.reload();
  await expect(page.locator('.user-name')).toHaveText('Ada Lovelace');

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('link', { name: 'Log In' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('session'))).toBeNull();
});

test('on a small phone the header of a signed-in curator fits', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript((user) => localStorage.setItem('session', JSON.stringify(user)), ADA);
  await mockModels(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Log out' })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('with cookies blocked a curator is signed in for this visit', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('Access is denied', 'SecurityError'); } }),
  );
  await mockModels(page);
  await page.route(`${API}/login`, (route) => route.fulfill({ json: ADA }));
  await page.goto('/login');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Log In' }).click();
  await expect(page.locator('.user-name')).toHaveText('Ada Lovelace');
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('link', { name: 'Log In' })).toBeVisible();
});

test('upload needs a signed-in curator', async ({ page }) => {
  await page.goto('/upload');
  await expect(page).toHaveURL(/\/login$/);
});

test('an expired session on upload signs out', async ({ page }) => {
  await signIn(page);
  await page.route(`${API}/pipeline/start`, (route) =>
    route.fulfill({ status: 401, json: { detail: 'Sign in to upload photos.' } }),
  );
  await page.goto('/upload');
  await page.locator('input[type=file]').setInputFiles(photoFolder(['a.png', 'b.png', 'c.png']));
  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('session'))).toBeNull();
});

test('a refused upload shows the reason and is not counted as active', async ({ page }) => {
  await signIn(page);
  const detail = 'Upload at least 3 photos.';
  await page.route(`${API}/pipeline/start`, (route) => route.fulfill({ status: 400, json: { detail } }));
  await page.goto('/upload');
  await page.locator('input[type=file]').setInputFiles(photoFolder(['a.png', 'b.png', 'c.png']));
  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page.locator('.job-error')).toHaveText(`Error: ${detail}`);
  await expect(page.getByText('0 active jobs')).toBeVisible();
});

test('an upload shows its steps and opens the model', async ({ page }) => {
  await signIn(page);
  let authorization: string | undefined;
  await page.route(`${API}/pipeline/start`, (route) => {
    authorization = route.request().headers()['authorization'];
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse(
        { step: 'INIT', label: 'Initializing model', progress: 5 },
        { step: 'LOADING', label: 'Loading', progress: 10 },
        { step: 'FINISHED', label: 'Done', progress: 100, modelId: 'mug_ab12cd' },
      ),
    });
  });
  await page.goto('/upload');
  // Only the photo types the server accepts are sent; the .webp stays behind.
  await page.locator('input[type=file]').setInputFiles(photoFolder(['a.png', 'b.png', 'c.png', 'cover.webp']));
  await expect(page.getByText('3 photos ready')).toBeVisible();
  await page.getByRole('button', { name: 'Start pipeline' }).click();

  await expect(page.getByText('Model ready to view')).toBeVisible();
  expect(authorization).toBe('Bearer t0k3n');
  await expect(page.locator('.job-meta')).toContainText('JOB #1');
  await expect(page.getByText('0 active jobs')).toBeVisible();
  await expect(page.locator('.job-card .btn-show-model')).toHaveAttribute('href', '/viewer?model=mug_ab12cd');
});
