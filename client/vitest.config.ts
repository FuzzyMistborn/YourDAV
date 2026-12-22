import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.js'

// Component tests opt into a DOM with `// @vitest-environment happy-dom`;
// everything else runs in plain Node.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: { exclude: [...configDefaults.exclude, '**/dist/**'] },
  }),
)
