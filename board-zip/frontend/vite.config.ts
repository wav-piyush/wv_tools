import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // The React dev server proxies API calls to the Express backend.
    proxy: {
      '/api': 'http://localhost:5000',
    },
  },
})
