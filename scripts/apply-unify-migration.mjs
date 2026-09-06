import { createClient } from '@supabase/supabase-js'
import fs from 'fs'
import path from 'path'

// Read .env file
const envPath = path.resolve(process.cwd(), '.env')
let supabaseUrl = process.env.SUPABASE_URL
let serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

if ((!supabaseUrl || !serviceKey) && fs.existsSync(envPath)) {
  const env = fs.readFileSync(envPath, 'utf8')
  const urlMatch = env.match(/SUPABASE_URL=["']?([^"'\r\n]+)/)
  const keyMatch = env.match(/SUPABASE_SERVICE_ROLE_KEY=["']?([^"'\r\n]+)/)
  if (urlMatch) supabaseUrl = urlMatch[1]
  if (keyMatch) serviceKey = keyMatch[1]
}

if (!supabaseUrl || !serviceKey) {
  console.error('ERROR: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing from environment and .env')
  process.exit(1)
}

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false }
})

async function apply() {
  console.log('Connecting to Supabase at:', supabaseUrl)

  const stages = ['coffee_chat', 'group_showcase', 'final_round', 'decision']

  // 1. Delete existing categories for interview rounds
  console.log('1. Deleting legacy interview round categories...')
  const { error: delErr } = await supabase
    .from('round_categories')
    .delete()
    .in('stage', stages)

  if (delErr) {
    console.error('Failed to delete legacy categories:', delErr.message)
    process.exit(1)
  }

  // 2. Fetch all cycles
  console.log('2. Fetching cycles...')
  const { data: cycles, error: cycleErr } = await supabase.from('cycles').select('id')
  if (cycleErr) {
    console.error('Failed to fetch cycles:', cycleErr.message)
    process.exit(1)
  }

  // 3. Insert unified 'overall' category for each cycle
  console.log(`3. Inserting unified 'overall' category for ${cycles.length} cycle(s)...`)
  const newCategories = []
  for (const c of cycles) {
    for (const stage of stages) {
      newCategories.push({
        cycle_id: c.id,
        stage,
        key: 'overall',
        label: 'Overall Rating',
        position: 0,
      })
    }
  }

  if (newCategories.length > 0) {
    const { error: insErr } = await supabase.from('round_categories').insert(newCategories)
    if (insErr) {
      console.error('Failed to insert new categories:', insErr.message)
      process.exit(1)
    }
  }

  // 4. Update rubric bands
  console.log('4. Updating rubric bands (titles and empty detail)...')
  const bands = [
    { score: 5, title: 'High' },
    { score: 4, title: 'High Maybe' },
    { score: 3, title: 'Maybe' },
    { score: 2, title: 'Low Maybe' },
    { score: 1, title: 'Low' },
  ]

  for (const b of bands) {
    const { error: rubricErr } = await supabase
      .from('rubric_bands')
      .update({ title: b.title, detail: '' })
      .eq('score', b.score)
      .in('stage', ['coffee_chat', 'group_showcase', 'final_round'])

    if (rubricErr) {
      console.error(`Failed to update rubric band score ${b.score}:`, rubricErr.message)
      process.exit(1)
    }
  }

  console.log('\n✅ Successfully unified categories and rubric bands in Supabase database!')
  console.log('Refresh your dev browser at http://localhost:5173/grading to see the changes.')
}

apply().catch((err) => {
  console.error('Unexpected error:', err)
  process.exit(1)
})
