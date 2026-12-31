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
    <section>
      <h4 className="text-sm font-semibold text-slate-900">
        About the whole group{data?.group_label ? `, ${data.group_label}` : ''}
      </h4>
      {!data ? (
        isError ? (
          <p className="mt-1 text-sm text-danger-fg">Could not load the group notes.</p>
        ) : (
          <Spinner label="Loading group notes…" />
        )
      ) : data.notes.length > 0 ? (
        <div className="divide-y divide-slate-100">
          {data.notes.map((note, i) => (
            <p key={i} className="py-3 text-base whitespace-pre-wrap text-slate-900">
              {note.text}
            </p>
          ))}
        </div>
      ) : (
        <p className="mt-1 text-sm text-slate-600">
          {data.group_label ? 'No notes on this group.' : 'Not in a showcase group.'}
        </p>
      )}
    </section>
  )
}
