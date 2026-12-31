import { inputClass, labelClass } from '../formClasses'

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
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={labelClass}>
        Time (optional)
        <input
          type="datetime-local"
          value={time}
          onChange={(e) => onTimeChange(e.target.value)}
          disabled={disabled}
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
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
