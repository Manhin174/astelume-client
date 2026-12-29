import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  workers: 2,
  retries: 0,
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:4178',
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run preview -w @astelume/web-pwa -- --host 127.0.0.1 --port 4178 --strictPort',
    url: 'http://127.0.0.1:4178',
    timeout: 20000,
    reuseExistingServer: false,
  },
})
