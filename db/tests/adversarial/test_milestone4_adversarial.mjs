import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const STAGE_ORDER = ['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision']
const GENDER_LABELS = { woman: 'Woman', man: 'Man', nonbinary: 'Nonbinary', self_described: 'Self-described', undisclosed: 'Prefer not to say' }
const RACE_LABELS = { asian: 'Asian', black: 'Black', hispanic_latino: 'Hispanic', mena: 'MENA', native_american: 'Native', pacific_islander: 'PI', white: 'White', undisclosed: 'Prefer not to say' }
const FIRST_GEN_LABELS = { yes: 'First-gen', no: 'Not first-gen', undisclosed: 'Prefer not to say' }
const SCHOOL_LABELS = { letters_science: 'L&S', engineering: 'Eng', arts_architecture: 'Arts', music: 'Music', theater_film: 'Film', nursing: 'Nursing' }

function emptyByStage() {
  return { application: {}, coffee_chat: {}, group_showcase: {}, final_round: {}, decision: {} }
}

function buildEmptyAnalytics(cycleId) {
  const zeroStageCounts = { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 }
  return {
    cycleId,
    totalApplicants: 0,
    totalDemographicsSubmitted: 0,
    responseRatePercentage: 0,
    stageCounts: { ...zeroStageCounts },
    stageDemographicCounts: { ...zeroStageCounts },
    retentionRates: { ...zeroStageCounts },
    passThroughRates: { ...zeroStageCounts },
    breakdowns: [],
  }
}

function computeDemographicsPure(cycleId, applications, demographics) {
  if (!cycleId || !applications || applications.length === 0) {
    return buildEmptyAnalytics(cycleId || '')
  }

  const appMap = new Map()
  const stageCounts = { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 }

  for (const app of applications) {
    const stage = app.stage
    appMap.set(app.id, { id: app.id, stage, status: app.status })
    for (const s of STAGE_ORDER) {
      if (STAGE_ORDER.indexOf(stage) >= STAGE_ORDER.indexOf(s)) {
        stageCounts[s]++
      }
    }
  }

  const genderBreakdown = {
    dimension: 'Gender identity',
    categories: ['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'].map(key => ({ key, label: GENDER_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const raceBreakdown = {
    dimension: 'Race / ethnicity',
    categories: ['asian', 'black', 'hispanic_latino', 'mena', 'native_american', 'pacific_islander', 'white', 'undisclosed'].map(key => ({ key, label: RACE_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const firstGenBreakdown = {
    dimension: 'First-generation status',
    categories: ['yes', 'no', 'undisclosed'].map(key => ({ key, label: FIRST_GEN_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const schoolBreakdown = {
    dimension: 'School',
    categories: ['letters_science', 'engineering', 'arts_architecture', 'music', 'theater_film', 'nursing'].map(key => ({ key, label: SCHOOL_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const stageDemographicCounts = { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 }
  const demos = demographics || []

  for (const demo of demos) {
    const app = appMap.get(demo.application_id)
    if (!app) continue
    const appStage = app.stage

    for (const stage of STAGE_ORDER) {
      if (STAGE_ORDER.indexOf(appStage) >= STAGE_ORDER.indexOf(stage)) {
        stageDemographicCounts[stage]++

        const gKey = demo.gender || 'undisclosed'
        genderBreakdown.by_stage[stage][gKey] = (genderBreakdown.by_stage[stage][gKey] ?? 0) + 1

        const fgKey = demo.first_gen || 'undisclosed'
        firstGenBreakdown.by_stage[stage][fgKey] = (firstGenBreakdown.by_stage[stage][fgKey] ?? 0) + 1

        const schKey = demo.school
        if (schKey) {
          schoolBreakdown.by_stage[stage][schKey] = (schoolBreakdown.by_stage[stage][schKey] ?? 0) + 1
        }

        const raceList = Array.isArray(demo.race_ethnicity) && demo.race_ethnicity.length > 0
          ? demo.race_ethnicity
          : ['undisclosed']

        for (const rKey of raceList) {
          raceBreakdown.by_stage[stage][rKey] = (raceBreakdown.by_stage[stage][rKey] ?? 0) + 1
        }
      }
    }
  }

  const totalApps = applications.length
  const responseRate = totalApps > 0 ? (demos.length / totalApps) * 100 : 0

  const retentionRates = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat: stageCounts.application > 0 ? (stageCounts.coffee_chat / stageCounts.application) * 100 : 0,
    group_showcase: stageCounts.application > 0 ? (stageCounts.group_showcase / stageCounts.application) * 100 : 0,
    final_round: stageCounts.application > 0 ? (stageCounts.final_round / stageCounts.application) * 100 : 0,
    decision: stageCounts.application > 0 ? (stageCounts.decision / stageCounts.application) * 100 : 0,
  }

  const passThroughRates = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat: stageCounts.application > 0 ? (stageCounts.coffee_chat / stageCounts.application) * 100 : 0,
    group_showcase: stageCounts.coffee_chat > 0 ? (stageCounts.group_showcase / stageCounts.coffee_chat) * 100 : 0,
    final_round: stageCounts.group_showcase > 0 ? (stageCounts.final_round / stageCounts.group_showcase) * 100 : 0,
    decision: stageCounts.final_round > 0 ? (stageCounts.decision / stageCounts.final_round) * 100 : 0,
  }

  return {
    cycleId,
    totalApplicants: totalApps,
    totalDemographicsSubmitted: demos.length,
    responseRatePercentage: responseRate,
    stageCounts,
    stageDemographicCounts,
    retentionRates,
    passThroughRates,
    breakdowns: [genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown],
  }
}

describe('Empirical Challenger: Demographic Aggregation & Mathematical Integrity', () => {
  it('1. verifies strict monotonicity of stage counts across all 5 stages', () => {
    const apps = [
      { id: '1', stage: 'decision', status: 'accepted' },
      { id: '2', stage: 'decision', status: 'accepted' },
      { id: '3', stage: 'final_round', status: 'in_progress' },
      { id: '4', stage: 'group_showcase', status: 'in_progress' },
      { id: '5', stage: 'coffee_chat', status: 'in_progress' },
      { id: '6', stage: 'application', status: 'in_progress' },
    ]
    const result = computeDemographicsPure('c1', apps, [])
    assert.equal(result.stageCounts.application, 6)
    assert.equal(result.stageCounts.coffee_chat, 5)
    assert.equal(result.stageCounts.group_showcase, 4)
    assert.equal(result.stageCounts.final_round, 3)
    assert.equal(result.stageCounts.decision, 2)
    assert.ok(result.stageCounts.application >= result.stageCounts.coffee_chat)
    assert.ok(result.stageCounts.coffee_chat >= result.stageCounts.group_showcase)
    assert.ok(result.stageCounts.group_showcase >= result.stageCounts.final_round)
    assert.ok(result.stageCounts.final_round >= result.stageCounts.decision)
  })

  it('2. verifies telescoping product of stage-over-stage pass-through rates equals overall retention', () => {
    const apps = [
      { id: '1', stage: 'decision' },
      { id: '2', stage: 'decision' },
      { id: '3', stage: 'final_round' },
      { id: '4', stage: 'group_showcase' },
      { id: '5', stage: 'coffee_chat' },
      { id: '6', stage: 'coffee_chat' },
      { id: '7', stage: 'application' },
      { id: '8', stage: 'application' },
    ]
    const result = computeDemographicsPure('c1', apps, [])
    const p1 = result.passThroughRates.coffee_chat / 100
    const p2 = result.passThroughRates.group_showcase / 100
    const p3 = result.passThroughRates.final_round / 100
    const p4 = result.passThroughRates.decision / 100
    const telescopingProduct = p1 * p2 * p3 * p4 * 100
    assert.ok(Math.abs(telescopingProduct - result.retentionRates.decision) < 1e-9)
  })

  it('3. verifies 100% progression when all candidates reach final decision stage', () => {
    const apps = [{ id: '1', stage: 'decision' }, { id: '2', stage: 'decision' }, { id: '3', stage: 'decision' }]
    const result = computeDemographicsPure('c1', apps, [])
    for (const s of STAGE_ORDER) {
      assert.equal(result.stageCounts[s], 3)
      assert.equal(result.retentionRates[s], 100)
      assert.equal(result.passThroughRates[s], 100)
    }
  })

  it('4. verifies 0% retention and pass-through when 100% of candidates drop at application stage', () => {
    const apps = [{ id: '1', stage: 'application' }, { id: '2', stage: 'application' }]
    const result = computeDemographicsPure('c1', apps, [])
    assert.equal(result.stageCounts.application, 2)
    assert.equal(result.retentionRates.application, 100)
    assert.equal(result.passThroughRates.application, 100)
    for (const s of ['coffee_chat', 'group_showcase', 'final_round', 'decision']) {
      assert.equal(result.stageCounts[s], 0)
      assert.equal(result.retentionRates[s], 0)
      assert.equal(result.passThroughRates[s], 0)
    }
  })

  it('5. correctly aggregates candidates selecting multiple races across stages', () => {
    const apps = [{ id: 'a1', stage: 'decision' }, { id: 'a2', stage: 'coffee_chat' }]
    const demos = [
      { application_id: 'a1', gender: 'woman', race_ethnicity: ['asian', 'black', 'white'], first_gen: 'yes', school: 'letters_science' },
      { application_id: 'a2', gender: 'man', race_ethnicity: ['asian', 'hispanic_latino'], first_gen: 'no', school: 'engineering' },
    ]
    const result = computeDemographicsPure('c1', apps, demos)
    const race = result.breakdowns.find(b => b.dimension === 'Race / ethnicity')
    assert.equal(race.by_stage.application.asian, 2)
    assert.equal(race.by_stage.coffee_chat.asian, 2)
    assert.equal(race.by_stage.group_showcase.asian, 1)
    assert.equal(race.by_stage.final_round.asian, 1)
    assert.equal(race.by_stage.decision.asian, 1)
    assert.equal(race.by_stage.application.black, 1)
    assert.equal(race.by_stage.decision.black, 1)
    assert.equal(race.by_stage.application.hispanic_latino, 1)
    assert.equal(race.by_stage.coffee_chat.hispanic_latino, 1)
    assert.equal(race.by_stage.group_showcase.hispanic_latino ?? 0, 0)
    assert.equal(race.by_stage.decision.hispanic_latino ?? 0, 0)
  })

  it('6. handles empty array, null, undefined, and explicit undisclosed race choices', () => {
    const apps = [{ id: 'a1', stage: 'decision' }, { id: 'a2', stage: 'decision' }, { id: 'a3', stage: 'decision' }, { id: 'a4', stage: 'decision' }]
    const demos = [
      { application_id: 'a1', race_ethnicity: [] },
      { application_id: 'a2', race_ethnicity: null },
      { application_id: 'a3', race_ethnicity: undefined },
      { application_id: 'a4', race_ethnicity: ['undisclosed'] },
    ]
    const result = computeDemographicsPure('c1', apps, demos)
    const race = result.breakdowns.find(b => b.dimension === 'Race / ethnicity')
    assert.equal(race.by_stage.application.undisclosed, 4)
    assert.equal(race.by_stage.decision.undisclosed, 4)
    for (const r of ['asian', 'black', 'hispanic_latino', 'mena', 'native_american', 'pacific_islander', 'white']) {
      assert.equal(race.by_stage.application[r] ?? 0, 0)
      assert.equal(race.by_stage.decision[r] ?? 0, 0)
    }
  })

  it('7. verifies exact category conservation for Gender and First-Gen at every stage', () => {
    const apps = [
      { id: '1', stage: 'decision' },
      { id: '2', stage: 'final_round' },
      { id: '3', stage: 'group_showcase' },
      { id: '4', stage: 'coffee_chat' },
      { id: '5', stage: 'application' },
    ]
    const demos = [
      { application_id: '1', gender: 'woman', first_gen: 'yes' },
      { application_id: '2', gender: 'man', first_gen: 'no' },
      { application_id: '3', gender: 'nonbinary', first_gen: 'undisclosed' },
      { application_id: '4', gender: 'self_described', first_gen: 'yes' },
      { application_id: '5', gender: 'undisclosed', first_gen: 'no' },
    ]
    const result = computeDemographicsPure('c1', apps, demos)
    const gender = result.breakdowns.find(b => b.dimension === 'Gender identity')
    const firstGen = result.breakdowns.find(b => b.dimension === 'First-generation status')
    for (const stage of STAGE_ORDER) {
      const expectedCount = result.stageDemographicCounts[stage]
      const genderSum = Object.values(gender.by_stage[stage]).reduce((s, v) => s + v, 0)
      assert.equal(genderSum, expectedCount)
      const fgSum = Object.values(firstGen.by_stage[stage]).reduce((s, v) => s + v, 0)
      assert.equal(fgSum, expectedCount)
    }
  })

  it('8. handles 0 applicants without throw, NaN, or Infinity', () => {
    const result = computeDemographicsPure('empty-cycle', [], [])
    assert.equal(result.totalApplicants, 0)
    assert.equal(result.totalDemographicsSubmitted, 0)
    assert.equal(result.responseRatePercentage, 0)
    for (const s of STAGE_ORDER) {
      assert.equal(result.stageCounts[s], 0)
      assert.equal(result.stageDemographicCounts[s], 0)
      assert.equal(result.retentionRates[s], 0)
      assert.equal(result.passThroughRates[s], 0)
      assert.ok(!Number.isNaN(result.retentionRates[s]))
      assert.ok(!Number.isNaN(result.passThroughRates[s]))
    }
  })

  it('9. handles applicants with 0 demographic surveys submitted', () => {
    const apps = [{ id: '1', stage: 'decision' }, { id: '2', stage: 'group_showcase' }]
    const result = computeDemographicsPure('c1', apps, [])
    assert.equal(result.totalApplicants, 2)
    assert.equal(result.totalDemographicsSubmitted, 0)
    assert.equal(result.responseRatePercentage, 0)
    assert.equal(result.stageCounts.application, 2)
    assert.equal(result.stageCounts.decision, 1)
    for (const s of STAGE_ORDER) {
      assert.equal(result.stageDemographicCounts[s], 0)
    }
  })

  it('10. verifies visual stacked bar proportions sum to 100% under multi-select race responses', () => {
    const apps = [{ id: '1', stage: 'application' }, { id: '2', stage: 'application' }]
    const demos = [
      { application_id: '1', race_ethnicity: ['asian', 'white', 'black'] },
      { application_id: '2', race_ethnicity: ['hispanic_latino'] },
    ]
    const result = computeDemographicsPure('c1', apps, demos)
    const raceBreakdown = result.breakdowns.find(b => b.dimension === 'Race / ethnicity')
    const stageCounts = raceBreakdown.by_stage.application
    const categorySum = Object.values(stageCounts).reduce((acc, c) => acc + c, 0) || 1
    assert.equal(categorySum, 4)
    let totalPct = 0
    for (const cat of raceBreakdown.categories) {
      const count = stageCounts[cat.key] ?? 0
      if (count > 0) totalPct += (count / categorySum) * 100
    }
    assert.ok(Math.abs(totalPct - 100) < 1e-6)
  })

  it('11. executes 1,000 randomized cycle scenarios without numerical instability or invariant violations', () => {
    const genders = ['woman', 'man', 'nonbinary', 'self_described', 'undisclosed', null, undefined]
    const races = ['asian', 'black', 'hispanic_latino', 'mena', 'native_american', 'pacific_islander', 'white', 'undisclosed']
    const firstGens = ['yes', 'no', 'undisclosed', null, undefined]
    const schools = ['letters_science', 'engineering', 'arts_architecture', 'music', 'theater_film', 'nursing', null, undefined]

    for (let trial = 0; trial < 1000; trial++) {
      const numApps = Math.floor(Math.random() * 80)
      const apps = []
      const demos = []

      for (let i = 0; i < numApps; i++) {
        const stage = STAGE_ORDER[Math.floor(Math.random() * STAGE_ORDER.length)]
        const appId = 'app-' + trial + '-' + i
        apps.push({ id: appId, stage, status: 'in_progress' })

        if (Math.random() < 0.8) {
          const numRaces = Math.floor(Math.random() * 4)
          const selectedRaces = []
          for (let r = 0; r < numRaces; r++) {
            const rChoice = races[Math.floor(Math.random() * races.length)]
            if (!selectedRaces.includes(rChoice)) selectedRaces.push(rChoice)
          }

          demos.push({
            application_id: appId,
            gender: genders[Math.floor(Math.random() * genders.length)],
            race_ethnicity: selectedRaces,
            first_gen: firstGens[Math.floor(Math.random() * firstGens.length)],
            school: schools[Math.floor(Math.random() * schools.length)],
          })
        }
      }

      const result = computeDemographicsPure('fuzz-' + trial, apps, demos)
      if (numApps === 0) {
        assert.equal(result.totalApplicants, 0)
        continue
      }

      assert.equal(result.totalApplicants, numApps)
      for (let s = 0; s < STAGE_ORDER.length - 1; s++) {
        const cS = STAGE_ORDER[s]
        const nS = STAGE_ORDER[s + 1]
        assert.ok(result.stageCounts[cS] >= result.stageCounts[nS])
        assert.ok(result.stageDemographicCounts[cS] >= result.stageDemographicCounts[nS])
      }

      for (const s of STAGE_ORDER) {
        assert.ok(!Number.isNaN(result.retentionRates[s]))
        assert.ok(!Number.isNaN(result.passThroughRates[s]))
        assert.ok(result.retentionRates[s] >= 0 && result.retentionRates[s] <= 100)
        assert.ok(result.passThroughRates[s] >= 0 && result.passThroughRates[s] <= 100)
      }

      const gender = result.breakdowns.find(b => b.dimension === 'Gender identity')
      const firstGen = result.breakdowns.find(b => b.dimension === 'First-generation status')
      for (const s of STAGE_ORDER) {
        const gSum = Object.values(gender.by_stage[s]).reduce((acc, v) => acc + v, 0)
        const fgSum = Object.values(firstGen.by_stage[s]).reduce((acc, v) => acc + v, 0)
        assert.equal(gSum, result.stageDemographicCounts[s])
        assert.equal(fgSum, result.stageDemographicCounts[s])
      }
    }
  })
})
