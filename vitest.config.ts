import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['core/test/**/*.test.ts', 'service/test/**/*.test.ts', 'proxy/test/**/*.test.ts'] },
})
