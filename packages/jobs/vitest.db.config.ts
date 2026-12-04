import { defineConfig } from 'vitest/config'

import { surqlPlugin } from '@workspace/data/vite-plugin-surql'

export default defineConfig({
  plugins: [surqlPlugin()],
  // The suites share one namespace of the stand, which each rebuilds before its tests: one file
  // at a time, so no suite drops it under another.
  test: {
    include: ['src/**/*.db.spec.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
