import { Hono } from 'hono'
import type { AppContext } from '../types'
import { ReviewSaveSchema } from '../types'
import { authMiddleware, requireStaffMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', requireStaffMiddleware)

/**
 * PUT /api/reviews: Upserts review score/notes with reviewer_id = auth.uid().
 */
router.put('/', async (c) => {
  const user = c.get('user')
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, ReviewSaveSchema)
  if (err) return err

  const cleanNotes: Record<string, string> = {}
  for (const [k, v] of Object.entries(payload.note_fields || {})) {
    cleanNotes[k] = (String(v || '')).trim()
  }

  const upsertData: Record<string, any> = {
    application_id: payload.application_id,
    reviewer_id: user.id,
    stage: payload.stage,
    scores: payload.scores || {},
    note_fields: cleanNotes,
    updated_at: new Date().toISOString(),
  }

  if (payload.submit) {
    upsertData.submitted_at = new Date().toISOString()
  }

  const { data: row, error: upsertError } = await supabase
    .from('reviews')
    .upsert(upsertData, { onConflict: 'application_id,reviewer_id,stage' })
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .single()

  if (upsertError) {
    if (upsertError.code === '42501' || upsertError.message?.includes('permission')) {
      return c.json({ detail: 'Only a reviewer may save their own review' }, 403)
    }
    return c.json({ detail: upsertError.message }, 422)
  }

  return c.json({
    id: row.id,
    application_id: row.application_id,
    reviewer_id: row.reviewer_id,
    stage: row.stage,
    scores: row.scores || {},
    note_fields: row.note_fields || {},
    submitted_at: row.submitted_at,
  })
})

export default router
