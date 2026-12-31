import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readReport, summary, type Report } from './findings'
import { forPart, forPull, steps } from './prompt'
import { features, names, scopeOf, touchesTheApp } from './scope'

const root = new URL('..', import.meta.url).pathname
const files = ['client/src', 'server/src'].flatMap((d) =>
  readdirSync(join(root, d), { recursive: true }).map((f) => `${d}/${f}`).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')))
const ids = async (changed: Record<string, number>, sql = '') => (await scopeOf(root, changed, sql)).features.map((f) => f.feature.id)

test('FEATURES.md keeps up with the code and the brief', () => {
  assert.ok(features.length > 20)
  assert.equal(new Set(features.map((f) => f.id)).size, features.length)
  for (const f of features) {
    for (const c of f.code) assert.ok(files.some((file) => names(c, file)), `${f.id}: no file is called ${c}`)
    for (const n of f.steps) assert.ok(steps.has(n) || (n >= 23 && n <= 30), `${f.id}: the brief has no step ${n}`)
  }
  for (const page of files.filter((f) => f.startsWith('client/src/pages/'))) {
    assert.ok(features.some((f) => f.code.some((c) => names(c, page))), `${page} is new: say which feature it is, in qa/FEATURES.md`)
  }
})

test('a change is traced to the features it can be seen in', async () => {
  assert.deepEqual(await ids({ 'client/src/pages/Team.tsx': 5 }), ['A7'])
  assert.deepEqual(await ids({ 'client/src/components/grading/ScoreScale.tsx': 5 }), ['R6'], 'through what imports it')
  assert.deepEqual(await ids({ 'server/src/routes/sessions.ts': 5 }), ['R3'])
  assert.equal((await ids({ 'client/src/pages/Team.tsx': 5, 'client/src/pages/Cycles.tsx': 50 }))[0], 'A6', 'most changed first')
  assert.ok((await ids({}, '+create or replace function save_application_form(p uuid)')).includes('A5'), 'through the database')
  assert.deepEqual((await scopeOf(root, {}, '+create function nobody_calls_this()')).sqlFunctions, ['nobody_calls_this'])
})

test('what is used everywhere is everywhere, and tests and docs are nowhere', async () => {
  const shared = await scopeOf(root, { 'client/src/components/ui.tsx': 5, 'client/src/index.css': 1 }, '')
  assert.deepEqual([shared.features, shared.shared], [[], ['client/src/components/ui.tsx', 'client/src/index.css']])
  assert.equal(touchesTheApp(await scopeOf(root, { 'docs/a.md': 1, 'server/src/__tests__/a.test.ts': 9, 'qa/seed.ts': 1 }, '')), false)
  assert.equal(touchesTheApp(await scopeOf(root, { 'db/migrations/1.sql': 9 }, '')), true)
})

test('the instructions hold the claims, the steps, the hard rules and every check', async () => {
  const scope = await scopeOf(root, { 'client/src/pages/Team.tsx': 90, 'client/src/pages/Cycles.tsx': 1, 'client/src/components/ui.tsx': 1 }, '')
  const { prompt, checks, target } = forPull({ number: 7, title: 'T', body: 'One.\n\nTwo.', commit: 'abcdef1234' }, scope)
  assert.equal(target, 'pr-7')
  assert.match(prompt, /> One\.\n>\n> Two\./)
  assert.deepEqual(checks.map((c) => c.id), ['claims', 'step 37', 'explore A7', 'nearby', 'everywhere', 'early hint', 'members', 'errors'])
  for (const c of checks) assert.equal(prompt.split(`**${c.id}**: `).length, 2, `${c.id} is there once`)
  for (const h of ['Rules', 'Setup', 'By design', 'Reporting']) assert.match(prompt, new RegExp(`^## ${h}`, 'm'))
  assert.doesNotMatch(prompt, /^### Part/m)

  const part = forPart('D', 'abcdef1234')
  assert.equal(part.checks.length, 13)
  assert.match(part.prompt, /^40\. /m)
  assert.throws(() => forPart('C', 'abc'), /by hand/)
})

test('a report is complete only when every check is answered and every screenshot is there', () => {
  const folder = mkdtempSync(join(tmpdir(), 'qa-test-'))
  const bug = {
    title: 'Lost note', kind: 'bug', feature: 'R6', severity: 'High', steps: ['a'], expected: 'b', actual: 'c',
    screenshots: ['a.png'], seen_twice: true, from_this_change: 'yes',
  } as const
  const report = (checks: Partial<Report['checks'][0]>[], findings: unknown[] = []) => {
    writeFileSync(join(folder, 'findings.json'), JSON.stringify({
      target: 'pr-7', commit: 'abcdef1234', checks: checks.map((c) => ({ id: 'x', what: 'y', result: 'passed', note: '', ...c })), findings,
    }))
    return readReport(folder).problems
  }
  assert.deepEqual(report([{}]), [])
  assert.match(report([{ result: null }])[0], /"x" has no result/)
  assert.match(report([{ result: 'not tested' }])[0], /note must say/)
  assert.match(report([{ result: 'failed', note: 'broke' }])[0], /no findings/)
  assert.match(report([{}], [bug])[0], /there is no a\.png/)
  assert.match(report([{}], [{ ...bug, severity: 'Awful' }])[0], /findings\.0\.severity/)
  assert.match(report([{}], [{ ...bug, feature: 'Z9' }])[0], /findings\.0\.feature/)
  writeFileSync(join(folder, 'a.png'), '')
  assert.deepEqual(report([{}], [{ ...bug, title: 'Small', severity: 'Low' }, bug]), [])
  assert.match(summary(readReport(folder).report!), /2 bugs, 0 opinions\n {2}High +R6 +Lost note\n {2}Low/)
  writeFileSync(join(folder, 'findings.json'), '{')
  assert.match(readReport(folder).problems[0], /can't be read/)
})
