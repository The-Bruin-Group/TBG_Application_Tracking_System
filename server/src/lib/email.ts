interface EmailPayload {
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

const FROM_EMAIL = 'The Bruin Group <recruiting@thebruingroup.org>' // Replace when domain is verified

/**
 * Replaces {{variable}} in the string with values from context.
 */
export function interpolate(str: string, context: Record<string, string>): string {
  if (!str) return ''
  return str.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    return context[key] !== undefined ? context[key] : match
  })
}

export async function sendEmail(
  apiKey: string,
  payload: EmailPayload
): Promise<{ success: boolean; error?: string }> {
  try {
    const finalHtml = `
      <div style="font-family: Arial, sans-serif; font-size: 14px; color: #333;">
        ${payload.html}
        ${TBG_SIGNATURE_HTML}
      </div>
    `

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: payload.to,
        subject: payload.subject,
        html: finalHtml,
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
