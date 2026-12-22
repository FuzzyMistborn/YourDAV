import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    env: { SESSION_SECRET: 'a'.repeat(64) },
    // Keep any compiled copy under dist/ from running the suite twice.
    exclude: [...configDefaults.exclude, '**/dist/**'],
  },
})
