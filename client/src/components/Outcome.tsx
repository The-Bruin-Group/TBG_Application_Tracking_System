import type { Application } from '../types'
import { outcomeIn, type RosterTab } from '../lib/rosterView'
import { StatusBadge, Tag } from './ui'

/** What was decided about someone in one round, or nothing if nothing was. Admins only. */
export default function Outcome({ app, tab }: { app: Application; tab: RosterTab }) {
  const outcome = outcomeIn(app, tab)
  if (!outcome) return null
  return outcome === 'advanced' ? <Tag tone="good">Advanced</Tag> : <StatusBadge status={outcome} />
}
