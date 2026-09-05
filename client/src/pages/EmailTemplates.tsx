import React, { useEffect, useState } from 'react'
import { SectionHeading } from '../components/ui'
import { RichTextEditor } from '../components/RichTextEditor'
import { getEmailTemplates, updateEmailTemplate, type EmailTemplate } from '../api/templates'
import { useCycle } from '../context/CycleContext'

const TEMPLATE_TYPES = [
  { id: 'coffee_chat', label: 'Coffee Chat Invite' },
  { id: 'group_showcase', label: 'Group Showcase + Final Round Invite' },
  { id: 'accepted', label: 'Acceptance' },
  { id: 'rejected', label: 'Rejection' },
  { id: 'team_invite', label: 'Team Invite (Global)' },
]

const VARIABLES = [
  { tag: '{{first_name}}', desc: "Applicant's first name" },
  { tag: '{{last_name}}', desc: "Applicant's last name" },
  { tag: '{{full_name}}', desc: "Applicant's full name" },
  { tag: '{{stage}}', desc: 'Current Stage (e.g. "Coffee Chat")' },
  { tag: '{{status}}', desc: 'Decision Status (e.g. "Accepted")' },
  { tag: '{{cycle_name}}', desc: 'Current Recruitment Cycle' },
  { tag: '{{name}}', desc: 'Team Member Name (Team Invite only)' },
]

// Very basic fallback HTML if the template hasn't been created yet
const DEFAULT_HTML = '<p>Dear {{first_name}},</p><p>We have an update regarding your application.</p><p>Best,</p>'
const DEFAULT_INVITE_HTML = '<p>Welcome {{name}} to The Bruin Group Recruitment Platform.</p><p>We are happy to have you on board. Click on the link below and create your account and you will have access to the system!</p><p><a href="/login?mode=signup">Create your account</a></p>'

export default function EmailTemplates() {
  const { cycle } = useCycle()
  const [templates, setTemplates] = useState<EmailTemplate[]>([])
  const [selectedType, setSelectedType] = useState(TEMPLATE_TYPES[0].id)
  const [subject, setSubject] = useState('')
  const [htmlBody, setHtmlBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  useEffect(() => {
    Promise.all([
      cycle?.id ? getEmailTemplates(cycle.id) : Promise.resolve([]),
      getEmailTemplates('global')
    ]).then(([cycleTpls, globalTpls]) => {
      setTemplates([...cycleTpls, ...globalTpls])
    })
  }, [cycle?.id])

  // When selectedType or templates change, update the editor state
  useEffect(() => {
    const tpl = templates.find(t => t.template_type === selectedType)
    if (tpl) {
      setSubject(tpl.subject)
      setHtmlBody(tpl.html_body)
    } else {
      if (selectedType === 'team_invite') {
        setSubject('Invitation to join The Bruin Group ATS')
        setHtmlBody(DEFAULT_INVITE_HTML)
      } else {
        setSubject('Update regarding your application')
        setHtmlBody(DEFAULT_HTML)
      }
    }
    setNotification(null)
  }, [selectedType, templates])

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setNotification(null)
    
    const isGlobal = selectedType === 'team_invite'
    if (!isGlobal && !cycle?.id) return
    
    const targetCycleId = isGlobal ? 'global' : cycle!.id

    setSaving(true)
    try {
      const updated = await updateEmailTemplate(targetCycleId, selectedType, {
        cycle_id: isGlobal ? undefined : cycle!.id,
        template_type: selectedType,
        subject,
        html_body: htmlBody
      } as any)
      // Update local state
      setTemplates(prev => {
        const idx = prev.findIndex(t => t.template_type === selectedType)
        if (idx >= 0) {
          const next = [...prev]
          next[idx] = updated
          return next
        }
        return [...prev, updated]
      })
      setNotification({ type: 'success', message: 'Template saved successfully!' })
    } catch (err: any) {
      setNotification({ type: 'error', message: `Error saving template: ${err.message}` })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="px-6 py-4">
        <SectionHeading title="Email Templates (Beta)" />
      </div>

      <div className="flex-1 overflow-auto p-4 md:p-6">
        <div className="mx-auto max-w-5xl grid grid-cols-1 md:grid-cols-3 gap-6">
          
          <div className="md:col-span-2 space-y-4">
            {notification && (
              <div
                className={`rounded-xl p-4 text-sm font-medium flex items-center justify-between ${
                  notification.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-red-50 text-red-800 border border-red-200'
                }`}
              >
                <span>{notification.message}</span>
                <button
                  type="button"
                  onClick={() => setNotification(null)}
                  className="text-xs font-semibold ml-3 hover:opacity-75 cursor-pointer underline"
                >
                  Dismiss
                </button>
              </div>
            )}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h2 className="text-lg font-semibold text-slate-900 mb-4">Edit Template</h2>
              
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Template Type
                </label>
                <div className="flex flex-wrap gap-2">
                  {TEMPLATE_TYPES.map(type => (
                    <button
                      key={type.id}
                      onClick={() => setSelectedType(type.id)}
                      className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                        selectedType === type.id
                          ? 'bg-bruin-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {type.label}
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleSave} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Subject Line
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={e => setSubject(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                    placeholder="e.g. Invitation to TBG Coffee Chats"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Email Body
                  </label>
                  {/* We mount a unique editor based on the selectedType so it resets cleanly */}
                  <RichTextEditor 
                    key={selectedType}
                    value={htmlBody} 
                    onChange={setHtmlBody} 
                  />
                  <p className="mt-2 text-xs text-slate-500">
                    The TBG logo and official footer will be automatically appended to the bottom of all emails. Do not include a signature here.
                  </p>
                </div>

                <div className="pt-4 border-t border-slate-100 flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-md bg-bruin-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-bruin-500 disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : 'Save Template'}
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900 mb-3">Variables Cheat Sheet</h3>
              <p className="text-xs text-slate-600 mb-4">
                Type these exactly as shown into your subject or email body. They will be automatically replaced with the applicant's actual details when the email is sent.
              </p>
              
              <ul className="space-y-3">
                {VARIABLES.map(v => (
                  <li key={v.tag} className="text-sm">
                    <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono text-xs font-semibold mr-2 border border-slate-200">
                      {v.tag}
                    </span>
                    <span className="text-slate-600 text-xs">{v.desc}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

        </div>
      </div>
    </div>
  )
}
