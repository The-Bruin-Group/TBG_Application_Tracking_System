import type { ApplicationStatus, Stage } from '../types'

/** How a round is named to people — kept in step with client/src/types STAGE_LABELS. */
export const STAGE_LABELS: Record<Stage, string> = {
  application: 'Application',
  coffee_chat: 'Coffee Chat',
  group_showcase: 'Group Showcase',
  final_round: 'Final Round',
  decision: 'Decision',
}

/** How an application's status is named to people. */
export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  in_progress: 'In Progress',
  advanced: 'Advanced',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}
