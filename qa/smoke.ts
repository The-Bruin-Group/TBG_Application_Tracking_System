/** With the app running: can each kind of account sign in and see what it should? */
import { readFileSync } from 'node:fs'
import { env } from './lib'

const { password, applicants } = JSON.parse(readFileSync('qa/accounts.json', 'utf8'))
const origin = `http://localhost:${process.env.QA_APP_PORT ?? 5174}`

for (const [name, email] of Object.entries({ admin: 'admin@example.test', member: 'member1@example.test', ...applicants })) {
  const signIn = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  })
  const { access_token } = (await signIn.json()) as { access_token: string }
  const get = async (path: string) => {
    const res = await fetch(origin + path, { headers: { authorization: `Bearer ${access_token}` } })
    if (res.status >= 500) throw new Error(`${name} ${path}: ${res.status}`)
    return (await res.json().catch(() => null)) as Record<string, string> | null
  }
  const [me, mine] = await Promise.all([get('/api/me'), get('/api/applications/mine')])
  if (!me?.role) throw new Error(`${name} could not sign in`)
  console.log(name.padEnd(10), me.role.padEnd(10), mine?.stage ?? '-', mine?.status ?? '-')
}
