/**
 * Interview times are always entered and shown in Los Angeles time, whatever
 * the device is set to: that is where the interviews are.
 */
const ZONE = 'America/Los_Angeles'

/** How long before an interview its applicant can still change it. The database decides. */
export const CHANGE_NOTICE_MS = 24 * 60 * 60_000

const wallClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** `YYYY-MM-DD` and `HH:mm` in Los Angeles as an ISO time, or null if there is no such time. */
export function fromCampusTime(date: string, time: string): string | null {
  for (const offset of ['-07:00', '-08:00']) {
    const at = new Date(`${date}T${time}:00${offset}`)
    if (!Number.isNaN(at.getTime()) && wallClock.format(at) === `${date}, ${time}`) return at.toISOString()
  }
  return null
}

/** Back-to-back starts that each finish by `end`. */
export function interviewStarts(date: string, start: string, end: string, minutes: number): string[] {
  const from = fromCampusTime(date, start)
  const until = fromCampusTime(date, end)
  if (!from || !until || minutes < 1) return []
  const starts: string[] = []
  for (let at = Date.parse(from); at + minutes * 60_000 <= Date.parse(until); at += minutes * 60_000) {
    starts.push(new Date(at).toISOString())
  }
  return starts
}

export function interviewDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { timeZone: ZONE, weekday: 'long', month: 'long', day: 'numeric' })
}

/** "2:00 – 2:30 PM" */
export function interviewTimeRange(iso: string, minutes: number): string {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' })
  return format.formatRange(new Date(iso), new Date(Date.parse(iso) + minutes * 60_000))
}

/** "Thu, Dec 31, 2:45 PM", where there is little room. */
export function interviewShortTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: ZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Slots under the day they fall on, in the order given. */
export function byInterviewDay<T extends { starts_at: string }>(slots: T[]): [string, T[]][] {
  const days = new Map<string, T[]>()
  for (const slot of slots) {
    const day = interviewDay(slot.starts_at)
    days.set(day, [...(days.get(day) ?? []), slot])
  }
  return [...days]
}

/** "Needs 2" below the fewest, then "Room for 1", then "Full". */
export function interviewerNeed(count: number, min: number, max: number): { text: string; short: boolean } {
  if (count < min) return { text: `Needs ${min - count}`, short: true }
  return { text: count < max ? `Room for ${max - count}` : 'Full', short: false }
}

interface Timed {
  starts_at: string
  minutes: number
}

const endOf = (t: Timed) => Date.parse(t.starts_at) + t.minutes * 60_000

export function interviewsOverlap(a: Timed, b: Timed): boolean {
  return Date.parse(a.starts_at) < endOf(b) && Date.parse(b.starts_at) < endOf(a)
}

/** Move the people someone is interviewing to the front, in the order given. */
export function ownInterviewsFirst<T extends { app: { id: string } }>(rows: T[], ownIds: string[]): T[] {
  const place = new Map(ownIds.map((id, i) => [id, i]))
  const at = (row: T) => place.get(row.app.id) ?? ownIds.length
  return [...rows].sort((a, b) => at(a) - at(b))
}
