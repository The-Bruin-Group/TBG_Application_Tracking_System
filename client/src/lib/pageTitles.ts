import type { Stage } from '../types'

/**
 * What each page is called, in its heading and the browser tab. The sidebar uses
 * the short form ("Groups"), since the round's name is the heading above it.
 *
 * Sessions, groups and check-in belong to the showcase half of Showcase & Final
 * Round, so there they are named for it, and interviews for the other half.
 */
export function pageTitle(path: string, stage?: Stage | null): string | null {
  const round = stage === 'coffee_chat' ? 'Coffee Chat ' : stage === 'group_showcase' ? 'Showcase ' : ''
  switch (path) {
    case '/home':
    case '/member':
      return 'Home'
    case '/applicants':
      return 'Applicants'
    case '/sessions':
      return `${round}Sessions`
    case '/groups':
      return `${round}Groups`
    case '/check-in':
      return `${round}Check-In`
    case '/interviews':
      return 'Final Round Interviews'
    case '/grade':
      return stage === 'coffee_chat' ? 'Coffee Chat Grading' : 'Grading'
    case '/compare':
      return 'Compare Applications'
    case '/rankings':
      return !stage || stage === 'application' ? 'Pairwise Generator' : 'Rankings'
    case '/deliberation':
      return 'Deliberation'
    case '/templates':
      return 'Emails'
    case '/scoreboard':
      return 'Grader Progress'
    case '/team':
      return 'Team & Access'
    case '/cycles':
      return 'Cycles'
    case '/application':
    case '/apply':
      return 'Application Form'
    case '/progress':
      return 'Application Status'
    case '/settings':
      return 'Settings'
    case '/help':
      return 'Help'
    default:
      return null
  }
}
