import { useSyncExternalStore } from 'react'

/**
 * Light and dark mode.
 *
 * "auto" follows the device, including when it changes at sunset with the page
 * open. Choosing light or dark overrides that in this browser until "auto" is
 * chosen again. Only an override is stored, so nothing saved means auto.
 *
 * What the CSS reads is `data-theme` on <html>, always 'light' or 'dark'. A
 * script in index.html sets it before the first paint, so a dark page never
 * flashes white; it reads the same key and must keep the same rules.
 */

export type ThemeChoice = 'auto' | 'light' | 'dark'

export const THEME_KEY = 'tbg.theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

/** Anything that isn't an override, including nothing at all, is auto. */
export const parseChoice = (saved: string | null): ThemeChoice =>
  saved === 'light' || saved === 'dark' ? saved : 'auto'

export const resolveTheme = (choice: ThemeChoice, deviceIsDark: boolean): 'light' | 'dark' =>
  choice === 'auto' ? (deviceIsDark ? 'dark' : 'light') : choice

function readChoice(): ThemeChoice {
  try {
    return parseChoice(localStorage.getItem(THEME_KEY))
  } catch {
    return 'auto'
  }
}

let choice: ThemeChoice = 'auto'
const themeListeners = new Set<() => void>()

function apply(next: ThemeChoice) {
  choice = next
  document.documentElement.dataset.theme = resolveTheme(next, window.matchMedia(DARK_QUERY).matches)
  themeListeners.forEach((listener) => listener())
}

/** Called once, before the first render. */
export function startTheme() {
  apply(readChoice())
  window.matchMedia(DARK_QUERY).addEventListener('change', () => apply(choice))
  // Another tab changed it. A null key means storage was cleared.
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_KEY || event.key === null) apply(readChoice())
  })
}

export function chooseTheme(next: ThemeChoice) {
  try {
    if (next === 'auto') localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, next)
  } catch {
    // Storage is blocked: the choice still works until the page is reloaded.
  }
  apply(next)
}

function subscribe(listener: () => void) {
  themeListeners.add(listener)
  return () => {
    themeListeners.delete(listener)
  }
}

export const useThemeChoice = () => useSyncExternalStore(subscribe, () => choice)
