import { Button, Tag } from '../ui'

/** Whether applicants can sign up now, and the button that changes it. */
export function SignupToggle({
  kind,
  open,
  showKind = false,
  disabled,
  onToggle,
}: {
  /** What they sign up for, like "Showcase". */
  kind: string
  open: boolean
  /** Say which kind on screen, when there is more than one. */
  showKind?: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-center gap-2.5">
      {showKind && <span className="text-sm font-medium text-slate-900">{kind}</span>}
      <Tag tone={open ? 'good' : 'neutral'}>{open ? 'Sign-up is open' : 'Sign-up is closed'}</Tag>
      <Button variant="secondary" disabled={disabled} aria-label={`${open ? 'Close' : 'Open'} ${kind} sign-up`} onClick={onToggle}>
        {open ? 'Close sign-up' : 'Open sign-up'}
      </Button>
    </div>
  )
}
