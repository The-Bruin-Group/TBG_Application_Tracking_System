import { useState } from 'react'
import { blankApplication } from '../../lib/applicationForm'
import type { Cycle, FormStep } from '../../types'
import { Button, SectionHeading, formatDeadline } from '../ui'
import { ApplicantForm, stepProblem } from './ApplicantForm'
import type { FormValues } from './FormField'

/** The applicant's form with the unsaved changes in it. It can be filled in, and nothing is kept. */
export function FormPreview({
  cycle,
  steps: allSteps,
  startAt,
  questions,
  help,
}: {
  cycle: Cycle
  steps: FormStep[]
  /** Open at the step holding this field. */
  startAt: string | null
} & Pick<FormValues, 'questions' | 'help'>) {
  const steps = allSteps.filter((s) => s.fields.length > 0)
  const [current, setCurrent] = useState(() => Math.max(0, steps.findIndex((s) => startAt && s.fields.includes(startAt))))
  const [phone, setPhone] = useState(false)
  const [form, setForm] = useState(blankApplication)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const values: FormValues = { cycle, questions, help, form, responses }

  const go = (step: number) => {
    setCurrent(step)
    document.querySelector('main')?.scrollTo({ top: 0 })
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-600">
          This is what applicants see. You can fill it in, and nothing is saved.
        </p>
        <div className="flex rounded-lg bg-bruin-100 p-0.5 text-xs font-medium text-slate-700">
          {[false, true].map((p) => (
            <button
              key={String(p)}
              type="button"
              aria-pressed={phone === p}
              onClick={() => setPhone(p)}
              className={`cursor-pointer rounded-md px-3 py-1 ${phone === p ? 'bg-white text-bruin-900 shadow-xs' : ''}`}
            >
              {p ? 'Phone' : 'Laptop'}
            </button>
          ))}
        </div>
      </div>
      <div className={`mx-auto space-y-6 ${phone ? 'max-w-[390px]' : ''}`}>
        <SectionHeading
          title="Submit your application"
          subtitle={`Complete the ${steps.length + 1} steps below by ${formatDeadline(cycle.applications_close_at)} to apply to The Bruin Group.`}
        />
        <ApplicantForm
          steps={steps}
          current={current}
          onStep={go}
          canOpen={() => true}
          done={(i) => stepProblem(steps[i], values) === null}
          values={values}
          onChange={(changes) => setForm((prev) => ({ ...prev, ...changes }))}
          onAnswer={(id, answer) => setResponses((prev) => ({ ...prev, [id]: answer }))}
          onFile={(kind, file) => setForm((prev) => ({ ...prev, [`${kind}_filename`]: file.name }))}
          footer={
            <div className="flex justify-between gap-3 border-t border-slate-100 pt-4">
              <div>
                {current > 0 && <Button variant="secondary" onClick={() => go(current - 1)}>← Back</Button>}
              </div>
              {current < steps.length ? (
                <Button onClick={() => go(current + 1)}>Continue →</Button>
              ) : (
                <Button disabled>Submit Application</Button>
              )}
            </div>
          }
        />
      </div>
    </div>
  )
}
