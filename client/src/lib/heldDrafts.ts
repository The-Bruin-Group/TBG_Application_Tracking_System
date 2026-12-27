/**
 * Review edits the server doesn't have yet, kept after the editor that made
 * them has closed. The editor remounts per candidate, so without this a save
 * that failed as the grader moved on took their text with it.
 *
 * In memory only: it survives moving around the app, not closing the tab.
 */
export interface DraftValues {
  scores: Record<string, number | null>
  notes: Record<string, string>
}

export interface DraftOwner {
  reviewerId: string
  stage: string
  appId: string
}

interface HeldDraft {
  owner: DraftOwner
  name: string
  values: DraftValues
  failed: boolean
}

const held = new Map<string, HeldDraft>()
const listeners = new Set<() => void>()
// Replaced on every change, never mutated, so useSyncExternalStore can compare it.
let failed: readonly HeldDraft[] = []

export const draftKey = (o: DraftOwner) => `${o.reviewerId}:${o.stage}:${o.appId}`

function changed() {
  failed = [...held.values()].filter((d) => d.failed)
  for (const listener of listeners) listener()
}

export function holdDraft(owner: DraftOwner, name: string, values: DraftValues): void {
  held.set(draftKey(owner), { owner, name, values, failed: false })
  changed()
}

export function heldDraft(owner: DraftOwner): DraftValues | undefined {
  return held.get(draftKey(owner))?.values
}

/** The save on the way out didn't work. Ignored if newer edits are held by now. */
export function markHeldFailed(owner: DraftOwner, values: DraftValues): void {
  const entry = held.get(draftKey(owner))
  if (!entry || entry.values !== values) return
  held.set(draftKey(owner), { ...entry, failed: true })
  changed()
}

/** The server has `values`. Ignored if newer edits are held by now. */
export function releaseDraft(owner: DraftOwner, values: DraftValues | undefined): void {
  if (!values || heldDraft(owner) !== values) return
  held.delete(draftKey(owner))
  changed()
}

export function hasHeldDrafts(): boolean {
  return held.size > 0
}

export function failedDrafts(): readonly HeldDraft[] {
  return failed
}

export function subscribeHeldDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
