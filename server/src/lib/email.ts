import type { ApplicationStatus, Stage } from '../types'

interface TemplateData {
  status: ApplicationStatus
  stage: Stage
}

interface EmailPayload {
  to: string
  subject: string
  html: string
  text: string
}

const FROM_EMAIL = 'The Bruin Group <recruiting@thebruingroup.org>' // Replace when domain is verified

export function getEmailContent(data: TemplateData): { subject: string; html: string; text: string } | null {
  const { status, stage } = data

  if (status === 'rejected') {
    return {
      subject: 'Update on your application to The Bruin Group',
      text: `Dear Applicant,

The team at The Bruin Group would like to express our gratitude for your interest in our organization. We have thoroughly reviewed your application and were genuinely impressed by your background and experiences. However, after careful deliberation, we regret to inform you that we will not be proceeding with your application at this time.

While we are unable to move forward with your application this quarter, we do not want this to reflect negatively on you, and it was a truly tough decision to make with so many highly qualified candidates.

We sincerely appreciate your interest and consideration, and encourage you to apply during our next cycle!

Regards,
The Bruin Group

University of California, Los Angeles
thebruingroup@gmail.com
thebruingroupconsulting.com`,
      html: `<div>
        <p>Dear Applicant,</p>
        <p>The team at The Bruin Group would like to express our gratitude for your interest in our organization. We have thoroughly reviewed your application and were genuinely impressed by your background and experiences. However, after careful deliberation, we regret to inform you that we will not be proceeding with your application at this time.</p>
        <p>While we are unable to move forward with your application this quarter, we do not want this to reflect negatively on you, and it was a truly tough decision to make with so many highly qualified candidates.</p>
        <p>We sincerely appreciate your interest and consideration, and encourage you to apply during our next cycle!</p>
        <br />
        <p>Regards,<br/><strong>The Bruin Group</strong></p>
        <p style="font-size: 12px; color: #555;">University of California, Los Angeles<br/>thebruingroup@gmail.com<br/>thebruingroupconsulting.com</p>
      </div>`
    }
  }

  if (status === 'accepted') {
    return {
      subject: 'Congratulations from The Bruin Group!',
      text: `Dear Applicant,

Congratulations! We are thrilled to invite you to join The Bruin Group. After getting to know you throughout the recruitment process, we were incredibly impressed by your skills, experience, and the unique perspective you bring.

We will be reaching out soon with more details regarding onboarding and next steps. 

Welcome to the team! We are so excited to have you on board.

Best,
The Bruin Group

University of California, Los Angeles
thebruingroup@gmail.com
thebruingroupconsulting.com`,
      html: `<div>
        <p>Dear Applicant,</p>
        <p>Congratulations! We are thrilled to invite you to join The Bruin Group. After getting to know you throughout the recruitment process, we were incredibly impressed by your skills, experience, and the unique perspective you bring.</p>
        <p>We will be reaching out soon with more details regarding onboarding and next steps.</p>
        <p>Welcome to the team! We are so excited to have you on board.</p>
        <br />
        <p>Best,<br/><strong>The Bruin Group</strong></p>
        <p style="font-size: 12px; color: #555;">University of California, Los Angeles<br/>thebruingroup@gmail.com<br/>thebruingroupconsulting.com</p>
      </div>`
    }
  }

  if (status === 'advanced' || status === 'in_progress' || status === 'decision') {
    if (stage === 'coffee_chat') {
      return {
        subject: 'Invitation to TBG Coffee Chats',
        text: `Dear Applicant,

Congratulations! After careful consideration of your application, we would like to extend you an invitation to TBG Coffee Chats.

We look forward to learning more about you and your interests! No need for any preparation for our coffee chats—just be your authentic self!

Please check your email shortly for more details regarding scheduling, time, and location. If you have any questions or concerns, please email us at thebruingroup@gmail.com.

We look forward to talking to you soon!

Best,
The Bruin Group

University of California, Los Angeles
thebruingroup@gmail.com
thebruingroupconsulting.com`,
        html: `<div>
          <p>Dear Applicant,</p>
          <p>Congratulations! After careful consideration of your application, we would like to extend you an invitation to <strong>TBG Coffee Chats</strong>.</p>
          <p>We look forward to learning more about you and your interests! No need for any preparation for our coffee chats—just be your authentic self!</p>
          <p>Please check your email shortly for more details regarding scheduling, time, and location. If you have any questions or concerns, please email us at <a href="mailto:thebruingroup@gmail.com">thebruingroup@gmail.com</a>.</p>
          <p>We look forward to talking to you soon!</p>
          <br />
          <p>Best,<br/><strong>The Bruin Group</strong></p>
          <p style="font-size: 12px; color: #555;">University of California, Los Angeles<br/>thebruingroup@gmail.com<br/>thebruingroupconsulting.com</p>
        </div>`
      }
    }

    if (stage === 'group_showcase' || stage === 'final_round') {
      return {
        subject: 'Invitation to TBG Final Round Interviews',
        text: `Hello,

Congratulations! We had a great time getting to know you during coffee chats, and we would like to invite you to our Final Round Interviews.

Please check your email shortly for sign-up links for the Group Showcase and Individual Interviews, as well as details on location, time, and preparation resources.

If you have any questions or concerns, please don't hesitate to contact us via email. Best of luck, and we look forward to seeing you soon!

Best,
The Bruin Group

University of California, Los Angeles
thebruingroup@gmail.com
thebruingroupconsulting.com`,
        html: `<div>
          <p>Hello,</p>
          <p>Congratulations! We had a great time getting to know you during coffee chats, and <strong>we would like to invite you to our Final Round Interviews</strong>.</p>
          <p>Please check your email shortly for sign-up links for the Group Showcase and Individual Interviews, as well as details on location, time, and preparation resources.</p>
          <p>If you have any questions or concerns, please don't hesitate to contact us via email. Best of luck, and we look forward to seeing you soon!</p>
          <br />
          <p>Best,<br/><strong>The Bruin Group</strong></p>
          <p style="font-size: 12px; color: #555;">University of California, Los Angeles<br/>thebruingroup@gmail.com<br/>thebruingroupconsulting.com</p>
        </div>`
      }
    }
  }

  return null
}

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
        to: payload.to,
        subject: payload.subject,
        html: payload.html,
        text: payload.text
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
