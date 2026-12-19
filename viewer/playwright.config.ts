import { defineConfig } from '@playwright/test';

const PORT = 5180;

export default defineConfig({
  testDir: 'e2e',
  // One browser at a time: the 3D tests render with the GPU or, without one, on the CPU.
  workers: 1,
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Edge comes with Windows; elsewhere Playwright's own Chromium is used.
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    // Camera flights must animate whatever the system's motion setting is.
    reducedMotion: 'no-preference',
    // Lets WebGL start on the CPU when headless mode gets no GPU.
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
  },
});
