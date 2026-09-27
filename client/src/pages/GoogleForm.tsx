import { useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import { getWebhookConfig, rotateWebhookSecret, getDriveStatus } from '../api/webhook'
import { Button, Card, SectionHeading, Spinner, EmptyState } from '../components/ui'
import { CheckIcon, ClipboardIcon } from '../components/icons'
import { ImportApplicationsModal } from '../components/google-form/ImportApplicationsModal'

const WEBHOOK_PATH = '/api/webhooks/google-form'

/**
 * The Apps Script the admin pastes into their Form. The URL is safe to embed,
 * but the secret is NOT — the script reads it from a Script Property instead, so
 * the pasted code carries no credential and the secret lives only in the Form's
 * project settings.
 */
function appsScript(webhookUrl: string): string {
  return `// Bruin Group ATS — Google Form sync
// Paste into your Form's Apps Script (Extensions -> Apps Script), then add an
// installable trigger: onFormSubmit, source "From form", event "On form submit".
//
// The secret is NOT stored in this code. Add it as a Script Property named
// WEBHOOK_SECRET (Project Settings -> Script Properties) — see the setup steps.

const WEBHOOK_URL = '${webhookUrl}';

function onFormSubmit(e) {
  const secret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
  if (!secret) {
    throw new Error('Missing WEBHOOK_SECRET Script Property — see the ATS Google Form page.');
  }

  const payload = {};
  e.response.getItemResponses().forEach(function (item) {
    const question = item.getItem();
    const title = question.getTitle();
    const answer = item.getResponse();

    if (question.getType() === FormApp.ItemType.FILE_UPLOAD) {
      // A File upload question answers with an array of Drive file IDs. Send the
      // first under a 'file:' prefix so the ATS can tell a Drive file it can
      // download from a link somebody pasted into a text question.
      if (answer && answer.length > 0) {
        payload['file:' + title] = answer[0];
      }
      return;
    }

    // Checkbox and grid questions answer with arrays too. Flatten them — the
    // ATS matches on text and ignores anything that is not a string, so an
    // array would be dropped silently.
    payload[title] = Array.isArray(answer) ? answer.join(', ') : answer;
  });

  const response = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-webhook-secret': secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });

  // muteHttpExceptions stops UrlFetchApp throwing on a 4xx/5xx so the ATS's own
  // message can be read out of the body. Nothing checked the result before, and
  // a rejected submission was therefore invisible at both ends: the applicant
  // saw the normal Google confirmation, and the application never arrived.
  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    const detail = 'ATS sync failed (HTTP ' + code + '): ' + response.getContentText().slice(0, 800);
    console.error(detail);
    // Throwing is what reaches a human. An installable trigger emails the
    // script's owner on an unhandled exception, so this needs no extra
    // authorization scope; the message above is also kept in Executions.
    throw new Error(detail);
  }

  // A 200 can still carry warnings: the application WAS recorded, but something
  // in it could not be read -- most often a GPA that was blank or not a number,
  // which is stored as "not reported" rather than guessed at. Deliberately NOT
  // thrown: throwing would email you about an application that synced fine, and
  // the follow-up belongs in the ATS, not in the form.
  try {
    const body = JSON.parse(response.getContentText());
    if (body && body.warnings && body.warnings.length) {
      body.warnings.forEach(function (w) { console.warn('ATS sync warning: ' + w); });
    }
  } catch (err) {
    // A 200 that isn't JSON is not worth failing a good submission over.
  }
}`
}

/** A small copy-to-clipboard button that briefly confirms. */
function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          /* clipboard blocked — the value is on screen to copy manually */
        }
      }}
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <ClipboardIcon className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : label}
    </Button>
  )
}

/**
 * Live check that the Google credential still works.
 *
 * Worth its own row on this page because the failure is invisible: nothing on
 * the form breaks, submissions keep arriving, and only the file imports stop.
 * Without this the first symptom is a reviewer opening an empty resume.
 */
function DriveStatusRow() {
  const { data, loading, error, refetch } = useAsync(() => getDriveStatus(), [])

  const tone = loading
    ? 'text-slate-500'
    : data?.ok
      ? 'text-emerald-700'
      : 'text-danger'

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3.5 border border-slate-200/80">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              loading ? 'bg-slate-400' : data?.ok ? 'bg-emerald-500' : 'bg-rose-500'
            }`}
          />
          <p className={`text-sm font-semibold ${tone}`}>
            {loading
              ? 'Checking Google connection…'
              : data?.ok
                ? 'Google Drive API Connected'
                : 'Google Drive Not Connected'}
          </p>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {loading
            ? 'Testing background service account access…'
            : data?.ok
              ? `Uploaded resumes & headshots will be automatically downloaded${data.account ? ` via ${data.account}` : ''}.`
              : (data?.error ?? error ?? 'Resume and headshot background imports are currently halted.')}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={refetch} disabled={loading}>
        Re-check
      </Button>
    </div>
  )
}

export default function GoogleForm() {
  const { activeCycle } = useCycle()
  const cycleId = activeCycle?.id
  const {
    data: config,
    loading,
    error,
    refetch,
  } = useAsync(() => (cycleId ? getWebhookConfig(cycleId) : Promise.reject(new Error('no cycle'))), [cycleId])

  const [revealed, setRevealed] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [rotateError, setRotateError] = useState<string | null>(null)
  const [importModalOpen, setImportModalOpen] = useState(false)

  const webhookUrl = `${window.location.origin}${WEBHOOK_PATH}`

  if (!activeCycle) {
    return (
      <Card className="p-6">
        <EmptyState
          title="No active cycle"
          hint="Activate a cycle first — form submissions always sync into the live cycle."
        />
      </Card>
    )
  }

  if (loading) {
    return (
      <Card className="p-6">
        <Spinner label="Loading sync settings" />
      </Card>
    )
  }

  if (error || !config) {
    return (
      <Card className="p-6">
        <EmptyState title="Couldn't load sync settings" hint={error ?? undefined} />
      </Card>
    )
  }

  async function rotate() {
    if (!cycleId) return
    if (
      !window.confirm(
        'Generate a new secret? The current one stops working immediately — you must update the Apps Script with the new value or submissions will be rejected.',
      )
    )
      return
    setRotating(true)
    setRotateError(null)
    try {
      await rotateWebhookSecret(cycleId)
      setRevealed(true)
      refetch()
    } catch (e) {
      setRotateError(e instanceof Error ? e.message : 'Could not rotate the secret.')
    } finally {
      setRotating(false)
    }
  }

  const secret = config.webhook_secret
  const maskedSecret = revealed ? secret : '•'.repeat(32)

  return (
    <div className="space-y-6">
      {/* Top Page Header */}
      <SectionHeading
        title="Google Form Sync"
        subtitle={`Real-time application ingestion for ${config.cycle_name}`}
        action={
          <Button variant="secondary" onClick={() => setImportModalOpen(true)}>
            Import from Spreadsheet
          </Button>
        }
      />

      {/* 1. Connection Credentials & Drive Health */}
      <Card className="p-6 space-y-5">
        <div>
          <h3 className="font-display text-lg font-semibold text-slate-900">
            Live Connection & Credentials
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            These credentials authenticate submissions from your Google Form into this recruitment cycle.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {/* Webhook URL */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Webhook URL
            </label>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 ring-1 ring-inset ring-slate-200">
                {webhookUrl}
              </code>
              <CopyButton text={webhookUrl} />
            </div>
            <p className="text-[11px] text-slate-400">
              Pre-populated in the Apps Script below.
            </p>
          </div>

          {/* Webhook Secret */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Webhook Secret
            </label>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 ring-1 ring-inset ring-slate-200">
                {maskedSecret}
              </code>
              <Button variant="secondary" size="sm" onClick={() => setRevealed((v) => !v)}>
                {revealed ? 'Hide' : 'Reveal'}
              </Button>
              <CopyButton text={secret} />
              <Button variant="secondary" size="sm" onClick={rotate} disabled={rotating}>
                {rotating ? 'Rotating…' : 'Rotate'}
              </Button>
            </div>
            <p className="text-[11px] text-slate-400">
              Used in Step 3 as the <code className="font-semibold text-slate-600">WEBHOOK_SECRET</code> Script Property.
            </p>
            {rotateError && <p className="text-xs text-danger">{rotateError}</p>}
          </div>
        </div>

        {/* Google Drive Status */}
        <div className="pt-2 border-t border-slate-100">
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Google Drive Ingestion Service
          </label>
          <DriveStatusRow />
        </div>
      </Card>

      {/* 2. Step-by-Step Setup Guide */}
      <Card className="p-6 space-y-8">
        <div>
          <h3 className="font-display text-lg font-semibold text-slate-900">
            Google Form Setup Guide
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Follow these 5 steps in order to connect your Google Form for real-time application syncing.
          </p>
        </div>

        <div className="space-y-8">
          {/* STEP 1: FORM QUESTIONS */}
          <div className="space-y-5 pb-8 border-b border-slate-200/75">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-800 text-xs font-bold text-white shadow-2xs">
                1
              </span>
              <h4 className="text-base font-semibold text-slate-900">
                Configure Questions in Google Form
              </h4>
            </div>

            <p className="text-sm text-slate-600 pl-10">
              Create your questions in Google Forms. The ATS matches question titles automatically by keyword:
            </p>

            <div className="ml-10 space-y-6">
              {/* Part A: Core Applicant Questions */}
              <div className="space-y-3">
                <h5 className="text-sm font-semibold text-slate-900">
                  A. Core Applicant Questions
                </h5>
                <ul className="space-y-2 text-xs text-slate-700 list-disc pl-5">
                  <li>
                    <strong className="font-semibold text-slate-900">Email Address</strong>{' '}
                    <span className="font-semibold text-rose-600">(Required)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">email</code>.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">UCLA UID (9 Digits)</strong>{' '}
                    <span className="font-semibold text-rose-600">(Required)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">ucla id</code>,{' '}
                    <code className="font-mono text-slate-900">uid</code>, or{' '}
                    <code className="font-mono text-slate-900">student id</code>.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">First / Last Name</strong>{' '}
                    <span className="font-medium text-slate-500">(Recommended)</span> — Two separate questions,
                    titled with{' '}
                    <code className="font-mono text-slate-900">first name</code> and{' '}
                    <code className="font-mono text-slate-900">last name</code>. A single "Full Name" question
                    matches neither, and the applicant is filed under their email prefix instead.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">Major</strong>{' '}
                    <span className="font-medium text-slate-500">(Recommended)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">major</code>. Please make it a drop down of all valid UCLA majors.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">GPA</strong>{' '}
                    <span className="font-medium text-slate-500">(Recommended)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">gpa</code> or{' '}
                    <code className="font-mono text-slate-900">grade point</code>, and the answer should be a number
                    between 0 and 4.30. Where you can, set the question's Response validation to{' '}
                    <strong className="font-semibold text-slate-900">Number → Between 0 and 4.3</strong> so a typo is
                    caught before the applicant submits. An answer the ATS cannot read — blank, "n/a", or a
                    percentage — no longer rejects the submission: the application is recorded with the GPA marked{' '}
                    <strong className="font-semibold text-slate-900">not reported</strong>, and the reason is logged
                    to the Apps Script Executions page. Leave this question optional so an applicant with no GPA to
                    report can still submit.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">Graduation Year</strong>{' '}
                    <span className="font-medium text-slate-500">(Recommended)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">grad year</code>,{' '}
                    <code className="font-mono text-slate-900">graduation</code>, or{' '}
                    <code className="font-mono text-slate-900">class of</code>. Standing is worked out from this and
                    the cycle's own season, so a separate{' '}
                    <code className="font-mono text-slate-900">standing</code> question is optional.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">How They Heard About TBG</strong>{' '}
                    <span className="font-medium text-slate-500">(Optional)</span> — Question title must contain{' '}
                    <code className="font-mono text-slate-900">hear about</code>. Answers are sorted into EAF, TBG
                    event, social media, word of mouth, or other; anything unrecognised — including a free-text
                    "Other" — is filed as other.
                  </li>
                </ul>
              </div>

              {/* Part B: Document Upload Questions */}
              <div className="space-y-3">
                <h5 className="text-sm font-semibold text-slate-900">
                  B. Document Upload Questions (Native "File upload" Type Only)
                </h5>
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 bg-white">
                  <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50/75 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Document Question</th>
                        <th className="py-2.5 px-4">Required Type</th>
                        <th className="py-2.5 px-4">Allowed Format</th>
                        <th className="py-2.5 px-4">Max Size</th>
                        <th className="py-2.5 px-4">Keyword Match</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
                      <tr>
                        <td className="py-3 px-4 font-semibold text-slate-900">Standard Resume</td>
                        <td className="py-3 px-4"><span className="rounded-md bg-blue-50 px-2 py-0.5 font-medium text-blue-700">File upload</span></td>
                        <td className="py-3 px-4 font-medium text-slate-800">PDF only (1 file)</td>
                        <td className="py-3 px-4 font-mono text-slate-600">10 MB</td>
                        <td className="py-3 px-4"><code className="font-mono text-slate-700">resume</code></td>
                      </tr>
                      <tr>
                        <td className="py-3 px-4 font-semibold text-slate-900">Name-Blocked Resume</td>
                        <td className="py-3 px-4"><span className="rounded-md bg-blue-50 px-2 py-0.5 font-medium text-blue-700">File upload</span></td>
                        <td className="py-3 px-4 font-medium text-slate-800">PDF only (1 file)</td>
                        <td className="py-3 px-4 font-mono text-slate-600">10 MB</td>
                        <td className="py-3 px-4"><code className="font-mono text-slate-700">blind</code>, <code className="font-mono text-slate-700">redacted</code>, or <code className="font-mono text-slate-700">name-blocked</code></td>
                      </tr>
                      <tr>
                        <td className="py-3 px-4 font-semibold text-slate-900">Headshot (Optional)</td>
                        <td className="py-3 px-4"><span className="rounded-md bg-blue-50 px-2 py-0.5 font-medium text-blue-700">File upload</span></td>
                        <td className="py-3 px-4 font-medium text-slate-800">JPG or PNG (1 file)</td>
                        <td className="py-3 px-4 font-mono text-slate-600">10 MB</td>
                        <td className="py-3 px-4"><code className="font-mono text-slate-700">headshot</code> or <code className="font-mono text-slate-700">photo</code></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Part C: Important Requirements */}
              <div className="space-y-3">
                <h5 className="text-sm font-semibold text-slate-900">
                  C. Important Requirements
                </h5>
                <ul className="list-disc pl-5 space-y-2 text-xs text-slate-700">
                  <li>
                    <strong className="font-semibold text-slate-900">Use Native "File upload" Type Only:</strong> Do not use short-answer link fields. The native File upload question provides the Google Drive file ID necessary for the ATS service account to download the file directly.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">10 MB Storage Limit:</strong> Keep the file size limit set to 10 MB in Google Forms. Files larger than 10 MB cannot be stored by the ATS.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">Image Restrictions (No iPhone HEIC):</strong> Restrict the headshot question to images (JPG/PNG). Photos taken on an iPhone are HEIC by default and will fail import; instruct applicants to convert HEIC to JPG/PNG.
                  </li>
                  <li>
                    <strong className="font-semibold text-slate-900">Background Processing:</strong> Uploaded documents are transferred in the background. Reviewers will see "Still importing" until files finish copying.
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* STEP 2: APPS SCRIPT */}
          <div className="space-y-4 pb-8 border-b border-slate-200/75">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-800 text-xs font-bold text-white shadow-2xs">
                2
              </span>
              <h4 className="text-base font-semibold text-slate-900">
                Install Apps Script in Google Form
              </h4>
            </div>

            <ol className="list-decimal space-y-1.5 pl-14 text-sm text-slate-700 marker:font-semibold marker:text-slate-400">
              <li>In your Google Form, click <strong>Extensions → Apps Script</strong>.</li>
              <li>Delete any existing template code in the editor (<code>Code.gs</code>).</li>
              <li>Copy and paste the script below, then click <strong>Save</strong> (💾).</li>
            </ol>

            <div className="ml-10 rounded-2xl border border-slate-200 bg-slate-900 overflow-hidden shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-medium text-slate-300">Code.gs</span>
                  <span className="text-[11px] text-slate-500">(pre-configured with your cycle webhook URL)</span>
                </div>
                <CopyButton text={appsScript(webhookUrl)} label="Copy Script" />
              </div>
              <pre className="overflow-x-auto p-4 text-xs font-mono leading-relaxed text-slate-200">
                <code>{appsScript(webhookUrl)}</code>
              </pre>
            </div>
            <p className="ml-10 text-xs text-slate-500">
              Notice: The script contains no credentials or sensitive tokens. It securely retrieves the secret from Script Properties in Step 3.
            </p>
          </div>

          {/* STEP 3: SCRIPT PROPERTIES */}
          <div className="space-y-4 pb-8 border-b border-slate-200/75">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-800 text-xs font-bold text-white shadow-2xs">
                3
              </span>
              <h4 className="text-base font-semibold text-slate-900">
                Save Webhook Secret as a Script Property
              </h4>
            </div>

            <ol className="list-decimal space-y-2 pl-14 text-sm text-slate-700 marker:font-semibold marker:text-slate-400">
              <li>
                In the Apps Script editor left sidebar, click <strong>Project Settings</strong> (⚙️ gear icon).
              </li>
              <li>
                Scroll down to the <strong>Script Properties</strong> section and click <strong>Add script property</strong>.
              </li>
              <li>
                Set the property name to <code className="font-mono font-semibold text-slate-900">WEBHOOK_SECRET</code>.
              </li>
              <li>
                Set the property value by copying the <strong>Webhook Secret</strong> from the <em>Live Connection &amp; Credentials</em> card at the top of this page.
              </li>
              <li>
                Click <strong>Save script properties</strong>.
              </li>
            </ol>
            <p className="ml-10 text-xs text-slate-500">
              Note: Whenever you rotate the webhook secret at the top of this page, be sure to update this Script Property in your Google Form project settings.
            </p>
          </div>

          {/* STEP 4: TRIGGER */}
          <div className="space-y-4 pb-8 border-b border-slate-200/75">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-800 text-xs font-bold text-white shadow-2xs">
                4
              </span>
              <h4 className="text-base font-semibold text-slate-900">
                Create the Form Submit Trigger
              </h4>
            </div>

            <ol className="list-decimal space-y-2 pl-14 text-sm text-slate-700 marker:font-semibold marker:text-slate-400">
              <li>In the Apps Script left sidebar, click <strong>Triggers</strong> (🕒 clock icon).</li>
              <li>Click <strong>+ Add Trigger</strong> (in the bottom right corner).</li>
              <li>
                Configure the trigger fields exactly as follows:
                <ul className="mt-2 space-y-1.5 pl-4 text-xs text-slate-700 list-disc">
                  <li>
                    <span className="text-slate-600">Choose which function to run:</span>{' '}
                    <code className="font-mono font-bold text-slate-900">onFormSubmit</code>
                  </li>
                  <li>
                    <span className="text-slate-600">Select event source:</span>{' '}
                    <strong className="font-semibold text-slate-900">From form</strong>
                  </li>
                  <li>
                    <span className="text-slate-600">Select event type:</span>{' '}
                    <strong className="font-semibold text-slate-900">On form submit</strong>
                  </li>
                </ul>
              </li>
              <li>
                Click <strong>Save</strong>. If Google displays an authorization prompt ("Choose an account" / "Google hasn't verified this app"), click <strong>Advanced → Go to (script name) → Allow</strong>.
              </li>
            </ol>
          </div>

          {/* STEP 5: VERIFY */}
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-800 text-xs font-bold text-white shadow-2xs">
                5
              </span>
              <h4 className="text-base font-semibold text-slate-900">
                Verify &amp; Test Live Sync
              </h4>
            </div>

            <div className="ml-10 space-y-2 text-sm text-slate-700">
              <p>
                Submit a test response through your live Google Form using a test applicant (ensure the UCLA UID has 9 digits and test files are uploaded).
              </p>
              <ul className="list-disc pl-4 space-y-1 text-xs text-slate-600">
                <li>The candidate will appear immediately on the <strong>Applicants</strong> page.</li>
                <li>The resume and headshot will be queued for background download via Google Drive.</li>
                <li>Once verified, your Google Form is ready for live candidate submissions!</li>
              </ul>
            </div>
          </div>
        </div>
      </Card>

      {/* 3. Bottom Card: Alternative CSV / Spreadsheet Import */}
      <Card className="p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h3 className="font-display text-lg font-semibold text-slate-900">
              Alternative: Import from a Spreadsheet or Past Form
            </h3>
            <p className="text-sm text-slate-600">
              Already have responses collected in Google Sheets or a past application cycle? Import them directly via CSV. Columns are matched automatically and files are pulled from Drive.
            </p>
          </div>
          <Button variant="primary" onClick={() => setImportModalOpen(true)}>
            Import CSV
          </Button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 text-xs text-slate-500 border-t border-slate-100">
          <div><strong className="font-semibold text-slate-700">Required:</strong> 9-digit UID, email, resume Drive links</div>
          <div><strong className="font-semibold text-slate-700">Documents:</strong> Downloaded in background from Drive</div>
          <div><strong className="font-semibold text-slate-700">Duplicates:</strong> Option to skip or overwrite existing</div>
        </div>
      </Card>

      {cycleId && (
        <ImportApplicationsModal
          isOpen={importModalOpen}
          onClose={() => setImportModalOpen(false)}
          cycleId={cycleId}
          cycleName={config.cycle_name}
        />
      )}
    </div>
  )
}
