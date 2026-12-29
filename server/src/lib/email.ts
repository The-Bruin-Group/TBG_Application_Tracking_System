import { chunks } from '../data/shape'

/** The most emails one Resend batch call takes. */
export const EMAIL_BATCH_SIZE = 100

export interface EmailPayload {
  to: string
  subject: string
  html: string
  text?: string
}

// Global TBG Signature
const TBG_SIGNATURE_HTML = `
<br /><br />
<table cellpadding="0" cellspacing="0" border="0" style="font-family: Arial, sans-serif; color: #1a202c; max-width: 600px; margin-top: 20px;">
  <tr>
    <td style="padding-right: 20px; border-right: 2px solid #2d3748; vertical-align: middle;">
      <h3 style="margin: 0; font-size: 18px; color: #1a202c; font-weight: 700;">The Bruin Group</h3>
      <p style="margin: 4px 0 0 0; font-size: 14px; color: #4a5568;">University of California, Los Angeles</p>
    </td>
    <td style="padding-left: 20px; vertical-align: middle;">
      <p style="margin: 0 0 6px 0; font-size: 14px;">
        <span style="display: inline-block; width: 16px; text-align: center; margin-right: 8px;">✉️</span>
        <a href="mailto:thebruingroup@gmail.com" style="color: #2b6cb0; text-decoration: none;">thebruingroup@gmail.com</a>
      </p>
      <p style="margin: 0; font-size: 14px;">
        <span style="display: inline-block; width: 16px; text-align: center; margin-right: 8px;">🔗</span>
        <a href="https://thebruingroupconsulting.com" style="color: #2b6cb0; text-decoration: none;">thebruingroupconsulting.com</a>
      </p>
    </td>
  </tr>
</table>
`

const FROM_EMAIL = 'The Bruin Group <recruiting@thebruingroup-recruitment.com>' // Must stay on a domain verified in Resend
const REPLY_TO_EMAIL = 'thebruingroup@gmail.com' // The From domain has no inbox, so replies go here

/**
 * HTML entity escaping for user-provided variables interpolated into email bodies.
 */
export function escapeHtml(str: string): string {
  if (!str) return ''
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Replaces {{variable}} in the string with values from context.
 * By default, context values are HTML-escaped for safe inclusion in email markup.
 */
export function interpolate(
  str: string,
  context: Record<string, string>,
  options: { escapeHtml?: boolean } = {}
): string {
  const { escapeHtml: shouldEscape = true } = options
  if (!str) return ''
  return str.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    if (context[key] === undefined) return match
    return shouldEscape ? escapeHtml(context[key]) : context[key]
  })
}

/** The variables a decision email can use. The Emails page lists the same ones. */
export const EMAIL_VARIABLES = ['first_name', 'last_name', 'full_name', 'stage', 'status', 'cycle_name'] as const

/** Anything in double braces that would reach an applicant as typed. */
export function unknownVariables(...texts: (string | null | undefined)[]): string[] {
  const found = texts.flatMap((text) => (text ?? '').match(/\{\{.*?(?:\}\}|$)|\{?\w+\s*\}\}/gm) ?? [])
  const known = (tag: string) => EMAIL_VARIABLES.some((name) => new RegExp(`^\\{\\{\\s*${name}\\s*\\}\\}$`).test(tag))
  return [...new Set(found.filter((tag) => !known(tag)).map((tag) => tag.replace(/<[^>]*>/g, '').slice(0, 60)))]
}

/** The whole HTML body as it is sent: the message, then the TBG signature. */
export const emailHtml = (payload: EmailPayload): string => `
  <div style="font-family: Arial, sans-serif; font-size: 14px; color: #333;">
    ${payload.html}
    ${TBG_SIGNATURE_HTML}
  </div>
`

export async function sendEmail(
  apiKey: string,
  payload: EmailPayload
): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        reply_to: REPLY_TO_EMAIL,
        to: payload.to,
        subject: payload.subject,
        html: emailHtml(payload),
        text: payload.text // Resend can handle fallback from HTML automatically if not provided
      })
    })

    if (!response.ok) {
      const errorData = await response.text()
      return { success: false, error: errorData }
    }

    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
}

/**
 * Sends a batch of emails via Resend Batch API (POST /emails/batch).
 * Automatically formats each message with the official TBG signature and chunks into batches of up to 100.
 */
export async function sendEmailBatch(
  apiKey: string,
  payloads: EmailPayload[]
): Promise<{ success: boolean; data?: any[]; error?: string }> {
  if (payloads.length === 0) return { success: true, data: [] }
  try {
    const allResults: any[] = []

    for (const chunk of chunks(payloads, EMAIL_BATCH_SIZE)) {
      const formattedChunk = chunk.map((payload) => ({
        from: FROM_EMAIL,
        reply_to: REPLY_TO_EMAIL,
        to: payload.to,
        subject: payload.subject,
        html: emailHtml(payload),
        text: payload.text,
      }))

      const response = await fetch('https://api.resend.com/emails/batch', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(formattedChunk),
      })

      if (!response.ok) {
        const errorData = await response.text()
        return { success: false, error: errorData }
      }

      const resJson = (await response.json()) as { data?: any[] }
      if (resJson && Array.isArray(resJson.data)) {
        allResults.push(...resJson.data)
      }
    }

    return { success: true, data: allResults }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
}
