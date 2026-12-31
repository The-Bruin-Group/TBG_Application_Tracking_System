import { Card } from '../ui'
import { SlotPicker, type PickableTime } from './SlotPicker'

/** Everyone without a time yet, each with a list of times to put them in. */
export function UnplacedPeople({
  title,
  verb,
  prompt,
  people,
  slots,
  disabled,
  onPick,
}: {
  title: string
  /** What picking a time does to someone: "Place" or "Book". */
  verb: string
  prompt: string
  people: { application_id: string; full_name: string; email: string }[]
  slots: PickableTime[]
  disabled: boolean
  onPick: (person: { application_id: string; full_name: string }, slotId: string) => void
}) {
  return (
    <Card className="px-7 py-6">
      <h2 className="text-base font-semibold text-slate-900">
        {title} ({people.length})
      </h2>
      <ul className="mt-1.5 divide-y divide-slate-100 text-sm">
        {people.map((person) => (
          <li key={person.application_id} className="flex items-center justify-between gap-3 py-3">
            <span className="min-w-0 wrap-anywhere">
              <span className="block font-semibold text-slate-900">{person.full_name}</span>
              <span className="block truncate text-slate-600">{person.email}</span>
            </span>
            <SlotPicker
              label={`${verb} ${person.full_name}`}
              prompt={prompt}
              slots={slots}
              disabled={disabled}
              onPick={(id) => onPick(person, id)}
              className="w-36 shrink-0"
            />
          </li>
        ))}
      </ul>
    </Card>
  )
}
