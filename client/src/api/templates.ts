import { apiGet, apiPut } from '../lib/api'

export interface EmailTemplate {
  id?: string
  /** Null for a global template or the built-in copy. */
  cycle_id: string | null
  template_type: string
  subject: string
  html_body: string
  text_body?: string | null
  updated_at?: string
}

/** The template in use for every type: the cycle's own, else the global one, else the built-in copy. */
export async function getEmailTemplates(cycleId: string): Promise<EmailTemplate[]> {
  return await apiGet(`/api/templates/${cycleId}`)
}

export async function updateEmailTemplate(
  cycleId: string,
  type: string,
  data: Partial<EmailTemplate>
): Promise<EmailTemplate> {
  return await apiPut(`/api/templates/${cycleId}/${type}`, data)
}
