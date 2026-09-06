import { supabase } from '../lib/supabase'
import { apiGet } from '../lib/api'

/**
 * The Google Form sync secret for a cycle. Admin-only — the value never rides
 * along in the normal `cycles` select, it comes back only from these RPCs.
 */
export interface WebhookConfig {
  cycle_id: string
  cycle_name: string
  is_active: boolean
  webhook_secret: string
}

/** Read a cycle's webhook secret. Omit `cycleId` to read the active cycle's. */
export async function getWebhookConfig(cycleId?: string): Promise<WebhookConfig> {
  const { data, error } = await supabase.rpc('get_cycle_webhook_secret', {
    p_cycle: cycleId ?? null,
  })
  if (error) throw new Error(error.message)
  return data as WebhookConfig
}

/**
 * Generate a fresh secret for a cycle, invalidating the old one. Returns the new
 * secret; the Apps Script must be updated to match.
 */
export async function rotateWebhookSecret(cycleId: string): Promise<string> {
  const { data, error } = await supabase.rpc('rotate_cycle_webhook_secret', {
    p_cycle: cycleId,
  })
  if (error) throw new Error(error.message)
  return (data as { webhook_secret: string }).webhook_secret
}

/**
 * Whether the Google account that owns the form's file uploads is still
 * reachable. The credential dies silently — a password change or a revoked
 * app — so the sync page checks rather than assumes.
 */
export interface DriveStatus {
  ok: boolean
  account?: string | null
  error?: string
}

export async function getDriveStatus(): Promise<DriveStatus> {
  return apiGet<DriveStatus>('/api/webhooks/drive-status')
}
