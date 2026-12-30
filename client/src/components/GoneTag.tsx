/**
 * Marks someone who is out but still on a session or interview. Staff screens only.
 * Rejected applicants keep theirs, unaware, until the Decision round. Someone who
 * withdraws after it has started stays on it as a record, and no longer counts.
 */
export function GoneTag({ gone }: { gone: 'rejected' | 'withdrawn' }) {
  const rejected = gone === 'rejected'
  return (
    <span
      className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold ${rejected ? 'bg-danger-bg text-danger-fg' : 'bg-slate-100 text-slate-600'}`}
      title={rejected ? 'They don’t know yet, so they keep this time' : undefined}
    >
      {rejected ? 'Rejected' : 'Withdrawn'}
    </span>
  )
}
