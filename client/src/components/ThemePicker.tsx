import { chooseTheme, useThemeChoice, type ThemeChoice } from '../lib/theme'
import { AutoThemeIcon, MoonIcon, SunIcon } from './icons'

const OPTIONS: { value: ThemeChoice; label: string; icon: typeof SunIcon; hint: string }[] = [
  { value: 'auto', label: 'Auto', icon: AutoThemeIcon, hint: 'Match this device' },
  { value: 'light', label: 'Light', icon: SunIcon, hint: 'Always light' },
  { value: 'dark', label: 'Dark', icon: MoonIcon, hint: 'Always dark' },
]

/** Auto, light or dark. In the menu, so applicants have it too. */
export default function ThemePicker() {
  const choice = useThemeChoice()

  return (
    // The menu can be on the page twice. In a form of their own, each set of
    // radios is separate even though the names match.
    <form>
      <fieldset className="flex rounded-lg bg-slate-100 p-0.5">
        <legend className="sr-only">Appearance</legend>
        {OPTIONS.map(({ value, label, icon: Icon, hint }) => (
          <label
            key={value}
            title={hint}
            className="flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium text-slate-600 transition-colors hover:text-slate-900 has-checked:bg-card has-checked:text-slate-900 has-checked:shadow-xs has-focus-visible:ring-2 has-focus-visible:ring-bruin-500 pointer-coarse:min-h-11 dark:has-checked:bg-slate-300"
          >
            <input
              type="radio"
              name="theme"
              className="sr-only"
              checked={choice === value}
              onChange={() => chooseTheme(value)}
            />
            <Icon className="h-3.5 w-3.5 shrink-0" />
            {label}
          </label>
        ))}
      </fieldset>
    </form>
  )
}
