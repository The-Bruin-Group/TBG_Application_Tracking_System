import { existsSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { features } from './scope'

/** The one format a tester reports in, and what makes a report complete. */

const text = z.string().trim().min(1)
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low'] as const

const Check = z.strictObject({
  id: text,
  what: text,
  result: z.enum(['passed', 'failed', 'not tested']).nullable(),
  note: z.string(),
})
export type Check = z.infer<typeof Check>

const Finding = z.strictObject({
  title: text,
  kind: z.enum(['bug', 'opinion']),
  feature: z.enum(features.map((f) => f.id)),
  severity: z.enum(SEVERITIES),
  steps: z.array(text).min(1),
  expected: text,
  actual: text,
  screenshots: z.array(text),
  seen_twice: z.boolean(),
  from_this_change: z.enum(['yes', 'no', 'unsure']),
})

const Report = z.strictObject({ target: text, commit: text, checks: z.array(Check).min(1), findings: z.array(Finding) })
export type Report = z.infer<typeof Report>

/** What is missing or wrong in the report in this folder, and the report if it can be read. */
export function readReport(folder: string): { problems: string[]; report?: Report } {
  let json: unknown
  try {
    json = JSON.parse(readFileSync(`${folder}/findings.json`, 'utf8'))
  } catch (e) {
    return { problems: [`findings.json can't be read: ${(e as Error).message}`] }
  }
  const { data: report, error } = Report.safeParse(json)
  if (error) return { problems: error.issues.map((i) => `${i.path.join('.') || 'findings.json'}: ${i.message}`) }

  const problems: string[] = []
  for (const c of report.checks) {
    if (!c.result) problems.push(`check "${c.id}" has no result`)
    else if (c.result !== 'passed' && !c.note.trim()) problems.push(`check "${c.id}" is ${c.result}: its note must say what happened, or why`)
  }
  if (report.checks.some((c) => c.result === 'failed') && !report.findings.length) problems.push('a check failed, but there are no findings')
  for (const f of report.findings) {
    for (const s of f.screenshots) if (!existsSync(`${folder}/${s}`)) problems.push(`"${f.title}": there is no ${s} in this folder`)
  }
  return { problems, report }
}

/** Short enough to read at a glance, worst first. */
export function summary({ target, commit, checks, findings }: Report) {
  const count = (r: Check['result']) => checks.filter((c) => c.result === r).length
  const bugs = findings.filter((f) => f.kind === 'bug').sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
  return [
    `${target} at ${commit.slice(0, 7)}: ${count('passed')} checks passed, ${count('failed')} failed, ${count('not tested')} not tested`,
    `${bugs.length} bug${bugs.length === 1 ? '' : 's'}, ${findings.length - bugs.length} opinions`,
    ...bugs.map((f) => `  ${f.severity.padEnd(8)} ${f.feature.padEnd(3)} ${f.title}${f.seen_twice ? '' : ' (seen once)'}${f.from_this_change === 'yes' ? '' : ` (from this change: ${f.from_this_change})`}`),
  ].join('\n')
}
