import { defineConfig, devices } from '@playwright/test';

/** Chrome instalado en la máquina, con pantalla y user agent de Android y cámara y micrófono simulados. */
export default defineConfig({
  testDir: 'test/e2e',
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    ...devices['Pixel 7'],
    locale: 'es-UY',
    channel: 'chrome',
    launchOptions: { args: ['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', '--autoplay-policy=user-gesture-required'] },
    screenshot: 'only-on-failure',
  },
});
