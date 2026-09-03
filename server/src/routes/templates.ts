import { Hono } from 'hono'
import type { Bindings, User } from '../types'
import { EmailTemplateSchema } from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<{ Bindings: Bindings; Variables: { user: User; token: string } }>()

// All template routes are admin-only
router.use('*', authMiddleware)
router.use('*', requireAdminMiddleware)

/**
 * GET /api/templates/:cycleId
 */
router.get('/:cycleId', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))
  const cycleId = c.req.param('cycleId')

  let query = supabase.from('email_templates').select('*')
  if (cycleId === 'global') {
    query = query.is('cycle_id', null)
  } else {
    query = query.eq('cycle_id', cycleId)
  }

  const { data, error } = await query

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

  const actualCycleId = cycleId === 'global' ? null : cycleId

  // Check if it exists
  let query = supabase.from('email_templates').select('id')
  if (actualCycleId === null) {
    query = query.is('cycle_id', null).eq('template_type', type)
  } else {
    query = query.eq('cycle_id', actualCycleId).eq('template_type', type)
  }
  const { data: existing, error: findError } = await query.maybeSingle()

  if (findError) {
    return c.json({ detail: findError.message }, 500)
  }

  const upsertData = {
    cycle_id: actualCycleId,
    template_type: type,
    subject: payload.subject,
    html_body: payload.html_body,
    text_body: payload.text_body || null,
    updated_by: c.get('user').id,
    updated_at: new Date().toISOString()
  }

  let result
  if (existing) {
    result = await supabase
      .from('email_templates')
      .update(upsertData)
      .eq('id', existing.id)
      .select('*')
      .single()
  } else {
    result = await supabase
      .from('email_templates')
      .insert(upsertData)
      .select('*')
      .single()
  }

  if (result.error) {
    return c.json({ detail: result.error.message }, 500)
  }

  return c.json(result.data)
})

export default router
