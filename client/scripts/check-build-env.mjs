// Build-time guard for VITE_API_URL.
//
// The Worker serves the API same-origin, so VITE_API_URL must be EMPTY in
// production — the client then calls relative `/api/...` paths. A value with a
// path (a leftover placeholder, a stray segment like `/notfilledincurrently`)
// silently ships a broken API base and every write 404s/405s at runtime with no
// error at build time. Fail the build loudly instead.
const raw = (process.env.VITE_API_URL || '').trim()
if (raw) {
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    console.error(`\n[build] VITE_API_URL is set but is not a valid URL: ${raw}\n`)
    process.exit(1)
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    console.error(
      `\n[build] VITE_API_URL must be a bare origin with no path — got: ${raw}\n` +
        `The Worker serves the API same-origin, so leave VITE_API_URL empty in\n` +
        `production, or set it to just an origin (e.g. https://api.example.com).\n`,
    )
    process.exit(1)
  }
}
