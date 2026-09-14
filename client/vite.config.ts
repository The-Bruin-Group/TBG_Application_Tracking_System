import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Every read and write goes through the Worker now (stage 2), including the
  // profile the session loads right after sign-in. In development the Worker
  // runs separately (`npm run dev:api`, port 8787); forward its paths there so
  // the client can keep calling same-origin `/api/...`, exactly as it does in
  // production where one Worker serves both.
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/health': 'http://127.0.0.1:8787',
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor-react'
            }
            if (id.includes('pdfjs-dist')) {
              return 'vendor-pdf'
            }
            if (id.includes('compromise')) {
              return 'vendor-nlp'
            }
            if (id.includes('@tiptap')) {
              return 'vendor-editor'
            }
          }
        },
      },
    },
  },
})
