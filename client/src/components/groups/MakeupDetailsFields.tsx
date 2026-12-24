/** The time and place inputs shared by adding and editing a make-up group. */
export function MakeupDetailsFields({
  time,
  onTimeChange,
  location,
  onLocationChange,
  disabled,
}: {
  time: string
  onTimeChange: (value: string) => void
  location: string
  onLocationChange: (value: string) => void
  disabled: boolean
}) {
  const inputClass =
    'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800'
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs font-medium text-slate-600">
        Time (optional)
        <input
          type="datetime-local"
          value={time}
          onChange={(e) => onTimeChange(e.target.value)}
          disabled={disabled}
          className={inputClass}
        />
      </label>
      <label className="text-xs font-medium text-slate-600">
        Place (optional)
        <input
          type="text"
          value={location}
          onChange={(e) => onLocationChange(e.target.value)}
          maxLength={200}
          disabled={disabled}
          className={inputClass}
        />
      </label>
    </div>
  )
}
