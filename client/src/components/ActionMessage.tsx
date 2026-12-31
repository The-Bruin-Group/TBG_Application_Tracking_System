/** What the last action did. Stays in view, since the person acted on can be far down the page. */
export function ActionMessage({ text, failed }: { text: string; failed: boolean }) {
  return (
    <p
      role={failed ? 'alert' : 'status'}
      className={`sticky top-0 z-10 rounded-xl px-5 py-3 text-sm shadow-md ${failed ? 'bg-danger-bg text-danger-fg' : 'bg-card text-slate-900'}`}
    >
      {text}
    </p>
  )
}
