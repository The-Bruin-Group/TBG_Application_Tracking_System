/** Marks the selected word-cloud term's surface forms within a note. */
export function HighlightedText({ text, terms }: { text: string; terms: string[] | null }) {
  if (!terms || terms.length === 0 || !text) return <>{text}</>
  // Match any surface form; longest first so phrases win over their component words.
  const lookup = new Set(terms.map((t) => t.toLowerCase()))
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const regex = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(regex)
  return (
    <>
      {parts.map((part, i) =>
        lookup.has(part.toLowerCase()) ? (
          <mark key={i} className="bg-gold-200 text-gold-900 font-semibold px-0.5 rounded">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}
