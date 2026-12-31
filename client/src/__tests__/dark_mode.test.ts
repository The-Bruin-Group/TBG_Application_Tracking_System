import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { THEME_KEY, parseChoice, resolveTheme } from '../lib/theme'

const src = join(import.meta.dirname, '..')

test('auto follows the device, and a choice beats it', () => {
  assert.equal(resolveTheme('auto', true), 'dark')
  assert.equal(resolveTheme('auto', false), 'light')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('dark', false), 'dark')
})

test('nothing saved, or something unknown, is auto', () => {
  assert.equal(parseChoice(null), 'auto')
  assert.equal(parseChoice('purple'), 'auto')
  assert.equal(parseChoice('dark'), 'dark')
})

test('the script that runs before the first paint agrees with theme.ts', () => {
  const html = readFileSync(join(src, '../index.html'), 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]
  for (const saved of [null, 'light', 'dark', 'purple']) {
    for (const deviceIsDark of [true, false]) {
      const dataset: { theme?: string } = {}
      new Function('localStorage', 'matchMedia', 'document', script)(
        { getItem: (key: string) => (key === THEME_KEY ? saved : null) },
        () => ({ matches: deviceIsDark }),
        { documentElement: { dataset } },
      )
      assert.equal(dataset.theme, resolveTheme(parseChoice(saved), deviceIsDark), `${saved}, device dark: ${deviceIsDark}`)
    }
  }
})

const css = readFileSync(join(src, 'index.css'), 'utf8')
const tokens = (block: string) => new Map([...block.matchAll(/--color-([\w-]+):\s*(#\w{6})/g)].map((m) => [m[1], m[2]]))
const light = tokens(css.slice(css.indexOf('@theme {'), css.indexOf(":root[data-theme='dark'] {")))
const dark = new Map([...light, ...tokens(css.slice(css.indexOf(":root[data-theme='dark'] {")))])

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Text, then what it sits on. 4.5 is the WCAG AA minimum for normal text.
const PAIRS = [
  ...['page', 'card', 'field', 'menu'].flatMap((on) => ['slate-500', 'slate-600', 'slate-700', 'slate-800', 'slate-900', 'bruin-700', 'bruin-800'].map((text) => [text, on])),
  ...['success', 'warning', 'danger', 'info'].map((s) => [`${s}-fg`, `${s}-bg`]),
  ['on-primary', 'primary'],
  ['on-primary', 'primary-hover'],
  ['on-gold', 'gold-400'],
  ['on-gold', 'gold-500'],
  ...['score-2', 'score-3', 'score-4'].map((score) => ['on-gold', score]),
  ['bruin-800', 'bruin-50'],
  ['bruin-800', 'bruin-100'],
  ['slate-600', 'slate-100'],
  ['gold-700', 'gold-50'],
]
const WHITE_TEXT_ON = ['selected', 'success-solid', 'success-solid-hover', 'danger-solid', 'danger-solid-hover', 'score-1', 'score-5']

for (const [mode, palette] of [['light', light], ['dark', dark]] as const) {
  test(`text is readable on what it sits on in ${mode} mode`, () => {
    const color = (name: string) => palette.get(name) ?? assert.fail(`no token ${name}`)
    const check = (text: string, on: string, label: string) => {
      const [a, b] = [luminance(text), luminance(color(on))].sort((x, y) => y - x)
      const ratio = (a + 0.05) / (b + 0.05)
      assert.ok(ratio >= 4.5, `${label} on ${on} is ${ratio.toFixed(2)}`)
    }
    for (const [text, on] of PAIRS) check(color(text), on, text)
    for (const on of WHITE_TEXT_ON) check('#ffffff', on, 'white')
  })
}

test('no screen uses a color that ignores dark mode', () => {
  // Pages of paper and email previews are white in both modes.
  const WHITE_ALLOWED = ['components/PdfViewer.tsx', 'pages/EmailTemplates.tsx']
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('__tests__/'))
  assert.ok(files.length > 50, 'found the screens')
  const problems = files.flatMap((file) => {
    const text = readFileSync(join(src, file), 'utf8')
    const found = [
      // A see-through white, like bg-white/15 on a dark bar, is fine.
      ...(WHITE_ALLOWED.includes(file) ? [] : text.match(/\bbg-white(?![\w/-])/g) ?? []),
      // White text on a ramp color: those turn pale in dark mode.
      ...[...text.matchAll(/(['"`])((?:(?!\1)[^\n])*)\1/g)]
        .map((m) => m[2])
        .filter((classes) => /(^|\s)text-white(\s|$)/.test(classes) && /(^|\s)bg-(bruin|slate|gold|success|danger|warning|info)(-\d+|-fg)?(\s|$)/.test(classes)),
    ]
    return found.map((what) => `${file}: ${what}`)
  })
  assert.deepEqual(problems, [])
})

test('no text is the faint gray that is hard to read on white', () => {
  const faint = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') || (file.endsWith('.ts') && !file.startsWith('__tests__')))
    .filter((file) => /(?<!disabled:)\btext-slate-400\b/.test(readFileSync(join(src, file), 'utf8')))
  assert.deepEqual(faint, [])
})
