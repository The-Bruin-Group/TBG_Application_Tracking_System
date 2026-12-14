import { useMemo, useState } from 'react'
import type { TeamRow } from '../../api/team'
import { Button } from '../ui'
import { XIcon } from '../icons'

export interface ActiveReviewerModalProps {
  isOpen: boolean
  onClose: () => void
  selectedReviewerIds?: string[] | null
  activeReviewerIds?: string[] | null
  activeMembers: TeamRow[]
  onSave: (reviewerIds: string[] | null) => void
}

export function ActiveReviewerModal({
  isOpen,
  onClose,
  selectedReviewerIds,
  activeReviewerIds,
  activeMembers,
  onSave,
}: ActiveReviewerModalProps) {
  const currentSelection = selectedReviewerIds !== undefined ? selectedReviewerIds : (activeReviewerIds ?? null)
  const allMemberIds = useMemo(() => activeMembers.map((m) => m.user.id), [activeMembers])

  // Local draft state — only committed to parent on "Done"
  const [draftSelectedIds, setDraftSelectedIds] = useState<string[]>(() =>
    currentSelection !== null ? currentSelection : allMemberIds
  )

  /**
   * Start the draft over only when the modal OPENS — never while it is open.
   *
   * This used to be an effect on [isOpen, currentSelection, allMemberIds], so
   * anything that rebuilt the member list mid-edit (the team query refetches
   * when the window regains focus) reset the draft to everyone. An admin
   * unticked reviewers, glanced at another tab, came back to every box ticked
   * again, and generated for the whole team. Adjusted during render on the
   * closed→open edge instead, which is also React's pattern for state derived
   * from a prop change.
   */
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) setDraftSelectedIds(currentSelection !== null ? currentSelection : allMemberIds)
  }

  if (!isOpen) return null

  const handleToggle = (memberId: string) => {
    setDraftSelectedIds((prev) =>
      prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]
    )
  }

  const handleSelectAll = () => {
    setDraftSelectedIds(allMemberIds)
  }

  const handleClearAll = () => {
    setDraftSelectedIds([])
  }

  const handleResetToAll = () => {
    setDraftSelectedIds(allMemberIds)
  }

  const handleCancel = () => {
    // Discard unsaved changes and close without committing to parent
    onClose()
  }

  const handleDone = () => {
    const isAll =
      draftSelectedIds.length === allMemberIds.length &&
      allMemberIds.every((id) => draftSelectedIds.includes(id))
    onSave(isAll ? null : draftSelectedIds)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-md max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-xl animate-in fade-in zoom-in-95 duration-150 overflow-hidden">
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Active reviewers</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Select which active team members should receive new pairwise assignments.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="text-slate-400 hover:text-slate-600 cursor-pointer p-1"
          >
            <XIcon />
          </button>
        </div>

        <div className="flex items-center justify-between py-2.5 border-b border-slate-100 text-xs">
          <span className="text-slate-600 font-medium">
            {draftSelectedIds.length} of {activeMembers.length} selected
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSelectAll}
              className="font-semibold text-bruin-600 hover:text-bruin-800 cursor-pointer"
            >
              Select all
            </button>
            <span className="text-slate-300">·</span>
            <button
              type="button"
              onClick={handleClearAll}
              className="font-semibold text-slate-500 hover:text-slate-700 cursor-pointer"
            >
              Clear all
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-2 space-y-1">
          {activeMembers.map((member) => {
            const isSelected = draftSelectedIds.includes(member.user.id)
            return (
              <label
                key={member.user.id}
                className="flex items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-50 cursor-pointer text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => handleToggle(member.user.id)}
                    className="rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                  />
                  <div>
                    <div className="font-semibold text-slate-800">{member.user.full_name}</div>
                    <div className="text-[11px] text-slate-400">{member.user.email}</div>
                  </div>
                </div>
              </label>
            )
          })}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleResetToAll}
          >
            Reset
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleCancel}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleDone}
          >
            Done
          </Button>
        </div>
      </div>
    </div>
  )
}
