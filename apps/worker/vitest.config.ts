import { defineConfig } from 'vitest/config'

import { surqlPlugin } from '@workspace/data/vite-plugin-surql'

export default defineConfig({
  plugins: [surqlPlugin()],
  // The specs that need the stand's SurrealDB run under `test:db` (`vitest.db.config.ts`).
  test: { exclude: ['**/node_modules/**', '**/*.db.spec.ts'], testTimeout: 30_000 },
})
