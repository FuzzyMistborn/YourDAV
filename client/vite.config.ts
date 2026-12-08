import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      // Keep the browser's Host header (the string shorthand rewrites it), or
      // the server's origin check rejects every write, login included.
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
})
