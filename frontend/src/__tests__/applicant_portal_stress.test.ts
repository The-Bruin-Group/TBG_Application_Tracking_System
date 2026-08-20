/**
 * Milestone 3 Adversarial Stress Testing Suite
 * Focus: Dynamic Form Behavior, Submission Handling, API Layer, and Edge Cases
 *
 * Targets:
 *  - frontend/src/pages/ApplicationForm.tsx logic & validation
 *  - frontend/src/pages/ApplicantProgress.tsx timeline & slot logic
 *  - frontend/src/api/applications.ts submission, transformation, queries
 */

import {
  STAGE_ORDER,
  type ApplicantPool,
  type Application,
  type ApplicationStatus,
  type FirstGen,
  type Gender,
  type GpaType,
  type HearAbout,
  type RaceEthnicity,
  type School,
  type Standing,
  type TimelineEvent,
} from '../types/index.ts'

import type { Question, ApplicationSubmissionPayload } from '../api/applications.ts'

// ---------------------------------------------------------------------------
// 1. Word Count & Unicode Cleaning Logic (Mirror of ApplicationForm.tsx)
// ---------------------------------------------------------------------------
export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

export function dbWordCount(text: string): number {
  return (text ?? '').trim().split(/\s+/).filter(Boolean).length
}

// ---------------------------------------------------------------------------
// 2. Standing and Pool Derivation Logic
// ---------------------------------------------------------------------------
export function derivePool(standing: Standing): ApplicantPool {
  return standing === 'freshman' ? 'freshman' : 'sophomore_plus'
}

export function deriveGpaType(season: 'fall' | 'winter' | 'spring' | undefined, standing: Standing | ''): GpaType {
  const isHsGpa = season === 'fall' && standing === 'freshman'
  return isHsGpa ? 'high_school' : 'college'
}

// ---------------------------------------------------------------------------
// 3. Demographics Multi-Select Selection Logic
// ---------------------------------------------------------------------------
export function updateRaceEthnicitySelection(
  current: RaceEthnicity[],
  optionValue: RaceEthnicity,
  checked: boolean,
): RaceEthnicity[] {
  let updated: RaceEthnicity[]
  if (optionValue === 'undisclosed') {
    updated = checked ? ['undisclosed'] : []
  } else if (checked) {
    updated = [...current.filter((r) => r !== 'undisclosed'), optionValue]
  } else {
    updated = current.filter((r) => r !== optionValue)
  }
  return updated.length ? updated : ['undisclosed']
}

// ---------------------------------------------------------------------------
// 4. Dynamic Prompts vs Fallback Questions Logic
// ---------------------------------------------------------------------------
export function getEffectiveQuestions(
  dynamicQuestions: Question[] | null | undefined,
  cycleId?: string,
): Question[] {
  if (dynamicQuestions && dynamicQuestions.length > 0) return dynamicQuestions
  return [
    {
      id: 'why_tbg',
      cycle_id: cycleId ?? '',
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
      cycle_id: cycleId ?? '',
      key: 'why_consulting',
      position: 2,
      prompt: 'Why Consulting?',
      help_text: '150–250 words',
      is_scored: true,
      is_required: true,
      word_limit: 250,
    },
  ]
}

export function validateEssays(
  questions: Question[],
  responses: Record<string, string>,
): boolean {
  return questions.every((q) => {
    const answer = responses[q.id] ?? responses[q.key] ?? ''
    const words = countWords(answer)
    const maxLimit = q.word_limit || 250
    if (q.is_required) {
      return words >= 1 && words <= maxLimit
    }
    return words <= maxLimit
  })
}

// ---------------------------------------------------------------------------
// 5. Deadline Logic
// ---------------------------------------------------------------------------
export function checkIsPastDeadline(cycleDeadline?: string, currentTime?: Date): boolean {
  if (!cycleDeadline) return false
  const now = currentTime ?? new Date()
  return now >= new Date(cycleDeadline)
}

// ---------------------------------------------------------------------------
// 6. Pre-fill State Transformation
// ---------------------------------------------------------------------------
export function mapExistingAppToForm(existingApp: Application) {
  const form = {
    first_name: existingApp.first_name ?? '',
    middle_name: existingApp.middle_name ?? '',
    last_name: existingApp.last_name ?? '',
    email: existingApp.email ?? '',
    phone: existingApp.phone ?? '',
    grad_year: existingApp.grad_year ?? 2028,
    standing: existingApp.standing ?? '',
    majors: existingApp.majors ?? existingApp.major ?? '',
    minor: existingApp.minor ?? '',
    gpa: existingApp.gpa ?? 0,
    hear_about: existingApp.hear_about ?? [],
    additional_comments: existingApp.additional_comments ?? '',
    resume_filename: existingApp.resume_filename ?? '',
    resume_preview_url: existingApp.resume_url ?? '',
    name_blocked_resume_filename: existingApp.name_blocked_resume_filename ?? '',
    name_blocked_resume_preview_url: existingApp.name_blocked_resume_url ?? '',
    headshot_filename: existingApp.headshot_filename ?? '',
    gender: existingApp.demographics?.gender ?? 'undisclosed',
    race_ethnicity: existingApp.demographics?.race_ethnicity ?? ['undisclosed'],
    first_gen: existingApp.demographics?.first_gen ?? 'undisclosed',
    school: existingApp.demographics?.school ?? 'letters_science',
  }

  const respMap: Record<string, string> = {}
  for (const r of existingApp.responses) {
    if (r.prompt_id) respMap[r.prompt_id] = r.answer
  }

  return { form, respMap }
}

// ---------------------------------------------------------------------------
// 7. Timeline Generation Logic (Mirror of api/applications.ts getTimeline)
// ---------------------------------------------------------------------------
export function buildTimeline(
  app: { stage: string; submitted_at: string },
  cycle: { decisions_release_at?: string } | null,
  slots: { stage: string; scheduled_at: string; location: string; interviewer_names: string[] }[],
): TimelineEvent[] {
  const currentIndex = STAGE_ORDER.indexOf(app.stage as any)

  return STAGE_ORDER.map((stage, i): TimelineEvent => {
    const slot = slots.find((s) => s.stage === stage)
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (slot) {
      occurred_at = slot.scheduled_at
      detail = `${slot.location}${slot.interviewer_names.length ? ` · with ${slot.interviewer_names.join(', ')}` : ''}`
    } else if (stage === 'decision' && state === 'current') {
      detail = cycle?.decisions_release_at
        ? `Decisions release ${new Date(cycle.decisions_release_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`
        : 'Decisions release soon'
    }

    return { stage, state, occurred_at, detail }
  })
}

// ---------------------------------------------------------------------------
// 8. Test Runner Engine
// ---------------------------------------------------------------------------
let passed = 0
let failed = 0
const failures: string[] = []

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    passed++
    console.log(`  ✓ [PASS] ${testName}`)
  } else {
    failed++
    const msg = `  ✗ [FAIL] ${testName}${detail ? ` — ${detail}` : ''}`
    console.error(msg)
    failures.push(msg)
  }
}

function assertEqual<T>(actual: T, expected: T, testName: string) {
  const isEq = JSON.stringify(actual) === JSON.stringify(expected)
  if (isEq) {
    passed++
    console.log(`  ✓ [PASS] ${testName}`)
  } else {
    failed++
    const msg = `  ✗ [FAIL] ${testName}\n      Expected: ${JSON.stringify(expected)}\n      Actual:   ${JSON.stringify(actual)}`
    console.error(msg)
    failures.push(msg)
  }
}

export function runAllStressTests() {
  console.log('\n===============================================================')
  console.log('TBG ATS — Milestone 3 Adversarial Stress Testing Suite')
  console.log('===============================================================\n')

  // -------------------------------------------------------------------------
  // SUITE 1: Word Count Validation, Unicode & Edge Cases
  // -------------------------------------------------------------------------
  console.log('--- SUITE 1: Word Count & Text Normalization Stress Tests ---')

  assertEqual(countWords(''), 0, '1.1 Empty string returns 0 words')
  assertEqual(countWords('   \n\t  \r\n '), 0, '1.2 Whitespace-only returns 0 words')
  assertEqual(countWords('Hello world'), 2, '1.3 Simple two words')
  assertEqual(countWords('This is a test of the Bruin Group ATS form.'), 10, '1.4 Punctuation-terminated sentence')
  assertEqual(countWords("Don't worry, it's state-of-the-art and user-friendly."), 6, "1.5 Contractions & hyphenated words (Don't, it's, state-of-the-art, and, user-friendly)")
  assertEqual(countWords('Café résumé naïve über façade'), 5, '1.6 Accented unicode letters recognized as words')
  assertEqual(countWords('Zero\u200Bwidth\u200Cspaces\u200Dtest\uFEFFdone'), 1, '1.7 Zero-width characters stripped (ZWSP, ZWNJ, ZWJ, BOM collapses contiguous text)')
  assertEqual(countWords('Zero \u200Bwidth \u200Cspaces \u200Dtest \uFEFFdone'), 5, '1.8 Zero-width characters with whitespace correctly parsed as 5 words')
  assertEqual(countWords('c\u200Bafé'), 1, '1.9 Internal zero-width space in café correctly leaves 1 word')
  assertEqual(countWords('--- ••• *** ——— !!! ???'), 0, '1.10 Punctuation/symbols only return 0 words')
  assertEqual(countWords('Word1—Word2'), 2, '1.11 Em-dash separated words without space counted as 2 words')
  assertEqual(countWords('GPA: 3.95 with 100% attendance in 2026'), 7, '1.12 Numbers and alphanumeric tokens counted properly (GPA, 3.95, with, 100, attendance, in, 2026)')
  assertEqual(countWords('🚀 🔥 👨‍💻 🌟'), 0, '1.13 Emoji-only strings return 0 words')
  assertEqual(countWords('Great applicant! 🚀 Very excited to join TBG.'), 7, '1.14 Mixed text and emoji properly counted')

  // Boundary stress: exactly at limit, 1 below, 1 above
  const exact250Words = Array.from({ length: 250 }, (_, i) => `word${i + 1}`).join(' ')
  const exact251Words = Array.from({ length: 251 }, (_, i) => `word${i + 1}`).join(' ')

  assertEqual(countWords(exact250Words), 250, '1.15 Generates and accurately counts exactly 250 words')
  assertEqual(countWords(exact251Words), 251, '1.16 Generates and accurately counts exactly 251 words')

  const qRequired: Question = {
    id: 'q1',
    cycle_id: 'c1',
    key: 'q1',
    position: 1,
    prompt: 'Prompt 1',
    is_scored: true,
    is_required: true,
    word_limit: 250,
  }

  const qOptional: Question = {
    id: 'q2',
    cycle_id: 'c1',
    key: 'q2',
    position: 2,
    prompt: 'Prompt 2',
    is_scored: false,
    is_required: false,
    word_limit: 100,
  }

  assert(validateEssays([qRequired], { q1: exact250Words }), '1.17 Required question at exact limit (250/250) passes')
  assert(!validateEssays([qRequired], { q1: exact251Words }), '1.18 Required question over limit (251/250) fails')
  assert(!validateEssays([qRequired], { q1: '' }), '1.19 Required question empty (0 words) fails')
  assert(!validateEssays([qRequired], { q1: '   ' }), '1.20 Required question whitespace-only fails')
  assert(validateEssays([qOptional], { q2: '' }), '1.21 Optional question empty (0 words) passes')
  assert(validateEssays([qOptional], { q2: 'Here is some short text' }), '1.22 Optional question within limit passes')
  assert(!validateEssays([qOptional], { q2: exact250Words }), '1.23 Optional question over limit (250/100) fails')

  // -------------------------------------------------------------------------
  // SUITE 2: Dynamic Prompts vs Fallback Questions
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 2: Dynamic Prompts vs Fallback Questions ---')

  const fallbackQuestions = getEffectiveQuestions([])
  assertEqual(fallbackQuestions.length, 2, '2.1 Fallback generates 2 default questions when dynamic list is empty')
  assertEqual(fallbackQuestions[0].id, 'why_tbg', '2.2 First fallback question id is why_tbg')
  assertEqual(fallbackQuestions[1].id, 'why_consulting', '2.3 Second fallback question id is why_consulting')
  assertEqual(fallbackQuestions[0].word_limit, 250, '2.4 Fallback word limit is 250')

  const dynamicCustom: Question[] = [
    {
      id: 'custom_1',
      cycle_id: 'cycle_uuid',
      key: 'leadership_exp',
      position: 1,
      prompt: 'Describe a leadership challenge',
      help_text: 'Max 300 words',
      is_scored: true,
      is_required: true,
      word_limit: 300,
    },
    {
      id: 'custom_2',
      cycle_id: 'cycle_uuid',
      key: 'case_interest',
      position: 2,
      prompt: 'Which industry vertical interests you most?',
      help_text: 'Max 200 words',
      is_scored: true,
      is_required: false,
      word_limit: 200,
    },
  ]

  const resolvedQuestions = getEffectiveQuestions(dynamicCustom, 'cycle_uuid')
  assertEqual(resolvedQuestions.length, 2, '2.5 Dynamic questions properly override fallback')
  assertEqual(resolvedQuestions[0].id, 'custom_1', '2.6 Dynamic question id retained')
  assertEqual(resolvedQuestions[0].word_limit, 300, '2.7 Dynamic word limit 300 honored')

  // Response mapping fallback to key if id not found
  const respMappedByKey = { leadership_exp: 'I led a student organization with 50 members.' }
  assert(validateEssays([dynamicCustom[0]], respMappedByKey), '2.8 Answer lookup by question key succeeds when id key is absent')

  // -------------------------------------------------------------------------
  // SUITE 3: Standing and Pool Derivation & GPA Type Logic
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 3: Standing, Pool Derivation & GPA Logic ---')

  assertEqual(derivePool('freshman'), 'freshman', '3.1 Freshman standing derives freshman pool')
  assertEqual(derivePool('sophomore'), 'sophomore_plus', '3.2 Sophomore standing derives sophomore_plus pool')
  assertEqual(derivePool('junior'), 'sophomore_plus', '3.3 Junior standing derives sophomore_plus pool')
  assertEqual(derivePool('senior'), 'sophomore_plus', '3.4 Senior standing derives sophomore_plus pool')

  assertEqual(deriveGpaType('fall', 'freshman'), 'high_school', '3.5 Fall cycle + Freshman -> High School GPA')
  assertEqual(deriveGpaType('fall', 'sophomore'), 'college', '3.6 Fall cycle + Sophomore -> College GPA')
  assertEqual(deriveGpaType('fall', 'junior'), 'college', '3.7 Fall cycle + Junior -> College GPA')
  assertEqual(deriveGpaType('fall', 'senior'), 'college', '3.8 Fall cycle + Senior -> College GPA')
  assertEqual(deriveGpaType('winter', 'freshman'), 'college', '3.9 Winter cycle + Freshman -> College GPA')
  assertEqual(deriveGpaType('spring', 'freshman'), 'college', '3.10 Spring cycle + Freshman -> College GPA')
  assertEqual(deriveGpaType(undefined, 'freshman'), 'college', '3.11 Undefined cycle + Freshman -> College GPA')

  // GPA numeric bounds and rounding
  const rawGpa1 = 3.856
  const rawGpa2 = 4.0
  const rawGpa3 = 3.999
  assertEqual(Number(rawGpa1.toFixed(2)), 3.86, '3.12 3.856 rounds to 3.86')
  assertEqual(Number(rawGpa2.toFixed(2)), 4.0, '3.13 4.0 preserves 4')
  assertEqual(Number(rawGpa3.toFixed(2)), 4.0, '3.14 3.999 rounds to 4.00')

  // -------------------------------------------------------------------------
  // SUITE 4: Optional Demographics Multi-Select Logic
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 4: Demographics Multi-Select Logic ---')

  let currentRace: RaceEthnicity[] = ['undisclosed']

  // Select 'asian'
  currentRace = updateRaceEthnicitySelection(currentRace, 'asian', true)
  assertEqual(currentRace, ['asian'], "4.1 Selecting 'asian' removes 'undisclosed'")

  // Select 'hispanic_latino' (multi-select)
  currentRace = updateRaceEthnicitySelection(currentRace, 'hispanic_latino', true)
  assertEqual(currentRace, ['asian', 'hispanic_latino'], "4.2 Selecting second category adds it to list")

  // Select 'undisclosed'
  currentRace = updateRaceEthnicitySelection(currentRace, 'undisclosed', true)
  assertEqual(currentRace, ['undisclosed'], "4.3 Selecting 'undisclosed' resets array to ['undisclosed']")

  // Select 'white', then unselect 'white'
  currentRace = updateRaceEthnicitySelection(currentRace, 'white', true)
  assertEqual(currentRace, ['white'], "4.4 Selecting 'white' works")
  currentRace = updateRaceEthnicitySelection(currentRace, 'white', false)
  assertEqual(currentRace, ['undisclosed'], "4.5 Unselecting all races defaults safely to ['undisclosed']")

  // -------------------------------------------------------------------------
  // SUITE 5: Pre-fill Application Mapping & Update Handling
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 5: Application Pre-fill & Transformation ---')

  const sampleExistingApp: Application = {
    id: 'app_123',
    applicant_id: 'user_456',
    full_name: 'Jordan M Ellis',
    first_name: 'Jordan',
    middle_name: 'M',
    last_name: 'Ellis',
    email: 'jordan@ucla.edu',
    phone: '310-555-0199',
    grad_year: 2027,
    standing: 'sophomore',
    major: 'Business Economics',
    majors: 'Business Economics',
    minor: 'Accounting',
    gpa: 3.88,
    gpa_type: 'college',
    hear_about: ['friend', 'tbg_event'],
    additional_comments: 'Excited for TBG!',
    resume_filename: 'jordan_resume.pdf',
    resume_url: 'resumes/app_123/resume.pdf',
    name_blocked_resume_filename: 'jordan_blocked.pdf',
    name_blocked_resume_url: 'resumes/app_123/name_blocked.pdf',
    headshot_filename: 'jordan_photo.jpg',
    submitted_at: '2026-09-01T12:00:00Z',
    stage: 'application',
    status: 'in_progress',
    responses: [
      { prompt_id: 'why_tbg', prompt: 'Why TBG?', answer: 'I want to grow as a leader and consultant.' },
      { prompt_id: 'why_consulting', prompt: 'Why Consulting?', answer: 'Problem solving drives me.' },
    ],
    assigned_reviewer_ids: [],
    demographics: {
      gender: 'man',
      race_ethnicity: ['asian'],
      first_gen: 'yes',
      school: 'letters_science',
    },
  }

  const { form: prefilledForm, respMap } = mapExistingAppToForm(sampleExistingApp)
  assertEqual(prefilledForm.first_name, 'Jordan', '5.1 First name pre-filled correctly')
  assertEqual(prefilledForm.middle_name, 'M', '5.2 Middle name pre-filled correctly')
  assertEqual(prefilledForm.standing, 'sophomore', '5.3 Standing pre-filled correctly')
  assertEqual(prefilledForm.majors, 'Business Economics', '5.4 Majors pre-filled correctly')
  assertEqual(prefilledForm.resume_filename, 'jordan_resume.pdf', '5.5 Resume filename preserved')
  assertEqual(prefilledForm.resume_preview_url, 'resumes/app_123/resume.pdf', '5.6 Resume storage URL preserved')
  assertEqual(prefilledForm.gender, 'man', '5.7 Gender demographic pre-filled')
  assertEqual(prefilledForm.race_ethnicity, ['asian'], '5.8 Race demographic pre-filled')
  assertEqual(respMap['why_tbg'], 'I want to grow as a leader and consultant.', '5.9 Response for why_tbg mapped')
  assertEqual(respMap['why_consulting'], 'Problem solving drives me.', '5.10 Response for why_consulting mapped')

  // -------------------------------------------------------------------------
  // SUITE 6: Deadline Expiration Logic
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 6: Deadline Expiration Logic ---')

  const deadline = '2026-09-30T23:59:59Z'
  const beforeDeadline = new Date('2026-09-15T12:00:00Z')
  const atDeadline = new Date('2026-09-30T23:59:59Z')
  const afterDeadline = new Date('2026-10-01T08:00:00Z')

  assert(!checkIsPastDeadline(deadline, beforeDeadline), '6.1 Before deadline returns false (open)')
  assert(checkIsPastDeadline(deadline, atDeadline), '6.2 Exactly at deadline returns true (closed)')
  assert(checkIsPastDeadline(deadline, afterDeadline), '6.3 After deadline returns true (closed)')
  assert(!checkIsPastDeadline(undefined, afterDeadline), '6.4 Undefined deadline returns false (open)')

  // -------------------------------------------------------------------------
  // SUITE 7: Payload Construction & Transformation Integrity
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 7: Submission Payload Construction ---')

  const payload: ApplicationSubmissionPayload = {
    cycle_id: 'cycle_1',
    applicant_id: 'user_1',
    first_name: '  Alex  ',
    middle_name: '   ',
    last_name: '  Taylor ',
    email: ' Alex.Taylor@UCLA.EDU ',
    phone: '  310-555-1234 ',
    grad_year: 2028,
    standing: 'freshman',
    majors: '  Computer Science  ',
    minor: '   ',
    gpa: 3.948,
    gpa_type: 'high_school',
    hear_about: ['eaf', 'social_media'],
    additional_comments: '  Excited!  ',
    responses: [
      { prompt_id: 'q1', prompt: 'Why TBG?', answer: 'I want to learn. ' },
    ],
    resume_filename: 'resume.pdf',
    resume_url: 'resumes/app_1/resume.pdf',
    name_blocked_resume_filename: 'name_blocked.pdf',
    name_blocked_resume_url: 'resumes/app_1/name_blocked.pdf',
    headshot_filename: 'photo.jpg',
    demographics: {
      gender: 'nonbinary',
      race_ethnicity: ['asian', 'white'],
      first_gen: 'no',
      school: 'engineering',
    },
  }

  // Sanitize transformations as in createApplication
  const sanitized = {
    cycle_id: payload.cycle_id,
    applicant_id: payload.applicant_id,
    first_name: payload.first_name.trim(),
    middle_name: payload.middle_name?.trim() || null,
    last_name: payload.last_name.trim(),
    email: payload.email.trim().toLowerCase(),
    phone: payload.phone?.trim() || null,
    grad_year: payload.grad_year,
    standing: payload.standing,
    pool: derivePool(payload.standing),
    majors: payload.majors.trim(),
    minor: payload.minor?.trim() || null,
    gpa: Number(payload.gpa.toFixed(2)),
    gpa_type: payload.gpa_type,
    hear_about: payload.hear_about ?? [],
    stage: 'application',
    status: 'in_progress',
  }

  assertEqual(sanitized.first_name, 'Alex', '7.1 First name trimmed')
  assertEqual(sanitized.middle_name, null, '7.2 Whitespace middle name converted to null')
  assertEqual(sanitized.email, 'alex.taylor@ucla.edu', '7.3 Email trimmed and lowercased')
  assertEqual(sanitized.phone, '310-555-1234', '7.4 Phone trimmed')
  assertEqual(sanitized.pool, 'freshman', '7.5 Freshman pool correctly assigned')
  assertEqual(sanitized.gpa, 3.95, '7.6 GPA rounded to 2 decimal places (3.95)')
  assertEqual(sanitized.minor, null, '7.7 Whitespace minor converted to null')
  assertEqual(sanitized.stage, 'application', '7.8 Initial stage is application')
  assertEqual(sanitized.status, 'in_progress', '7.9 Initial status is in_progress')

  // -------------------------------------------------------------------------
  // SUITE 8: Timeline Generation & Privacy Verification
  // -------------------------------------------------------------------------
  console.log('\n--- SUITE 8: Timeline Generation & Privacy Verification ---')

  const sampleAppStage = { stage: 'coffee_chat', submitted_at: '2026-09-01T12:00:00Z' }
  const sampleCycle = { decisions_release_at: '2026-10-15T18:00:00Z' }
  const sampleSlots = [
    {
      stage: 'coffee_chat',
      scheduled_at: '2026-09-10T15:00:00Z',
      location: 'Kerckhoff Coffee House',
      interviewer_names: ['Marcus Webb', 'Elena Rostova'],
    },
  ]

  const timeline = buildTimeline(sampleAppStage, sampleCycle, sampleSlots)
  assertEqual(timeline.length, 5, '8.1 Timeline contains all 5 recruitment stages')
  assertEqual(timeline[0].state, 'complete', '8.2 Application stage is marked complete')
  assertEqual(timeline[0].detail, 'Application received', '8.3 Application detail says "Application received"')
  assertEqual(timeline[1].state, 'current', '8.4 Coffee chat stage is marked current')
  assertEqual(timeline[1].detail, 'Kerckhoff Coffee House · with Marcus Webb, Elena Rostova', '8.5 Coffee chat slot details formatted')
  assertEqual(timeline[2].state, 'upcoming', '8.6 Group showcase marked upcoming')
  assertEqual(timeline[3].state, 'upcoming', '8.7 Final round marked upcoming')
  assertEqual(timeline[4].state, 'upcoming', '8.8 Decision stage marked upcoming')

  // Verify zero score / reviewer leak for non-scheduled stages
  const hasRawScores = timeline.some((t) => JSON.stringify(t).includes('score') || JSON.stringify(t).includes('grade'))
  assert(!hasRawScores, '8.9 Zero internal rubric scores or grades present in timeline structure')

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  console.log('\n===============================================================')
  console.log(`Stress Test Results: ${passed} Passed, ${failed} Failed`)
  console.log('===============================================================')

  if (failed > 0) {
    console.error('\nFailures encountered:')
    failures.forEach((f) => console.error(f))
    process.exit(1)
  }
}

// Run tests when invoked directly
runAllStressTests()
