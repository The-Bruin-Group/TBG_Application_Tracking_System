import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The QA copy (qa/) runs beside the normal one, with its own Worker.
const worker = `http://127.0.0.1:${process.env.WORKER_PORT ?? 8787}`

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
      '/api': worker,
      '/health': worker,
    },
  },
  build: {
    // Not the default `assets`: browsers may hold bad copies of files under that
    // path, saved for a year. See the missing-file route in server/src/index.ts.
    assetsDir: 'static',
    rolldownOptions: {
      output: {
        codeSplitting: {
          // React changes far less often than the app, so its own file stays
          // cached between deploys. Everything else is split by the pages that
          // use it. Naming more files here once made the login page download the
          // PDF viewer and the text editor.
          groups: [{ name: 'vendor-react', test: /node_modules\/(react|react-dom|react-router|scheduler)\// }],
        },
      },
    },
  },
})
