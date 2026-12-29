import { configure } from '@testing-library/dom'

if (typeof document !== 'undefined') {
  // Cold lazy-route imports in jsdom can exceed the 1s default on 2-vCPU CI runners.
  configure({ asyncUtilTimeout: process.env.CI ? 10000 : 5000 })
}
