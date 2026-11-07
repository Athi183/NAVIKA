import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Keep built assets relative so this viewer can be embedded under a subpath.
  base: './',
  plugins: [react()],
  server: {
    watch: {
      ignored: ['**/.venv/**'],
    },
  },
})
