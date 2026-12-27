import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getNavGroups } from '../components/AppLayout'
import { pageTitle } from '../lib/pageTitles'
import type { Stage } from '../types'

// What survived of auth_login_redesign (#127): the sidebar rules, run against
// the real getNavGroups. Its other ~20 checks matched class names and strings
// in the .tsx source, so they broke on any restyle and caught no behaviour.

type Groups = ReturnType<typeof getNavGroups>
const LATER: Stage[] = ['coffee_chat', 'group_showcase', 'decision']
const routes = (groups: Groups) => groups.flatMap((g) => g.items.map((i) => i.to))
const item = (groups: Groups, heading: string, to: string) =>
  groups.find((g) => g.heading === heading)?.items.find((i) => i.to === to)

describe('getNavGroups: roles', () => {
  it('lists Applicants for both admins and members', () => {
    assert.ok(routes(getNavGroups('admin')).includes('/applicants'))
    assert.ok(routes(getNavGroups('member')).includes('/applicants'))
  })

  it('keeps admin screens out of the member and applicant menus', () => {
    const adminOnly = ['/rankings', '/deliberation', '/templates', '/team', '/cycles', '/check-in', '/sessions', '/application']
    for (const stage of ['application', ...LATER] as Stage[]) {
      for (const role of ['member', 'applicant'] as const) {
        const leaked = routes(getNavGroups(role, stage)).filter((r) => adminOnly.includes(r))
        assert.deepEqual(leaked, [], `${role} during ${stage}`)
      }
    }
  })

  it('gives applicants their progress page, and the form while the application round is on', () => {
    assert.deepEqual(routes(getNavGroups('applicant', 'application')), ['/progress', '/apply'])
    assert.deepEqual(routes(getNavGroups('applicant', 'coffee_chat')), ['/progress'])
  })
})

describe('getNavGroups: the round', () => {
  const round = (role: 'admin' | 'member', stage: Stage) => {
    const [, group] = getNavGroups(role, stage)
    return [group.heading, ...group.items.map((i) => i.label)]
  }

  it("comes second, under the round's name, in the order the round happens", () => {
    assert.deepEqual(round('admin', 'application'), ['Reviewing', 'Compare Applications'])
    assert.deepEqual(round('admin', 'coffee_chat'), ['Coffee Chat', 'Sessions', 'Groups', 'Check-In', 'Grading'])
    assert.deepEqual(round('admin', 'group_showcase'), [
      'Showcase & Final Round', 'Sessions', 'Groups', 'Check-In', 'Interviews', 'Grading',
    ])
    assert.deepEqual(round('member', 'group_showcase'), ['Showcase & Final Round', 'Groups', 'Interviews', 'Grading'])
  })

  it('is gone once the decision round has nothing to run', () => {
    assert.deepEqual(getNavGroups('admin', 'decision').map((g) => g.heading), ['Overview', 'Results', 'Setup'])
    assert.deepEqual(getNavGroups('member', 'decision').map((g) => g.heading), ['Overview'])
  })

  it('no two links in a menu share an icon', () => {
    for (const role of ['admin', 'member'] as const) {
      const icons = getNavGroups(role, 'group_showcase').flatMap((g) => g.items.map((i) => i.icon))
      assert.equal(new Set(icons).size, icons.length, role)
    }
  })

  it("every page's title ends with its name in the menu", () => {
    for (const role of ['admin', 'member', 'applicant'] as const) {
      for (const stage of ['application', ...LATER] as Stage[]) {
        for (const { to, label } of getNavGroups(role, stage).flatMap((g) => g.items)) {
          assert.ok(pageTitle(to, stage)?.endsWith(label), `${to} ${stage}: ${pageTitle(to, stage)}`)
        }
      }
    }
  })
})

describe('getNavGroups: stages', () => {
  it('shows Grader Progress under Results in the resume round only', () => {
    assert.equal(item(getNavGroups('admin', 'application'), 'Results', '/scoreboard')?.label, 'Grader Progress')
    for (const stage of LATER) {
      assert.ok(!routes(getNavGroups('admin', stage)).includes('/scoreboard'), stage)
    }
  })

  it('names /rankings Pairwise Generator in the resume round and Rankings after', () => {
    assert.equal(item(getNavGroups('admin', 'application'), 'Results', '/rankings')?.label, 'Pairwise Generator')
    assert.equal(item(getNavGroups('admin', null), 'Results', '/rankings')?.label, 'Pairwise Generator')
    for (const stage of LATER) {
      assert.equal(item(getNavGroups('admin', stage), 'Results', '/rankings')?.label, 'Rankings', stage)
    }
  })

  it('shows Interviews beside Groups in Showcase & Final Round only', () => {
    for (const stage of ['application', ...LATER] as Stage[]) {
      for (const role of ['admin', 'member'] as const) {
        assert.equal(routes(getNavGroups(role, stage)).includes('/interviews'), stage === 'group_showcase', `${role} ${stage}`)
      }
      assert.ok(!routes(getNavGroups('applicant', stage)).includes('/interviews'), stage)
    }
  })

  it('shows Groups from Coffee Chat on, not in the resume round', () => {
    assert.ok(!routes(getNavGroups('admin', 'application')).includes('/groups'))
    assert.ok(routes(getNavGroups('admin', 'coffee_chat')).includes('/groups'))
    assert.ok(routes(getNavGroups('admin', 'group_showcase')).includes('/groups'))
  })
})
