import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getNavGroups } from '../components/AppLayout'
import type { Stage } from '../types'

type Groups = ReturnType<typeof getNavGroups>

const hasRoute = (groups: Groups, to: string) => groups.some((g) => g.items.some((i) => i.to === to))
const resultsItem = (groups: Groups, to: string) =>
  groups.find((g) => g.heading === 'Results')?.items.find((i) => i.to === to)

const LATER_STAGES: Stage[] = ['coffee_chat', 'group_showcase', 'final_round', 'decision']

describe('sidebar navigation', () => {
  it('lists Applicants for both admins and members', () => {
    for (const role of ['admin', 'member'] as const) {
      assert.ok(
        getNavGroups(role).some((g) => g.items.some((i) => i.to === '/applicants' && i.label === 'Applicants')),
        `${role} sidebar lists Applicants`,
      )
    }
  })

  it('lists Grader Progress under Results in the resume round only', () => {
    assert.equal(resultsItem(getNavGroups('admin', 'application'), '/scoreboard')?.label, 'Grader Progress')
    for (const stage of LATER_STAGES) {
      assert.equal(hasRoute(getNavGroups('admin', stage), '/scoreboard'), false, `no Grader Progress during ${stage}`)
    }
  })

  it('names /rankings Pairwise Generator in the resume round and Applicant Rankings after', () => {
    assert.equal(resultsItem(getNavGroups('admin', 'application'), '/rankings')?.label, 'Pairwise Generator')
    assert.equal(resultsItem(getNavGroups('admin', null), '/rankings')?.label, 'Pairwise Generator')
    for (const stage of LATER_STAGES) {
      assert.equal(resultsItem(getNavGroups('admin', stage), '/rankings')?.label, 'Applicant Rankings', stage)
    }
  })

  it('shows Groups for the coffee chat and showcase rounds, not the resume round', () => {
    assert.equal(hasRoute(getNavGroups('admin', 'application'), '/groups'), false)
    assert.equal(hasRoute(getNavGroups('admin', 'coffee_chat'), '/groups'), true)
    assert.equal(hasRoute(getNavGroups('admin', 'group_showcase'), '/groups'), true)
  })
})
