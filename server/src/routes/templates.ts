import { Hono } from 'hono'
import type { Bindings, User } from '../types'
import { EmailTemplateSchema } from '../types'
import { requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<{ Bindings: Bindings; Variables: { user: User; token: string } }>()

// All template routes are admin-only
router.use('*', requireAdminMiddleware)

/**
 * GET /api/templates/:cycleId
 */
router.get('/:cycleId', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))
  const cycleId = c.req.param('cycleId')

  const { data, error } = await supabase
    .from('email_templates')
    .select('*')
    .eq('cycle_id', cycleId)

  if (error) {
    return c.json({ detail: error.message }, 500)
  }

  return c.json(data)
})

/**
 * PUT /api/templates/:cycleId/:type
 */
router.put('/:cycleId/:type', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))
  const cycleId = c.req.param('cycleId')
  const type = c.req.param('type')

  const [payload, err] = await readBody(c, EmailTemplateSchema)
  if (err) return err

  const { data, error } = await supabase
    .from('email_templates')
    .upsert(
      {
        cycle_id: cycleId,
        template_type: type,
        subject: payload.subject,
        html_body: payload.html_body,
        text_body: payload.text_body || null,
        updated_by: c.get('user').id,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'cycle_id,template_type' }
    )
    .select('*')
    .single()

  if (error) {
    return c.json({ detail: error.message }, 500)
  }

  return c.json(data)
})

export default router
