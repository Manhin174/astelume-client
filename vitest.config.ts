import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['**/tests/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/.work/**', '**/target/**', '**/dist/**'],
    environment: 'node',
    restoreMocks: true,
    unstubGlobals: true,
    // Concurrent cold jsdom imports can starve the UI's async queries on Windows / CI.
    setupFiles: ['./scripts/vitest-setup.ts'],
    maxWorkers: process.env.CI
      ? 2
      : process.platform === 'win32'
        ? Math.min(4, availableParallelism())
        : undefined,
    testTimeout: 30000,
  },
})
