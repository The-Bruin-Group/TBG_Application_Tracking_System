import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { app } from '../server/src/index'

/** What every QA script shares: the local stack, and a refusal of anything else. */

process.chdir(new URL('..', import.meta.url).pathname)
if (!existsSync('.env.qa')) throw new Error('run qa/setup.sh first')
export const env = Object.fromEntries(
  readFileSync('.env.qa', 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
)
if (!['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_URL).hostname)) {
  throw new Error(`refusing: ${env.SUPABASE_URL} is not a local Supabase stack`)
}
// Without these the Worker can't send email or write to Drive.
if (env.RESEND_API_KEY || Object.keys(env).some((k) => k.startsWith('GOOGLE'))) throw new Error('refusing: .env.qa has email or Google keys')

export const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })

export function ok<T>({ data, error }: { data: T; error: { message: string } | null }) {
  if (error) throw new Error(error.message)
  return data as NonNullable<T>
}

const container = process.env.QA_DB_CONTAINER ?? 'supabase_db_tbg-antigravity-qa'
export const sql = (query: string) =>
  execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: query }).toString().trim()

/** An access token for someone, without a sign-in: signing in 50 people trips Supabase's limit. */
export function tokenFor(userId: string) {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ aud: 'authenticated', role: 'authenticated', sub: userId, exp: Math.floor(Date.now() / 1000) + 3600 })}`
  return `${body}.${createHmac('sha256', env.SUPABASE_JWT_SECRET).update(body).digest('base64url')}`
}

/** Ask the Worker something as someone. In this process, so it needs no server and has no request limit. */
export const request = (userId: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method, headers: { authorization: `Bearer ${tokenFor(userId)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }, env)

/** The same, for something that must work. */
export async function call<T = unknown>(userId: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(userId, method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json().catch(() => null)) as T
}

export interface Applicant {
  id: string
  first_name: string
  last_name: string
  email: string
  phone: string
  class: 'freshman' | 'sophomore' | 'transfer' | 'junior' | 'senior'
  standing: string
  grad_year: number
  major: string
  gpa: number
  /** The name the brief and the tests know them by. */
  role?: string
}
export const applicants: Applicant[] = JSON.parse(readFileSync('qa/season/applicants.json', 'utf8'))
