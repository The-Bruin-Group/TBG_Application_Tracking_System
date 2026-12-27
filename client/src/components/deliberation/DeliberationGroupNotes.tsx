import { useQuery } from '@tanstack/react-query'
import { useAuthedSession } from '../../context/SessionContext'
import { groupNotesQuery } from '../../lib/queries'
import { Spinner } from '../ui'

/**
 * What graders wrote about the candidate's showcase group as a whole. Unnamed,
 * like the member notes beside it.
 */
export function DeliberationGroupNotes({ applicationId }: { applicationId: string }) {
  const { user } = useAuthedSession()
  const { data, isError } = useQuery(groupNotesQuery(applicationId, user.id))

  return (
    <div className="space-y-3">
      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
        Group notes{data?.group_label ? ` · ${data.group_label}` : ''}
      </h3>
      {!data ? (
        isError ? (
          <p className="text-xs text-danger-fg">Could not load the group notes.</p>
        ) : (
          <Spinner label="Loading group notes…" />
        )
      ) : data.notes.length > 0 ? (
        data.notes.map((note, i) => (
          <div key={i} className="rounded-lg border border-slate-200 bg-white p-4 shadow-2xs">
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{note.text}</p>
          </div>
        ))
      ) : (
        <p className="text-xs italic text-slate-500">
          {data.group_label ? 'No notes on this group.' : 'Not in a showcase group.'}
        </p>
      )}
    </div>
  )
}
