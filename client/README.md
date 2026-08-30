# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

## Deploying to Cloudflare Pages

This app deploys to **Cloudflare Pages** (moved off Vercel).

- **Build command:** `npm run build --workspace=client` (run from the repo root so the
  workspace install resolves), or `npm run build` inside `client/`.
- **Build output directory:** `client/dist` (or `dist` if the project root is set to `client/`).
- **Environment variables** (Pages → Settings → Environment variables):
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY`
  - `VITE_API_URL` — base URL of the FastAPI `server/` service.
- **SPA routing:** `public/_redirects` (`/*  /index.html  200`) is copied into `dist/` at
  build time so client-side routes (React Router) resolve on hard refresh.

`vercel.json` is left in place for reference but is unused on Cloudflare — its rewrite is
replaced by `public/_redirects`.
