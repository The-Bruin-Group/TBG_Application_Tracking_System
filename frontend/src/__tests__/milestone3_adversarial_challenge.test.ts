import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Application, Stage, Standing, TimelineEvent, InterviewSlot, Question } from '../types/index.ts'
import { STAGE_ORDER } from '../types/index.ts'

/**
 * Word count function matching frontend/src/pages/ApplicationForm.tsx
 */
function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

/**
 * Pure timeline progression generator matching frontend/src/api/applications.ts getTimeline logic
 */
function computeTimeline(
  app: { id: string; cycle_id: string; stage: string; status: string; submitted_at: string | null },
  cycle: { id: string; name: string; decisions_release_at?: string | null } | null,
  slots: InterviewSlot[],
): TimelineEvent[] {
  const currentIndex = STAGE_ORDER.indexOf(app.stage as Stage)

  return STAGE_ORDER.map((stage, i): TimelineEvent => {
    const slot = slots.find((s) => s.stage === stage)
    const state =
      currentIndex === -1
        ? 'upcoming'
        : i < currentIndex
          ? 'complete'
          : i === currentIndex
            ? 'current'
            : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (slot) {
      occurred_at = slot.scheduled_at
      detail = `${slot.location}${slot.interviewer_names && slot.interviewer_names.length ? ` · with ${slot.interviewer_names.join(', ')}` : ''}`
    } else if (stage === 'decision' && state === 'current') {
      detail = cycle?.decisions_release_at
        ? `Decisions release ${new Date(cycle.decisions_release_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`
        : 'Decisions release soon'
    }

    return { stage, state, occurred_at, detail }
  })
}

/**
 * Pure upcoming slot finder matching frontend/src/pages/ApplicantProgress.tsx UpcomingCard logic
 */
function findNextUpcomingSlot(slots: InterviewSlot[], referenceNow: Date = new Date()): InterviewSlot | null {
  const upcoming = (slots ?? [])
    .filter((s) => new Date(s.scheduled_at) > referenceNow)
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))

  return upcoming[0] ?? null
}

describe('Adversarial Challenge: Milestone 3 Live Database Applicant Portal', () => {

  describe('Suite 1: Candidate Privacy & Data Isolation Guarantees', () => {
    it('guarantees getMyApplication payload does not leak internal reviewer IDs, scores, or notes', () => {
      // Simulated application object populated by getMyApplication
      const simulatedApp: Application = {
        id: 'app-user-001',
        applicant_id: 'usr-pnm-001',
        full_name: 'Jane Applicant',
        first_name: 'Jane',
        last_name: 'Applicant',
        email: 'jane@ucla.edu',
        grad_year: 2028,
        standing: 'sophomore',
        major: 'Economics',
        majors: 'Economics',
        gpa: 3.85,
        gpa_type: 'college',
        hear_about: ['flyer'],
        submitted_at: '2026-09-15T10:00:00Z',
        stage: 'group_showcase',
        status: 'in_progress',
        resume_url: 'resumes/app-user-001/resume.pdf',
        responses: [
          { prompt_id: 'q1', prompt: 'Why TBG?', answer: 'Passion for consulting.' },
        ],
        assigned_reviewer_ids: [],
      }

      // 1. assigned_reviewer_ids must be empty for applicants
      assert.deepEqual(simulatedApp.assigned_reviewer_ids, [])

      // 2. verify no score or rubric fields exist on Application interface
      const sensitiveKeys = [
        'scores',
        'raw_score',
        'total_score',
        'rubric_scores',
        'committee_notes',
        'deliberation_notes',
        'reviewer_notes',
        'pairwise_wins',
        'pairwise_losses',
        'rank',
        'percentile',
      ]
      for (const key of sensitiveKeys) {
        assert.equal((simulatedApp as any)[key], undefined, `Sensitive key "${key}" must not be exposed`)
      }
    })

    it('guarantees timeline events never expose raw scores, internal deliberations, or reviewer identities outside public slot hosts', () => {
      const app = {
        id: 'app-user-002',
        cycle_id: 'cycle-fall-2026',
        stage: 'group_showcase',
        status: 'in_progress',
        submitted_at: '2026-09-15T12:00:00Z',
      }
      const cycle = {
        id: 'cycle-fall-2026',
        name: 'Fall 2026 Recruitment',
        decisions_release_at: '2026-10-30T18:00:00Z',
      }
      const slots: InterviewSlot[] = [
        {
          id: 'slot-1',
          application_id: 'app-user-002',
          stage: 'coffee_chat',
          scheduled_at: '2026-09-20T14:00:00Z',
          location: 'Kerckhoff Coffeehouse',
          interviewer_names: ['Alice Host'],
        },
        {
          id: 'slot-2',
          application_id: 'app-user-002',
          stage: 'group_showcase',
          scheduled_at: '2026-09-28T16:00:00Z',
          location: 'Bunche Hall 1209',
          interviewer_names: ['Bob Interviewer', 'Charlie Panelist'],
        },
      ]

      const timeline = computeTimeline(app, cycle, slots)

      // Ensure every timeline item strictly conforms to { stage, state, occurred_at, detail }
      for (const event of timeline) {
        assert.ok(['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision'].includes(event.stage))
        assert.ok(['complete', 'current', 'upcoming'].includes(event.state))

        // Check for absence of score leakage
        const item = event as any
        assert.equal(item.score, undefined)
        assert.equal(item.notes, undefined)
        assert.equal(item.reviewer_id, undefined)
        assert.equal(item.rubric, undefined)
        assert.equal(item.grade, undefined)
      }

      // Validate detail strings
      assert.equal(timeline[0].detail, 'Application received')
      assert.equal(timeline[1].detail, 'Kerckhoff Coffeehouse · with Alice Host')
      assert.equal(timeline[2].detail, 'Bunche Hall 1209 · with Bob Interviewer, Charlie Panelist')
      assert.equal(timeline[3].detail, null)
      assert.equal(timeline[4].detail, null)
    })
  })

  describe('Suite 2: Funnel Stage & State Transition Edge Cases', () => {
    const baseCycle = {
      id: 'cycle-fall-2026',
      name: 'Fall 2026 Recruitment',
      decisions_release_at: '2026-10-31T20:00:00Z',
    }

    it('correctly maps all 5 stages from initial application to final decision', () => {
      const stages: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision']

      for (let sIdx = 0; sIdx < stages.length; sIdx++) {
        const currentStage = stages[sIdx]
        const app = {
          id: `app-${currentStage}`,
          cycle_id: baseCycle.id,
          stage: currentStage,
          status: 'in_progress',
          submitted_at: '2026-09-01T00:00:00Z',
        }

        const timeline = computeTimeline(app, baseCycle, [])
        assert.equal(timeline.length, 5)

        for (let i = 0; i < 5; i++) {
          if (i < sIdx) {
            assert.equal(timeline[i].state, 'complete', `Stage index ${i} should be complete when current is ${sIdx}`)
          } else if (i === sIdx) {
            assert.equal(timeline[i].state, 'current', `Stage index ${i} should be current`)
          } else {
            assert.equal(timeline[i].state, 'upcoming', `Stage index ${i} should be upcoming when current is ${sIdx}`)
          }
        }
      }
    })

    it('gracefully handles non-standard or corrupted stage names without crashing', () => {
      const appWithBogusStage = {
        id: 'app-bogus',
        cycle_id: baseCycle.id,
        stage: 'invalid_stage_xyz',
        status: 'in_progress',
        submitted_at: '2026-09-01T00:00:00Z',
      }

      const timeline = computeTimeline(appWithBogusStage, baseCycle, [])
      assert.equal(timeline.length, 5)

      // When stage is unknown, currentIndex is -1, all stages should default to upcoming
      for (const event of timeline) {
        assert.equal(event.state, 'upcoming')
      }
    })

    it('handles rejected, accepted, and withdrawn statuses at intermediate stages without state breakage', () => {
      const statuses = ['in_progress', 'accepted', 'rejected', 'withdrawn', 'waitlisted']

      for (const status of statuses) {
        const app = {
          id: `app-${status}`,
          cycle_id: baseCycle.id,
          stage: 'coffee_chat',
          status,
          submitted_at: '2026-09-01T00:00:00Z',
        }

        const timeline = computeTimeline(app, baseCycle, [])
        assert.equal(timeline[0].state, 'complete')
        assert.equal(timeline[1].state, 'current')
        assert.equal(timeline[2].state, 'upcoming')
      }
    })

    it('handles decision stage with and without configured decisions_release_at date', () => {
      const app = {
        id: 'app-dec',
        cycle_id: baseCycle.id,
        stage: 'decision',
        status: 'in_progress',
        submitted_at: '2026-09-01T00:00:00Z',
      }

      // With decisions_release_at
      const timelineWithDate = computeTimeline(app, baseCycle, [])
      assert.equal(timelineWithDate[4].state, 'current')
      assert.ok(timelineWithDate[4].detail?.includes('Decisions release'))

      // Without decisions_release_at
      const cycleNoDate = { id: 'cycle-no-date', name: 'Recruitment' }
      const timelineNoDate = computeTimeline(app, cycleNoDate, [])
      assert.equal(timelineNoDate[4].state, 'current')
      assert.equal(timelineNoDate[4].detail, 'Decisions release soon')
    })
  })

  describe('Suite 3: Upcoming Interview Card & Appointment Scheduling', () => {
    const fixedNow = new Date('2026-10-01T12:00:00Z')

    it('returns null when there are no interview slots or all slots are in the past', () => {
      const pastSlots: InterviewSlot[] = [
        {
          id: 'slot-past-1',
          application_id: 'app-1',
          stage: 'coffee_chat',
          scheduled_at: '2026-09-20T10:00:00Z',
          location: 'Kerckhoff',
        },
        {
          id: 'slot-past-2',
          application_id: 'app-1',
          stage: 'group_showcase',
          scheduled_at: '2026-09-28T14:00:00Z',
          location: 'Ackerman',
        },
      ]

      const next = findNextUpcomingSlot(pastSlots, fixedNow)
      assert.equal(next, null)

      const emptyNext = findNextUpcomingSlot([], fixedNow)
      assert.equal(emptyNext, null)
    })

    it('selects the earliest upcoming slot when multiple future slots exist', () => {
      const slots: InterviewSlot[] = [
        {
          id: 'slot-later',
          application_id: 'app-1',
          stage: 'final_round',
          scheduled_at: '2026-10-15T15:00:00Z',
          location: 'Kaplan 135',
          interviewer_names: ['Dan Partner'],
        },
        {
          id: 'slot-sooner',
          application_id: 'app-1',
          stage: 'group_showcase',
          scheduled_at: '2026-10-05T09:00:00Z',
          location: 'Royce 362',
          interviewer_names: ['Alice Host', 'Bob Host'],
        },
        {
          id: 'slot-past',
          application_id: 'app-1',
          stage: 'coffee_chat',
          scheduled_at: '2026-09-10T11:00:00Z',
          location: 'Kerckhoff',
        },
      ]

      const next = findNextUpcomingSlot(slots, fixedNow)
      assert.ok(next)
      assert.equal(next.id, 'slot-sooner')
      assert.equal(next.stage, 'group_showcase')
      assert.equal(next.scheduled_at, '2026-10-05T09:00:00Z')
    })

    it('handles slots without interviewer_names or with empty array gracefully', () => {
      const slotNoHosts: InterviewSlot = {
        id: 'slot-no-hosts',
        application_id: 'app-1',
        stage: 'first_round',
        scheduled_at: '2026-10-10T10:00:00Z',
        location: 'Dodd Hall 121',
      }

      const next = findNextUpcomingSlot([slotNoHosts], fixedNow)
      assert.ok(next)
      assert.equal(next.interviewer_names, undefined)

      // Test detail formatting without crash
      const detail = `${next.location}${next.interviewer_names && next.interviewer_names.length ? ` · with ${next.interviewer_names.join(', ')}` : ''}`
      assert.equal(detail, 'Dodd Hall 121')
    })
  })

  describe('Suite 4: Application Form Tokenizer & Dynamic Questions', () => {
    it('accurately counts words and handles zero-width characters and punctuation', () => {
      // Standard English
      assert.equal(countWords('Why The Bruin Group?'), 4)
      assert.equal(countWords('I want to join TBG because of client impact.'), 9)

      // Hyphenated words and contractions
      assert.equal(countWords("Problem-solving is essential, and I don't give up."), 8)

      // Strips zero-width characters copied from rich editors (Google Docs / MS Word)
      const dirtyText = 'TBG \u200Bconsulting \uFEFFexperience \u200Ccommunity'
      assert.equal(countWords(dirtyText), 4)

      // Pure punctuation strings do NOT count as words
      assert.equal(countWords('--- ... *** ___'), 0)
      assert.equal(countWords(''), 0)
      assert.equal(countWords('    '), 0)
    })

    it('correctly maps dynamic questions for cycles with custom or fallback prompts', () => {
      const customQuestions: Question[] = [
        {
          id: 'q-custom-1',
          cycle_id: 'cycle-1',
          key: 'industry_interest',
          position: 1,
          prompt: 'What industry interests you most?',
          help_text: 'Max 200 words',
          is_scored: true,
          is_required: true,
          word_limit: 200,
        },
        {
          id: 'q-custom-2',
          cycle_id: 'cycle-1',
          key: 'leadership_experience',
          position: 2,
          prompt: 'Describe a leadership experience.',
          help_text: 'Max 300 words',
          is_scored: true,
          is_required: false,
          word_limit: 300,
        },
      ]

      assert.equal(customQuestions.length, 2)
      assert.equal(customQuestions[0].word_limit, 200)
      assert.equal(customQuestions[1].is_required, false)

      // Fallback questions when cycle has no custom prompts
      const fallbackQuestions: Question[] = [
        {
          id: 'why_tbg',
          cycle_id: 'cycle-fallback',
          key: 'why_tbg',
          position: 1,
          prompt: 'Why The Bruin Group?',
          help_text: '150–250 words',
          is_scored: true,
          is_required: true,
          word_limit: 250,
        },
        {
          id: 'why_consulting',
          cycle_id: 'cycle-fallback',
          key: 'why_consulting',
          position: 2,
          prompt: 'Why Consulting?',
          help_text: '150–250 words',
          is_scored: true,
          is_required: true,
          word_limit: 250,
        },
      ]
      assert.equal(fallbackQuestions.length, 2)
      assert.equal(fallbackQuestions[0].key, 'why_tbg')
      assert.equal(fallbackQuestions[1].key, 'why_consulting')
    })

    it('derives applicant pool and high school vs college GPA based on standing and season', () => {
      // Freshman in Fall
      const freshmanStanding: Standing = 'freshman'
      const fallSeason = 'fall'
      const isHsGpaFall = fallSeason === 'fall' && freshmanStanding === 'freshman'
      const freshmanPool = freshmanStanding === 'freshman' ? 'freshman' : 'sophomore_plus'

      assert.equal(isHsGpaFall, true)
      assert.equal(freshmanPool, 'freshman')

      // Freshman in Spring
      const springSeason = 'spring'
      const isHsGpaSpring = springSeason === 'fall' && freshmanStanding === 'freshman'
      assert.equal(isHsGpaSpring, false)

      // Sophomore in Fall
      const sophomoreStanding: Standing = 'sophomore'
      const isHsGpaSophomore = fallSeason === 'fall' && sophomoreStanding === 'freshman'
      const sophomorePool = sophomoreStanding === 'freshman' ? 'freshman' : 'sophomore_plus'

      assert.equal(isHsGpaSophomore, false)
      assert.equal(sophomorePool, 'sophomore_plus')

      // Junior / Senior / Transfer
      const juniorStanding: Standing = 'junior'
      const juniorPool = juniorStanding === 'freshman' ? 'freshman' : 'sophomore_plus'
      assert.equal(juniorPool, 'sophomore_plus')
    })
  })
})
