import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { forPart, forPull, type Run } from './prompt'
import { scopeOf, touchesTheApp } from './scope'

/**
 * Get a pull request, or a part of the sweep on main, ready for someone to test by
 * hand: `npm run qa -- 270` or `npm run qa -- D`. Loads the code into a folder of its
 * own, builds the test season, writes the instructions and runs the app.
 * With --print it only prints the instructions.
 */

const USAGE = `Usage: npm run qa -- <pull request number, or sweep part A, B, D, E or F> [--print]`
const APP_PORT = Number(process.env.QA_APP_PORT ?? 5174)
const WORKER_PORT = Number(process.env.WORKER_PORT ?? 8788)

/** For what the person has to sort out: said plainly, without a stack trace. */
class Stop extends Error {}
const stop = (why: string): never => { throw new Stop(why) }

const run = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const git = (...args: string[]) => run('git', args)

interface PullInfo {
  number: number; title: string; body: string; state: 'OPEN' | 'MERGED' | 'CLOSED'
  isCrossRepository: boolean; mergeable: string; mergeCommit: { oid: string } | null; headRefOid: string
}

/** The commit to test for a pull request: what its branch would be, or was, once merged. */
function pullCommit(pull: PullInfo) {
  // Its code runs on this computer, so it has to come from someone who can push here.
  if (pull.isCrossRepository) stop(`#${pull.number} comes from a fork. Read it before running any of it.`)
  if (pull.state === 'CLOSED') stop(`#${pull.number} was closed without being merged.`)
  if (pull.state === 'MERGED') {
    git('fetch', '-q', 'origin', 'main', pull.mergeCommit!.oid)
    return pull.mergeCommit!.oid
  }
  if (pull.mergeable === 'CONFLICTING') stop(`#${pull.number} has conflicts. Sort those out first.`)
  try {
    git('fetch', '-q', 'origin', `pull/${pull.number}/merge`)
  } catch {
    stop(`GitHub hasn't finished merging #${pull.number} into its base to try it. Run this again in a moment.`)
  }
  const commit = git('rev-parse', 'FETCH_HEAD')
  if (git('rev-parse', `${commit}^2`) !== pull.headRefOid) stop(`GitHub hasn't caught up with the last push to #${pull.number}. Run this again in a moment.`)
  return commit
}

async function plan(what: string): Promise<{ commit: string; run: Run }> {
  if (/^c$/i.test(what)) stop('Part C is done by the browser tests: npm run test:browser')
  if (/^[a-f]$/i.test(what)) {
    git('fetch', '-q', 'origin', 'main')
    const commit = git('rev-parse', 'origin/main')
    return { commit, run: forPart(what.toUpperCase(), commit) }
  }
  let pull: PullInfo
  try {
    pull = JSON.parse(run('gh', ['pr', 'view', what, '--json', 'number,title,body,state,isCrossRepository,mergeable,mergeCommit,headRefOid']))
  } catch (e) {
    return stop(`GitHub didn't give pull request ${what}: ${String((e as { stderr?: string }).stderr || e).trim()}`)
  }
  const commit = pullCommit(pull)
  const changed = Object.fromEntries(git('diff', '--numstat', '--no-renames', `${commit}^1`, commit).split('\n').filter(Boolean).map((line) => {
    const [added, removed, file] = line.split('\t')
    return [file, (Number(added) || 0) + (Number(removed) || 0)]
  }))
  // A copy to read, so nothing that is running changes under anyone.
  const copy = mkdtempSync(join(tmpdir(), 'qa-'))
  try {
    git('archive', '-o', join(copy, 'code.tar'), commit, 'client/src', 'server/src')
    run('tar', ['-xf', 'code.tar'], copy)
    const scope = await scopeOf(copy, changed, git('diff', '-U0', `${commit}^1`, commit, '--', 'db/migrations'))
    if (!touchesTheApp(scope)) stop(`#${pull.number} changes nothing in the app, so there is nothing to test by hand.`)
    return { commit, run: forPull({ ...pull, commit }, scope) }
  } finally {
    rmSync(copy, { recursive: true })
  }
}

const inUse = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ port, host: 'localhost' }, () => { socket.destroy(); resolve(true) })
  socket.on('error', () => resolve(false))
})

/** The tester's own copy of the repo, beside the others: nobody works in it. */
function load(commit: string) {
  if (!git('ls-tree', '--name-only', commit, 'qa/handoff.ts')) stop('This commit is from before this command existed. Bring main into it first.')
  const folder = join(dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir')), '.claude/worktrees/qa-handoff')
  if (!existsSync(folder)) git('worktree', 'add', '-q', '--detach', folder, commit)
  else {
    const edits = run('git', ['status', '--porcelain'], folder)
    if (edits) stop(`${folder} has changes that aren't committed. Look at them first:\n${edits}`)
    run('git', ['checkout', '-q', '--detach', commit], folder)
  }
  return folder
}

function show(cmd: string, args: string[], cwd: string) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

/** Packages, only if they changed since this folder last had them. */
function install(folder: string) {
  const lock = readFileSync(join(folder, 'package-lock.json'), 'utf8')
  const last = join(folder, 'node_modules/.qa-lock')
  if (existsSync(last) && readFileSync(last, 'utf8') === lock) return
  show('npm', ['ci', '--no-audit', '--no-fund'], folder)
  writeFileSync(last, lock)
}

/** A folder for this run's report: never one that already has answers in it. */
function reportFolder(folder: string, target: string) {
  for (let n = 1; ; n++) {
    const name = n === 1 ? target : `${target}-run-${n}`
    const at = join(folder, 'qa/results', name)
    const file = join(at, 'findings.json')
    if (!existsSync(file) || !/"result": "|"title": "/.test(readFileSync(file, 'utf8'))) return { name, at }
  }
}

function write(folder: string, commit: string, { target, prompt, checks }: Run) {
  const { name, at } = reportFolder(folder, target)
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, 'prompt.md'), prompt.replaceAll(`qa:check -- ${target}\``, `qa:check -- ${name}\``))
  writeFileSync(join(at, 'findings.json'), JSON.stringify({ target: name, commit, checks, findings: [] }, null, 2) + '\n')
  return name
}

async function main() {
  const args = process.argv.slice(2)
  const print = args.includes('--print')
  const [what, ...more] = args.filter((a) => a !== '--print')
  if (!/^(\d+|[a-f])$/i.test(what ?? '') || more.length) stop(USAGE)

  if (!print) {
    for (const port of [APP_PORT, WORKER_PORT]) {
      if (await inUse(port)) stop(`Something is already using the test app's port ${port}. Stop it first: this rebuilds the season it runs on.`)
    }
  }
  const { commit, run: todo } = await plan(what)
  if (print) return console.log(todo.prompt)
  // The app comes from GitHub, but the instructions come from this folder.
  if (/^[a-f]$/i.test(what) && git('diff', '--name-only', commit, '--', 'qa')) {
    stop('The test instructions in this folder are not the same as on main. Bring it up to date first: git pull')
  }

  const folder = load(commit)
  install(folder)
  console.log('Building the test season…')
  show('bash', ['qa/setup.sh'], folder)
  const name = write(folder, commit, todo)

  const app = spawn('bash', ['qa/start.sh'], { cwd: folder, stdio: ['ignore', 'ignore', 'inherit'] })
  app.on('exit', (code) => { console.error('The app stopped.'); process.exit(code ?? 1) })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.kill('SIGTERM'))
  const up = () => fetch(`http://localhost:${APP_PORT}/health`).then((r) => r.ok, () => false)
  for (const from = Date.now(); !(await up());) {
    if (Date.now() - from > 90_000) { app.kill('SIGTERM'); stop('The app did not start within 90 seconds.') }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.log(`
Ready: ${todo.checks.length} checks for ${name}. The app is at http://localhost:${APP_PORT}.

1. Open this folder in Antigravity:
   ${folder}
2. Paste:
   Read qa/results/${name}/prompt.md and do what it says.
3. When it has finished, press Ctrl+C here. The report is in
   ${folder}/qa/results/${name}`)
}

main().catch((e) => {
  console.error(e instanceof Stop ? e.message : e)
  process.exit(1)
})
