import { readReport, summary } from './findings'

/** Is a report complete? Usage: npm run qa:check -- pr-270 */
const target = process.argv[2]
if (!/^[\w-]+$/.test(target ?? '')) {
  console.error('Usage: npm run qa:check -- <run>, e.g. pr-270 or part-d')
  process.exit(1)
}
const { problems, report } = readReport(new URL(`results/${target}`, import.meta.url).pathname)
if (problems.length) {
  console.error(`Not complete:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`The report is complete.\n\n${summary(report!)}`)
