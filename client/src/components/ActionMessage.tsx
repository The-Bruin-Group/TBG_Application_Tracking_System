/** What the last action did. Stays in view, since the person acted on can be far down the page. */
export function ActionMessage({ text, failed }: { text: string; failed: boolean }) {
  return (
    <p
      role={failed ? 'alert' : 'status'}
      className={`sticky top-0 z-10 rounded-xl border px-5 py-3 text-sm shadow-sm ${failed ? 'border-danger/30 bg-danger-bg text-danger-fg' : 'border-slate-200 bg-white text-slate-700'}`}
    >
      {text}
    </p>
  )
}
