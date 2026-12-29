/**
 * Marks a rejected applicant who still holds a session or interview. They keep
 * it, unaware, until the Decision round, so staff need to know not to expect a
 * place in a group for them. Staff screens only.
 */
export function RejectedTag() {
  return (
    <span className="ml-2 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg" title="They don’t know yet, so they keep this time">
      Rejected
    </span>
  )
}
