/**
 * Rebuild the test season: the cycle, the club's accounts and everyone in
 * season/applicants.json. Each of them applies through the Worker itself, so the
 * app's own rules run on every one. The withdrawn, accepted, rejected and finalist
 * examples in the brief are then made from them, unless run with --undecided.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { z } from 'zod'
import { app } from '../server/src/index'
import { QuestionTypeEnum } from '../server/src/types'
import { writeFixtures } from './fixtures'
import { type Applicant, applicants, db, env, ok, sql, tokenFor } from './lib'

const examples = !process.argv.includes('--undecided')

async function call<T>(userId: string, method: string, path: string, body: unknown): Promise<T> {
  const res = await app.request(path, {
    method, headers: { authorization: `Bearer ${tokenFor(userId)}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, env)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json().catch(() => null)) as T
}

await writeFixtures()
// Last season's files go with it, or every reset would leave another 120 behind.
const old = sql("select storage_path from documents where storage_path <> ''").split('\n').filter(Boolean)
for (let i = 0; i < old.length; i += 500) ok(await db.storage.from('documents').remove(old.slice(i, i + 500)))
sql(`set client_min_messages = warning; set session_replication_role = replica;
  truncate cycles, users cascade; delete from auth.identities; delete from auth.sessions; delete from auth.users;`)

const days = (n: number) => new Date(Date.now() + n * 864e5).toISOString()
const cycle = ok(await db.from('cycles').insert({
  name: 'QA Fall 2026', season: 'fall', year: 2026, is_active: true,
  applications_open_at: days(-7), applications_close_at: days(14), decisions_release_at: days(45),
}).select().single()) as { id: string }
sql(`select seed_default_round_config('${cycle.id}')`)

const question = (position: number, key: string, type: string, prompt: string, extra = {}) => ({
  cycle_id: cycle.id, position, key, type, prompt, options: [] as string[], word_limit: null, help_text: null, is_required: true, is_scored: true, ...extra,
})
const questions = ok(await db.from('questions').insert([
  question(1, 'why_tbg', 'text', 'Why do you want to join The Bruin Group?', { word_limit: 150, help_text: 'Be specific about what you hope to contribute.' }),
  question(2, 'why_consulting', 'text', 'Why consulting?', { word_limit: 150 }),
  question(3, 'interest', 'multiple_choice', 'Which area interests you most?', { options: ['Strategy', 'Technology', 'Marketing, brand and growth'], is_scored: false }),
  question(4, 'info_sessions', 'checkbox', 'Which info sessions did you attend?', { options: ['Monday', 'Tuesday, evening', 'None'], is_required: false, is_scored: false }),
  question(5, 'commitment', 'dropdown', 'How many hours a week can you commit?', { options: ['Under 5', '5 to 10', 'Over 10'], is_scored: false }),
  question(6, 'fun', 'short_text', 'Tell us something fun about you.', { is_required: false, is_scored: false }),
  question(7, 'available_from', 'date', 'When can you start?', { is_required: false, is_scored: false }),
  question(8, 'portfolio', 'link', 'A link to something you made', { is_required: false, is_scored: false }),
]).select()) as { id: string; key: string; type: z.infer<typeof QuestionTypeEnum>; options: string[] }[]

const essays: Record<string, Record<string, string>> = JSON.parse(readFileSync('qa/season/answers.json', 'utf8'))
const missing = QuestionTypeEnum.options.filter((t) => !questions.some((q) => q.type === t))
if (missing.length) throw new Error(`the test form has no ${missing.join(' or ')} question: add one above`)

/** Their answer to a question. A new question type fails the type check until it has one here. */
function answer(person: Applicant, i: number, q: (typeof questions)[number]): string {
  switch (q.type) {
    case 'text': {
      const essay = essays[person.id][q.key]
      if (!essay) throw new Error(`${person.id} has no answer to ${q.key}: see season/answers.json`)
      return essay
    }
    case 'short_text': return ['I bake sourdough', 'I juggle', 'I once met a sloth'][i % 3]
    case 'multiple_choice': case 'dropdown': case 'checkbox': return q.options[i % q.options.length]
    case 'date': return `2027-01-${String((i % 28) + 1).padStart(2, '0')}`
    case 'link': return `https://portfolio.example.test/${person.id}`
  }
}

const accountsFile = 'qa/accounts.json'
const password: string = existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, 'utf8')).password : `Qa-${randomBytes(6).toString('hex')}`
async function account(email: string, first_name: string, last_name: string, role?: 'admin' | 'member') {
  const { data: { user }, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { first_name, last_name } })
  if (!user) throw new Error(`${email}: ${error?.message}`)
  if (role) ok(await db.from('users').update({ role }).eq('id', user.id).select())
  return user.id
}
const [admin] = await Promise.all([
  account('admin@example.test', 'Ada', 'Admin', 'admin'),
  account('admin2@example.test', 'Abel', 'Admin', 'admin'),
  ...[1, 2, 3].map((n) => account(`member${n}@example.test`, `Member${n}`, 'Tester', 'member')),
  // For testing the form: nothing sent yet.
  ...[1, 2, 3].map((n) => account(`fresh${n}@example.test`, `Fresh${n}`, 'Applicant')),
])

/** One file, the way the browser sends it: ask the Worker where, then upload there. */
async function upload(userId: string, kind: string, file: string, contentType: string) {
  const body = readFileSync(file)
  const { path, token } = await call<{ path: string; token: string }>(userId, 'POST', '/api/documents/upload-url', { kind, ext: file.split('.').pop() })
  ok(await db.storage.from('documents').uploadToSignedUrl(path, token, body, { contentType }))
  return { [`${kind}_url`]: path, [`${kind}_filename`]: file.split('/').pop(), [`${kind}_byte_size`]: body.length }
}

async function apply(person: Applicant, i: number) {
  const userId = await account(person.email, person.first_name, person.last_name)
  const files = await Promise.all([
    upload(userId, 'resume', `qa/season/resumes/${person.id}.pdf`, 'application/pdf'),
    upload(userId, 'name_blocked_resume', `qa/season/blocked/${person.id}.pdf`, 'application/pdf'),
    upload(userId, 'headshot', `qa/season/headshots/${person.id}.jpg`, 'image/jpeg'),
  ])
  const { first_name, last_name, email, phone, grad_year, standing, gpa } = person
  const { id } = await call<{ id: string }>(userId, 'POST', '/api/applications', {
    cycle_id: cycle.id, applicant_id: userId, first_name, last_name, email, phone, grad_year, standing, gpa,
    majors: person.major, gpa_type: person.class === 'freshman' ? 'high_school' : 'college', hear_about: ['friend'],
    responses: questions.map((q) => ({ prompt_id: q.id, answer: answer(person, i, q) })), ...Object.assign({}, ...files),
  })
  return { ...person, userId, appId: id }
}
// A few at a time: all at once is more than the local Storage will take.
const applied: Awaited<ReturnType<typeof apply>>[] = []
for (let i = 0; i < applicants.length; i += 10) {
  applied.push(...(await Promise.all(applicants.slice(i, i + 10).map((p, j) => apply(p, i + j)))))
}

if (examples) {
  const byRole = (role: string) => applied.find((p) => p.role === role)!
  await call(byRole('withdrawn').userId, 'POST', '/api/applications/withdraw', { cycle_id: cycle.id, reason: 'Joined another club' })
  const { appId } = byRole('rejected')
  await call(admin, 'POST', '/api/deliberation/status', { app_ids: [appId], status: 'rejected', round: 'application', seen: { [appId]: { stage: 'application', status: 'in_progress' } } })
  // The app has no way to do these this early in a season.
  sql(`update applications set status = 'accepted' where id = '${byRole('accepted').appId}';
    update applications set stage = 'group_showcase' where id in ('${byRole('finalist1').appId}', '${byRole('finalist2').appId}');`)
}

writeFileSync(accountsFile, JSON.stringify({
  note: 'Throwaway accounts on the local QA database. Every account shares this password.', password,
  admin: ['admin@example.test', 'admin2@example.test'], member: [1, 2, 3].map((n) => `member${n}@example.test`),
  applicants: {
    ...Object.fromEntries([1, 2, 3].map((n) => [`fresh${n}`, `fresh${n}@example.test`])),
    ...Object.fromEntries(applicants.filter((p) => p.role).map((p) => [p.role, p.email])),
  },
  everyone_else: applicants.filter((p) => !p.role).map((p) => p.email),
}, null, 2) + '\n')
console.log('seeded:', sql("select (select count(*) from applications) || ' applications, ' || (select count(*) from users) || ' accounts'"))
