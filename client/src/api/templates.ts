import { apiGet, apiPut } from '../lib/api'

export interface EmailTemplate {
  id?: string
  cycle_id: string
  template_type: string
  subject: string
  html_body: string
  text_body?: string
  updated_at?: string
}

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
