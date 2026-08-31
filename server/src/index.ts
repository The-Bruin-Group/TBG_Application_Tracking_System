import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { AppContext } from './types'

import applicationsRouter from './routes/applications'
import attendanceRouter from './routes/attendance'
import deliberationRouter from './routes/deliberation'
import groupsRouter from './routes/groups'
import pairwiseRouter from './routes/pairwise'
import referralsRouter from './routes/referrals'
import reviewsRouter from './routes/reviews'
import teamRouter from './routes/team'

const app = new Hono<AppContext>()

// CORS middleware
app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })
)

// Global error handler
app.onError((err, c) => {
  console.error('Unhandled server error:', err)
  return c.json({ detail: err.message || 'Internal Server Error' }, 500)
})

// Health endpoint
app.get('/health', (c) => {
  return c.json({ status: 'ok' })
})

// Mount API routes
app.route('/api/applications', applicationsRouter)
app.route('/api/attendance', attendanceRouter)
app.route('/api/deliberation', deliberationRouter)
app.route('/api/groups', groupsRouter)
app.route('/groups', groupsRouter) // Aliased for client compatibility
app.route('/api/pairwise', pairwiseRouter)
app.route('/api/referrals', referralsRouter)
app.route('/api/reviews', reviewsRouter)
app.route('/api/team', teamRouter)

// Fallback to static assets with SPA routing
app.all('*', async (c) => {
  if (c.env?.ASSETS) {
    return await c.env.ASSETS.fetch(c.req.raw)
  }
  return c.json({ detail: 'Not Found' }, 404)
})

export default app
