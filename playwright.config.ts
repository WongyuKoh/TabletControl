import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'e2e',
  use: { viewport: { width: 1100, height: 800 }, hasTouch: true },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', grepInvert: /@cdp/, use: { browserName: 'webkit' } },
  ],
  workers: 2,
  timeout: 30000,
})
