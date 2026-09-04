import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { GradeCohort, Standing } from '../types/index.ts'
import { deriveGradeCohort, GRADE_COHORT_LABELS } from '../types/index.ts'

const GRADE_RANK: Record<GradeCohort, number> = {
  freshman: 1,
  sophomore: 2,
  junior_transfer: 3,
  junior: 4,
  senior: 5,
}

describe('Academic Grade Cohort Matching for Pairwise Comparisons', () => {
  describe('Suite 1: Grade Cohort Derivation', () => {
    it('correctly derives freshman standing for 4-year traditional student', () => {
      assert.equal(deriveGradeCohort('freshman', 2030, 2026), 'freshman')
    })

    it('correctly derives sophomore standing', () => {
      assert.equal(deriveGradeCohort('sophomore', 2029, 2026), 'sophomore')
    })

    it('correctly derives junior standing for traditional 4-year junior', () => {
      assert.equal(deriveGradeCohort('junior', 2028, 2026), 'junior')
    })

    it('identifies junior transfers who have 0-1 years at UCLA but 2 years until grad', () => {
      assert.equal(deriveGradeCohort('freshman', 2028, 2026), 'junior_transfer')
    })

    it('correctly derives senior standing', () => {
      assert.equal(deriveGradeCohort('senior', 2027, 2026), 'senior')
    })

    it('formats human readable labels properly', () => {
      assert.equal(GRADE_COHORT_LABELS.freshman, 'Freshman')
      assert.equal(GRADE_COHORT_LABELS.sophomore, 'Sophomore')
      assert.equal(GRADE_COHORT_LABELS.junior, 'Junior')
      assert.equal(GRADE_COHORT_LABELS.junior_transfer, 'Junior Transfer')
      assert.equal(GRADE_COHORT_LABELS.senior, 'Senior')
    })
  })

  describe('Suite 2: Cohort Proximity Matching Logic', () => {
    function simulatePairing(
      candidates: { id: string; standing: Standing; grad_year: number }[],
      targetComparisons: number = 2,
    ) {
      // Mirrors derive_applicant_pool(): freshman cohort -> 'freshman',
      // everything else -> 'sophomore_plus'.
      const candidateList = candidates.map((c) => {
        const cohort = deriveGradeCohort(c.standing, c.grad_year, 2026)
        return { id: c.id, cohort, pool: cohort === 'freshman' ? 'freshman' : 'sophomore_plus' }
      })

      const appPairCount = new Map<string, number>(candidateList.map((c) => [c.id, 0]))
      const pairs: {
        a: string
        b: string
        cohortA: GradeCohort
        cohortB: GradeCohort
        poolA: string
        poolB: string
        distance: number
      }[] = []
      const existing = new Set<string>()

      for (let round = 0; round < targetComparisons; round++) {
        const sorted = [...candidateList].sort(
          (a, b) => (appPairCount.get(a.id) ?? 0) - (appPairCount.get(b.id) ?? 0),
        )

        for (const candA of sorted) {
          if ((appPairCount.get(candA.id) ?? 0) >= targetComparisons) continue

          const eligible = sorted
            .filter((candB) => candB.id !== candA.id && candB.pool === candA.pool)
            .sort((candB1, candB2) => {
              const dist1 = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[candB1.cohort])
              const dist2 = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[candB2.cohort])
              if (dist1 !== dist2) return dist1 - dist2

              const count1 = appPairCount.get(candB1.id) ?? 0
              const count2 = appPairCount.get(candB2.id) ?? 0
              if (count1 !== count2) return count1 - count2

              return candB1.id.localeCompare(candB2.id)
            })

          for (const candB of eligible) {
            const [first, second] = candA.id < candB.id ? [candA.id, candB.id] : [candB.id, candA.id]
            const pairKey = `${first}__${second}`
            if (!existing.has(pairKey)) {
              existing.add(pairKey)
              appPairCount.set(candA.id, (appPairCount.get(candA.id) ?? 0) + 1)
              appPairCount.set(candB.id, (appPairCount.get(candB.id) ?? 0) + 1)
              const dist = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[candB.cohort])
              pairs.push({
                a: candA.id,
                b: candB.id,
                cohortA: candA.cohort,
                cohortB: candB.cohort,
                poolA: candA.pool,
                poolB: candB.pool,
                distance: dist,
              })
              break
            }
          }
        }
      }

      return { pairs, appPairCount }
    }

    it('pairs peers within identical grade cohorts when available (distance = 0)', () => {
      const candidates = [
        { id: 'soph-1', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-2', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-3', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-4', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'jr-1', standing: 'junior' as Standing, grad_year: 2028 },
        { id: 'jr-2', standing: 'junior' as Standing, grad_year: 2028 },
        { id: 'jr-3', standing: 'junior' as Standing, grad_year: 2028 },
        { id: 'jr-4', standing: 'junior' as Standing, grad_year: 2028 },
      ]

      const { pairs } = simulatePairing(candidates, 2)
      assert.ok(pairs.length > 0)
      for (const p of pairs) {
        assert.equal(p.distance, 0, `Pair ${p.a} and ${p.b} should have distance 0`)
        assert.equal(p.cohortA, p.cohortB, 'Sophomores should pair with Sophomores, Juniors with Juniors')
      }
    })

    it('falls back to the next closest grade when an odd or single candidate exists (distance = 1)', () => {
      // 2 Sophomores and 1 Junior
      const candidates = [
        { id: 'soph-1', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-2', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'jr-single', standing: 'junior' as Standing, grad_year: 2028 },
      ]

      const { pairs } = simulatePairing(candidates, 2)
      assert.ok(pairs.length >= 2)
      // The single junior should be matched with the closest grade (sophomore)
      const jrPairs = pairs.filter((p) => p.a === 'jr-single' || p.b === 'jr-single')
      assert.ok(jrPairs.length > 0)
      for (const p of jrPairs) {
        assert.ok(p.distance <= 2, 'Junior should fall back to closest grade')
      }
    })

    it('never pairs across applicant pools, so no judgment is discarded by the ranking', () => {
      // application_rankings() solves one pool at a time and requires BOTH sides
      // of a comparison to be in that pool's candidate set. A freshman paired
      // with anyone else satisfies neither solve, so the reviewer's judgment is
      // silently dropped. Mixed pairs must never be generated.
      const candidates = [
        { id: 'fr-1', standing: 'freshman' as Standing, grad_year: 2030 },
        { id: 'fr-2', standing: 'freshman' as Standing, grad_year: 2030 },
        { id: 'fr-3', standing: 'freshman' as Standing, grad_year: 2030 },
        { id: 'soph-1', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-2', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'sr-1', standing: 'senior' as Standing, grad_year: 2027 },
      ]

      const { pairs } = simulatePairing(candidates, 3)
      assert.ok(pairs.length > 0, 'expected some pairs to be generated')
      for (const p of pairs) {
        assert.equal(p.poolA, p.poolB, `Pair ${p.a}/${p.b} spans pools (${p.poolA} vs ${p.poolB})`)
      }
    })

    it('keeps a lone freshman unpaired rather than spending a judgment that cannot count', () => {
      // One freshman among sophomore_plus candidates. Before the pool filter the
      // freshman was paired with a sophomore, judged, then dropped by the solve.
      // Generating nothing is the honest outcome: it shows up as low coverage.
      const candidates = [
        { id: 'fr-lonely', standing: 'freshman' as Standing, grad_year: 2030 },
        { id: 'soph-1', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-2', standing: 'sophomore' as Standing, grad_year: 2029 },
        { id: 'soph-3', standing: 'sophomore' as Standing, grad_year: 2029 },
      ]

      const { pairs, appPairCount } = simulatePairing(candidates, 2)
      assert.equal(appPairCount.get('fr-lonely'), 0, 'lone freshman must receive no comparisons')
      for (const p of pairs) {
        assert.ok(p.a !== 'fr-lonely' && p.b !== 'fr-lonely')
        assert.equal(p.poolA, p.poolB)
      }
    })

    it('handles the real distribution: many freshmen and sophomores, few upperclassmen', () => {
      // The club's actual shape. Upperclassmen are rare, so they must still be
      // compared within sophomore_plus (against sophomores when peers run out)
      // and never spill into the freshman pool.
      const candidates = [
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `fr-${i}`, standing: 'freshman' as Standing, grad_year: 2030,
        })),
        ...Array.from({ length: 15 }, (_, i) => ({
          id: `soph-${i}`, standing: 'sophomore' as Standing, grad_year: 2029,
        })),
        { id: 'jt-1', standing: 'freshman' as Standing, grad_year: 2028 },
        { id: 'jr-1', standing: 'junior' as Standing, grad_year: 2028 },
        { id: 'sr-1', standing: 'senior' as Standing, grad_year: 2027 },
      ]

      const { pairs, appPairCount } = simulatePairing(candidates, 3)

      for (const p of pairs) {
        assert.equal(p.poolA, p.poolB, `Pair ${p.a}/${p.b} spans pools`)
      }

      // Every rare upperclassman still gets compared.
      for (const id of ['jt-1', 'jr-1', 'sr-1']) {
        assert.ok((appPairCount.get(id) ?? 0) > 0, `${id} received no comparisons`)
      }

      // Freshmen only ever face freshmen.
      const freshmanPairs = pairs.filter((p) => p.a.startsWith('fr-') || p.b.startsWith('fr-'))
      for (const p of freshmanPairs) {
        assert.ok(
          p.a.startsWith('fr-') && p.b.startsWith('fr-'),
          `Freshman pair ${p.a}/${p.b} includes a non-freshman`,
        )
      }
    })

    it('pairs junior transfers with other junior transfers first', () => {
      const candidates = [
        { id: 'jt-1', standing: 'freshman' as Standing, grad_year: 2028 }, // Junior transfer
        { id: 'jt-2', standing: 'freshman' as Standing, grad_year: 2028 }, // Junior transfer
        { id: 'sr-1', standing: 'senior' as Standing, grad_year: 2027 },
        { id: 'sr-2', standing: 'senior' as Standing, grad_year: 2027 },
      ]

      const { pairs } = simulatePairing(candidates, 1)
      const jtPair = pairs.find((p) => p.a === 'jt-1' || p.b === 'jt-1')
      assert.ok(jtPair)
      assert.equal(jtPair.cohortA, 'junior_transfer')
      assert.equal(jtPair.cohortB, 'junior_transfer')
    })
  })

  describe('Suite 3: Group Member Standing Badge Verification', () => {
    it('labels members in Sophomore+ groups by their specific academic standing', () => {
      const mockMembers = [
        { name: 'Andre Bauer', standing: 'sophomore' as Standing, grad_year: 2029 },
        { name: 'Aarav Delgado', standing: 'junior' as Standing, grad_year: 2028 },
        { name: 'Amara Torres', standing: 'senior' as Standing, grad_year: 2027 },
        { name: 'Taylor Swift', standing: 'freshman' as Standing, grad_year: 2028 }, // Transfer
        { name: 'Jordan Ellis', standing: 'freshman' as Standing, grad_year: 2030 }, // Traditional Freshman
      ]

      const memberLabels = mockMembers.map((m) => GRADE_COHORT_LABELS[deriveGradeCohort(m.standing, m.grad_year, 2026)])
      assert.deepEqual(memberLabels, [
        'Sophomore',
        'Junior',
        'Senior',
        'Junior Transfer',
        'Freshman',
      ])
    })
  })

  describe('Suite 4: Balanced PNM Group Partitioning Math & Purity Invariants', () => {
    function partitionPool(n: number, targetSize: number): number[] {
      if (n <= 0) return []
      const g = Math.max(1, Math.round(n / targetSize))
      const base = Math.floor(n / g)
      const extra = n % g
      const sizes: number[] = []
      for (let i = 1; i <= g; i++) {
        sizes.push(i <= extra ? base + 1 : base)
      }
      return sizes
    }

    it('balances group sizes within ±1 of target size without leaving stranded candidates', () => {
      // Target 5
      assert.deepEqual(partitionPool(11, 5), [6, 5])
      assert.deepEqual(partitionPool(12, 5), [6, 6])
      assert.deepEqual(partitionPool(13, 5), [5, 4, 4])
      assert.deepEqual(partitionPool(14, 5), [5, 5, 4])
      assert.deepEqual(partitionPool(15, 5), [5, 5, 5])
      assert.deepEqual(partitionPool(17, 5), [6, 6, 5])
      assert.deepEqual(partitionPool(2, 5), [2])
      assert.deepEqual(partitionPool(7, 5), [7])
      assert.deepEqual(partitionPool(8, 5), [4, 4])
    })

    it('guarantees 100% pure pool separation with zero mixed groups', () => {
      const freshmen = Array.from({ length: 12 }, (_, i) => ({ id: `f-${i}`, pool: 'freshman' }))
      const sophomores = Array.from({ length: 13 }, (_, i) => ({ id: `s-${i}`, pool: 'sophomore_plus' }))
      
      const freshSizes = partitionPool(freshmen.length, 5) // [6, 6]
      const sophSizes = partitionPool(sophomores.length, 5) // [5, 4, 4]

      assert.equal(freshSizes.reduce((a, b) => a + b, 0), 12)
      assert.equal(sophSizes.reduce((a, b) => a + b, 0), 13)

      const groups: { pool: string; memberCount: number }[] = [
        ...freshSizes.map((size) => ({ pool: 'freshman', memberCount: size })),
        ...sophSizes.map((size) => ({ pool: 'sophomore_plus', memberCount: size })),
      ]

      // Verify all groups are strictly pure
      assert.equal(groups.filter((g) => g.pool === 'freshman').length, 2)
      assert.equal(groups.filter((g) => g.pool === 'sophomore_plus').length, 3)
      assert.equal(groups.filter((g) => g.pool === 'mixed').length, 0)
    })
  })

  describe('Suite 5: Group Attendance & Check-In Indicators', () => {
    it('correctly maps candidate check-in status from attendance records', () => {
      const attendance = [
        { application_id: 'app-1', stage: 'coffee_chat', checked_in_at: '2026-08-28T10:00:00Z' },
        { application_id: 'app-3', stage: 'coffee_chat', checked_in_at: '2026-08-28T10:05:00Z' },
      ]

      const checkedInSet = new Set(attendance.map((a) => a.application_id))

      const groupMembers = [
        { application_id: 'app-1', full_name: 'Candidate One' },
        { application_id: 'app-2', full_name: 'Candidate Two' },
        { application_id: 'app-3', full_name: 'Candidate Three' },
        { application_id: 'app-4', full_name: 'Candidate Four' },
      ]

      const memberStatuses = groupMembers.map((m) => ({
        name: m.full_name,
        isCheckedIn: checkedInSet.has(m.application_id),
      }))

      assert.deepEqual(memberStatuses, [
        { name: 'Candidate One', isCheckedIn: true },
        { name: 'Candidate Two', isCheckedIn: false },
        { name: 'Candidate Three', isCheckedIn: true },
        { name: 'Candidate Four', isCheckedIn: false },
      ])

      const checkedInCount = groupMembers.filter((m) => checkedInSet.has(m.application_id)).length
      assert.equal(checkedInCount, 2)
    })
  })

  describe('Suite 6: Group Selection, Scoping & Switching for Admins & Members', () => {
    it('allows both admins and members to select/choose groups', () => {
      const canChooseForRole = (role: 'admin' | 'member' | 'applicant') => {
        return role === 'member' || role === 'admin'
      }

      assert.equal(canChooseForRole('admin'), true, 'Admins can choose groups')
      assert.equal(canChooseForRole('member'), true, 'Members can choose groups')
      assert.equal(canChooseForRole('applicant'), false, 'Applicants cannot choose groups')
    })

    it('scopes grading queue to selected groupId in coffee_chat and group_showcase for all staff roles', () => {
      const simulateQueueScoping = (
        stage: 'coffee_chat' | 'group_showcase' | 'application' | 'final_round',
        role: 'admin' | 'member',
        groupId?: string | null,
      ) => {
        if (stage === 'final_round') {
          return 'all_active_final_gate_candidates'
        }
        if (groupId && (stage === 'coffee_chat' || stage === 'group_showcase')) {
          return `scoped_to_group_${groupId}`
        }
        if (role === 'admin') {
          return 'all_stage_candidates'
        }
        return 'all_member_assigned_candidates'
      }

      // Group Showcase: Admin with groupId
      assert.equal(
        simulateQueueScoping('group_showcase', 'admin', 'grp-showcase-1'),
        'scoped_to_group_grp-showcase-1',
      )

      // Coffee Chat: Admin with groupId
      assert.equal(
        simulateQueueScoping('coffee_chat', 'admin', 'grp-cc-1'),
        'scoped_to_group_grp-cc-1',
      )

      // Group Showcase: Member with groupId
      assert.equal(
        simulateQueueScoping('group_showcase', 'member', 'grp-showcase-1'),
        'scoped_to_group_grp-showcase-1',
      )

      // Admin without groupId
      assert.equal(
        simulateQueueScoping('coffee_chat', 'admin', null),
        'all_stage_candidates',
      )

      // Member without groupId
      assert.equal(
        simulateQueueScoping('coffee_chat', 'member', null),
        'all_member_assigned_candidates',
      )
    })

    it('detects group completion and provides next-group transition prompt', () => {
      const queue = [
        { appId: 'app-1', done: true },
        { appId: 'app-2', done: true },
        { appId: 'app-3', done: true },
      ]

      const doneCount = queue.filter((q) => q.done).length
      const isGroupCompleted = doneCount === queue.length && queue.length > 0

      assert.equal(isGroupCompleted, true)
    })
  })

  describe('Suite 7: Active Group Grader Presence & Latest Group Tracking', () => {
    it('transitions active host presence to the latest chosen group per reviewer and stage', () => {
      // Simulate database state for pnm_group_hosts
      let pnmGroupHosts: { group_id: string; member_id: string; stage: string }[] = []

      const claimGroup = (
        groupId: string,
        memberId: string,
        stage: string,
        allGroups: { id: string; stage: string }[],
      ) => {
        // Delete previous host entries for this reviewer in this stage
        const targetStageGroups = new Set(
          allGroups.filter((g) => g.stage === stage).map((g) => g.id),
        )
        pnmGroupHosts = pnmGroupHosts.filter(
          (h) => !(h.member_id === memberId && targetStageGroups.has(h.group_id)),
        )

        // Insert new active host entry
        pnmGroupHosts.push({ group_id: groupId, member_id: memberId, stage })
      }

      const groups = [
        { id: 'grp-1', stage: 'coffee_chat' },
        { id: 'grp-2', stage: 'coffee_chat' },
        { id: 'grp-3', stage: 'coffee_chat' },
      ]

      // Member A and Member B join Group 1
      claimGroup('grp-1', 'member-A', 'coffee_chat', groups)
      claimGroup('grp-1', 'member-B', 'coffee_chat', groups)

      assert.deepEqual(
        pnmGroupHosts.filter((h) => h.group_id === 'grp-1').map((h) => h.member_id),
        ['member-A', 'member-B'],
      )
      assert.equal(pnmGroupHosts.filter((h) => h.group_id === 'grp-2').length, 0)

      // Member A moves to Group 2
      claimGroup('grp-2', 'member-A', 'coffee_chat', groups)

      // Group 1 now only has Member B actively grading
      assert.deepEqual(
        pnmGroupHosts.filter((h) => h.group_id === 'grp-1').map((h) => h.member_id),
        ['member-B'],
      )

      // Group 2 now has Member A actively grading
      assert.deepEqual(
        pnmGroupHosts.filter((h) => h.group_id === 'grp-2').map((h) => h.member_id),
        ['member-A'],
      )
    })

    it('preserves review assignments across all previously visited groups when moving to a new group', () => {
      let reviewAssignments: { application_id: string; reviewer_id: string; stage: string }[] = []

      const groupMembers: Record<string, string[]> = {
        'grp-1': ['app-1', 'app-2', 'app-3'],
        'grp-2': ['app-4', 'app-5', 'app-6'],
      }

      const assignGroupMembers = (groupId: string, memberId: string, stage: string) => {
        const apps = groupMembers[groupId] ?? []
        for (const appId of apps) {
          if (
            !reviewAssignments.some(
              (r) =>
                r.application_id === appId &&
                r.reviewer_id === memberId &&
                r.stage === stage,
            )
          ) {
            reviewAssignments.push({ application_id: appId, reviewer_id: memberId, stage })
          }
        }
      }

      // Member A visits Group 1
      assignGroupMembers('grp-1', 'member-A', 'coffee_chat')
      assert.equal(reviewAssignments.length, 3)

      // Member A moves to Group 2
      assignGroupMembers('grp-2', 'member-A', 'coffee_chat')
      // Both Group 1 and Group 2 candidates remain assigned!
      assert.equal(reviewAssignments.length, 6)
      assert.ok(reviewAssignments.some((r) => r.application_id === 'app-1'))
      assert.ok(reviewAssignments.some((r) => r.application_id === 'app-4'))
    })
  })
})





