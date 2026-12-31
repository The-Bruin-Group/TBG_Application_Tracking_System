# The Bruin Group — ATS Design System

Reference for the applicant tracking system's visual language, as **built**. The
implementation is the source of truth:

- **Tokens** live in [`client/src/index.css`](../client/src/index.css) as a Tailwind
  v4 `@theme` block. That file is canonical; when this doc and the code disagree, the
  code wins.
- **Primitives** live in [`client/src/components/ui.tsx`](../client/src/components/ui.tsx)
  (`Button`, `Card`, `StageBadge`, `StatusBadge`, `Avatar`, `ProgressBar`, `NumberField`,
  `EmptyState`, `LoadError`, `Spinner`, `Skeleton`, `Dialog`, `Modal`, `Drawer`). Reuse these before building a new variant.

The navy and blues are the ones on the club's website. Fonts are open-source
(Outfit via Google Fonts).

---

## How to use this system

1. **Tokens are canonical.** They're defined once in `index.css` under `@theme`, which
   makes them Tailwind utilities. Never hardcode a hex in a component — use the utility
   that resolves to the token (`bg-bruin-500`, `text-slate-800`, `border-gold-300`).
2. **Reach for the `ui.tsx` primitives first.** They encode the specs in §6. A new
   one-off should look like them, not diverge.
3. **The stage/status model in §7 is domain-critical** — apply it identically everywhere
   an applicant's position is shown (badges, tables, filters, timeline). Use `StageBadge`
   and `StatusBadge` rather than re-deriving colors.
4. **Honor the quality floor in §8** on every component (focus rings, contrast, reduced
   motion, min target size).
5. **Stay inside the token set.** Don't introduce a color, font, or one-off value that
   isn't in `@theme`; add it to the theme (and this doc) if it's genuinely new.

---

## 1. Principles

1. **Blue leads, gold is earned.** The club's navy and blues (`primary`, `selected`, the `bruin-*` ramp) carry all structural
   work: primary actions, links, focus, active nav. The solid primary button is the deep
   end of the ramp (`bruin-800`). **Gold is reserved** for a single meaningful signal —
   it marks *only* the stage the cycle is currently on (see §7), so gold appears in
   exactly one place at a time — plus sparing accents (a highlighted term).
   Never a default button, never a large fill.
2. **Status is the interface.** An ATS lives on where each applicant stands. Two axes —
   the cycle **stage** and the applicant **status** — each map to one color and one word,
   used identically across badges, tables, and filters.
3. **Neutrals do the heavy lifting.** ~90% of the surface is tables and forms. Use the
   blue-tinted `slate-*` ramp for structure; reserve saturated color for meaning.
4. **Data reads as data.** UIDs, scores, timestamps, and counts use Outfit with
   tabular figures (the `.tabular` class → `font-variant-numeric:tabular-nums`) so columns
   align. Mono is **not** for numbers — it's reserved for genuine code and identifiers
   (the Apps Script block, display codes). Names and prose use the body face.

---

## 2. Design Tokens (canonical)

Defined in `client/src/index.css`, so every token is also a utility class. Edit the
values there; this section says what they are for. The navy (`#0e1c52`) and blue
(`#2c4c8c`) are the ones on thebruingroupconsulting.com.

**Surfaces and fills** are named for their job, because their light and dark values have
nothing in common:

| Class | Light | Dark | Job |
|---|---|---|---|
| `bg-page` | `#eff6fc` | `#11151f` | behind everything |
| `bg-card` | white | `#1b212e` | cards, tables, dialogs, secondary buttons |
| `bg-field` | white | `#11151f` | inputs, selects, text boxes |
| `bg-menu` | white | `#0c0f17` | the sidebar |
| `bg-primary` + `text-on-primary` | navy + white | white + blue | the main button |
| `bg-selected` + `text-white` | `#2c4c8c` | `#2c4c8c` | the current page, a chosen tab |
| `bg-success-solid`, `bg-danger-solid` + `text-white` | strong | strong | the active step, Reject |
| gold fills + `text-on-gold` | near-black text | the same | see §3 |

**Ramps**: `bruin-*` (blues), `gold-*`, `slate-*` (blue-tinted neutrals), and `success`,
`warning`, `danger`, `info`, each with a `-bg` tint and the `-fg` text that goes on it. In
dark mode the ramps run the other way round: 50 is still the faintest tint and 900 still
the strongest text, so `bg-bruin-50 text-bruin-800` is readable in both.

### Light and dark

The menu has **Auto, Light, Dark**. Auto is the default and follows the device, also when
it switches by itself with the page open. Light and Dark override it in that browser until
Auto is chosen again.

- `client/src/lib/theme.ts` decides, and sets `data-theme` on `<html>`. The small script in
  `client/index.html` does the same before the first paint, so a dark page never flashes
  white. Change the two together.
- `:root[data-theme='dark']` in `index.css` gives the tokens their dark values. A screen
  built from tokens needs nothing else.
- `dark:` is only for what a color swap can't do, like the logo's tile (`LogoMark`).
- Never `bg-white`, stock Tailwind colors, or white text on a ramp color.
  `client/src/__tests__/dark_mode.test.ts` fails on them.
- Resumes and email previews stay white in both: that is what they look like.

**Spacing, radius, and elevation** are **not** custom tokens — they use Tailwind's
default scales via utilities (4px spacing base; see §5 for the radius/shadow conventions
actually in use).

**Font loading** (`client/index.html`):
```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600&display=swap" rel="stylesheet">
```

**Global base** (`index.css`): body is `bg-page text-slate-800 antialiased`, `14px`,
`line-height:1.5`.

---

## 3. Color Usage

| Role | Utility / token | Notes |
|---|---|---|
| Primary action button | `bg-primary text-on-primary` (hover `primary-hover`) | |
| Link / active nav / accent structure | `bruin-*` (mid ramp) | |
| Headings / high-emphasis text | `text-slate-900` | display face |
| Body text | `text-slate-800` | |
| Muted / secondary text | `text-slate-500` | |
| Placeholder | `text-slate-500` | set globally in `index.css` |
| Decorative icons | `text-slate-400` | too faint for text |
| Surfaces | `bg-card`, `bg-field`, `bg-menu`, `bg-page` | see §2 |
| Borders | `border-slate-200` / `slate-300` | slate-300 for inputs & interactive edges |
| Advancing signal | `gold-*` (see §7) | **only the cycle's active stage** |
| Success / Warning / Danger / Info | semantic tokens | pair `-bg` + `-fg` for tinted blocks |

**Gold rules (strict):**
- ✅ The cycle's **current stage** — its `StageBadge` and the active step in the timeline.
- ✅ One consequential action button: the `gold` `Button` variant (advance to the next round).
- ✅ Small accents: a highlighted search term (`bg-gold-200`).
- ❌ Never a default/primary button. ❌ Never large background fills. ❌ Never gold text
  below `gold-600` on white.
- Warning amber (`--color-warning #b7791f`) is intentionally **browner** than the gold
  so "on hold / caution" is never confused with "advancing."

---

## 4. Typography

One typeface, Outfit, in five sizes and three weights. It is the closest free match
to Now, the typeface on thebruingroupconsulting.com, whose licence we could not confirm. Every screen uses these
and nothing else; `client/src/__tests__/font_scheme.test.ts` fails on anything outside
them.

| Name | Class | Size / line | Weight | Use |
|---|---|---|---|---|
| Title | `text-2xl` | 28 / 36 | 600 | the page's name, once per page |
| Heading | `text-xl` | 20 / 28 | 600 | a section's name, big numbers |
| Large | `text-base` | 16 / 24 | 600 or 400 | small headings (600); form fields, answers, anything read at length (400) |
| Body | `text-sm` | 14 / 20 | 400, 500, 600 | tables, menus, labels, buttons |
| Small | `text-xs` | 13 / 18 | 400, 500 | second lines, hints, times, tags; nothing is smaller |

- **Weights:** 400 for text, 500 for labels and tabs, 600 for titles, names and buttons.
  No 700.
- **Labels are sentence case.** No all-caps, no letter-spacing.
- **`.tabular`** on any number that sits in a column.
- **`font-mono`** only for real code, such as `{{first_name}}` in the email editor.

---

## 5. Spacing, Radius, Elevation

These use **Tailwind's default scales** (no custom tokens), so utilities carry them.

- **Spacing:** 4px base — Tailwind's `p-*`, `gap-*`, `m-*`. Prefer scale steps over
  arbitrary values.
- **Radius (as used):** `rounded-lg` (8px) for buttons and most controls, `rounded-xl`
  (12px) for large buttons, `rounded-2xl` (16px) for cards/panels, `rounded-full` for
  badges, avatars, pills, and progress tracks.
- **Elevation (as used):** `shadow-xs` and `shadow-sm` for resting cards and controls;
  heavier shadows (`shadow-md`/`shadow-xl`) only for overlays. Shadows stay subtle and
  cool-tinted — professional, not playful.
- **Focus:** `index.css` applies `--tbg-ring` globally to
  `:where(a,button,input,select,textarea,[tabindex]):focus-visible`. Don't remove it.

---

## 6. Components

Specs below follow `client/src/components/ui.tsx`. Build with those primitives.

### Buttons (`Button`)
Base: inline-flex, `gap-2`, `font-semibold`, 150ms transitions, `disabled:opacity-45
disabled:cursor-not-allowed`. Focus ring is global (§5). **One primary per view.**

Sizes: `sm` `px-3 py-1.5 text-xs rounded-lg` · `md` (default) `px-4 py-2 text-sm
font-semibold rounded-lg` · `lg` `px-5 py-2.5 text-sm font-semibold rounded-xl`.

| Variant | Classes | Use |
|---|---|---|
| `primary` | `bg-primary text-on-primary hover:bg-primary-hover shadow-sm` | main action |
| `secondary` | `bg-card text-slate-700 border border-slate-300 hover:bg-slate-50 hover:border-slate-400 shadow-sm` | cancel / secondary |
| `ghost` | `text-bruin-800 hover:bg-bruin-100/60` | low-emphasis / inline |
| `gold` | `bg-gold-500 text-on-gold font-semibold hover:bg-gold-600 shadow-sm` | **the** advancement action only |
| `danger` | `bg-danger-solid text-white hover:bg-danger-solid-hover shadow-sm` | reject / destructive |

### Card (`Card`)
`rounded-2xl border border-slate-200/80 bg-card shadow-sm`. The default container for
grouped content.

### Section heading (`SectionHeading`)
`text-2xl font-semibold tracking-tight text-slate-900`, optional `text-xs
text-slate-500` subtitle and a right-aligned action slot.

### Stage badge (`StageBadge`)
Pill: `rounded-full border px-2.5 py-0.5 text-xs font-semibold`, with a 6px leading dot
(`bg-current`). Color comes from the stage **and whether it's the cycle's current stage**
(§7). Takes a `stage`; reads `cycle.current_stage` from context to decide the gold
active treatment.

### Status badge (`StatusBadge`)
Same pill shape as StageBadge. Maps `ApplicationStatus` → label + color (§7). `withdrawn`
adds `line-through`.

### Avatar (`Avatar`)
Round, `bg-bruin-100 text-bruin-700` initials by default; `h-7` (`sm`) or `h-9` (`md`).
When a `headshotUrl` is passed it loads that photo and falls back to initials on failure. For
a candidate, pass `headshot_thumb_url` (a few KB), never `headshot_url`, the full photo; an
architecture test checks. Who may see a photo is decided by the Worker.

### Dialogs (`Dialog`, `Modal`, `Drawer`)
Build every overlay on these. They trap focus, close on Escape, give focus back, and let
only the top layer answer the keyboard. `Modal` is a small titled `Dialog`; `Drawer` slides
in from the side, or up from the bottom on phones.

### Progress bar (`ProgressBar`)
Segmented `rounded-full` track (`h-2 bg-slate-100`); each segment is a colored width
proportional to its share of `total`. Zero total → empty track.

### Empty state (`EmptyState`) & Spinner (`Spinner`)
`EmptyState`: centered title (`text-slate-700`) + optional hint (`text-slate-500`), padded
`py-16`. `Spinner`: centered spinning ring (`border-t-bruin-500`) with a label. Both
invite action / explain what's loading — see §9. A failed load is never an empty state: use
`LoadError`, which offers a retry.

### Forms
- **Label:** ~12.5px, weight 600, `text-slate-700`. Required → `*` in `text-danger`.
- **Input / select / textarea:** full width, 14px, ~`px-3 py-2`, border `slate-300`,
  `rounded-lg`, `bg-field`. Focus → border `bruin` + global ring. Error → border `danger`.
- **Helper text:** ~11.5px `text-slate-500`; error variant `text-danger-fg`.
- **Checkbox/radio:** `accent-color` the bruin blue.
- **Validation copy:** say what to fix, not "invalid" (e.g. *"Enter a UCLA email ending in
  @ucla.edu."*).

### Data table
The screen reviewers live in.
- Header: `text-xs`, weight 500, sentence case, `text-slate-500`, `bg-slate-50`, bottom border
  `slate-200`, left-aligned.
- Cell: border-bottom `slate-200`, `text-slate-700`, vertically centered.
- Row hover: `bg-slate-50`.
- **UID / dates:** `.tabular`, muted. **Scores/counts:** `.tabular`, **right-aligned**;
  empty = `—`.
- **Applicant cell:** `Avatar` + name (weight 600, `text-slate-800`) over a muted meta line.

---

## 7. Stage & Status Model (domain-critical)

The domain has **two axes**, both defined in `client/src/types/index.ts`. Don't invent a
third vocabulary.

### Stage — the cycle's phase (`Stage`, `roundLabel`)

`application → coffee_chat → group_showcase → decision`; `group_showcase` stands for Showcase &
Final Round, and `final_round` only marks interview reviews. Rendered by
`StageBadge`. The rule the club chose: **gold marks *only* the stage the cycle is
currently on** (`cycle.current_stage`), so gold is in exactly one place at a time.

| Stage | Label | Active (== current_stage) | Otherwise |
|---|---|---|---|
| `application` | Application | gold `bg-gold-100 text-gold-700 border-gold-300` | neutral `bg-slate-100 text-slate-600 border-slate-200` |
| `coffee_chat` | Coffee Chat | gold (as above) | blue `bg-bruin-50 text-bruin-700 border-bruin-200` |
| `group_showcase` | Showcase & Final Round | gold | blue |
| `final_round` | Showcase & Final Round | never | blue |
| `decision` | Decision | gold | blue |

The `application` stage reads neutral (not blue) when not active, because it's the
name-blind intake round. `stageState(stage, current)` returns `complete | active | draft`
for timeline rendering.

### Status — where an applicant stands within their stage (`ApplicationStatus`)

Rendered by `StatusBadge`.

| Status | Label (UI) | Color | Meaning |
|---|---|---|---|
| `in_progress` | In progress | slate `bg-slate-100 text-slate-600` | still being considered, in whichever round they are in |
| `accepted` | Accepted | green `bg-success-bg text-success-fg` | offered a spot |
| `rejected` | Not selected | red `bg-danger-bg text-danger-fg` | not moving forward |
| `withdrawn` | Withdrawn | slate + strikethrough | applicant withdrew |

**Why gold marks the current stage:** the live round is the highest-signal thing on any
screen — everyone needs to see at a glance which phase the club is actually working. Tying
the brand's most recognizable color to that one moving target makes it impossible to miss
in a dense table, and it's the one place gold isn't decorative.

---

## 8. Quality Floor (apply everywhere)

- **Contrast:** body text meets WCAG AA. Gold text on white must be `gold-600` or darker.
- **Focus:** the global `--tbg-ring` shows on `:focus-visible` for every interactive
  element; never remove it without a replacement.
- **Keyboard:** tables, tabs, menus, and dialogs are fully keyboard-operable.
- **Reduced motion:** `index.css` disables animations/transitions under
  `prefers-reduced-motion: reduce`.
- **Density:** minimum interactive target ~32px; table rows comfortable including padding.
- **Responsive:** layouts hold down to mobile; the sidebar collapses.
- **Color is never alone:** badges pair color with a label and a dot; charts pair color
  with a legend and a table.

---

## 9. Voice & Copy

- Sentence case for labels and buttons; name things by what the user controls
  ("Advance to the next round", not "Submit").
- An action keeps its name through the flow: a button that says *Advance* produces a toast
  that says *Advanced*.
- Empty states invite action ("No applicants in this round yet."); errors explain the fix.
- Plain verbs, no filler.

---

## Implementation status

- **Tokens:** live in `client/src/index.css` (Tailwind v4 `@theme`). Edit there, not here.
- **Dark mode:** live; see §2.
- **Rendered styleguide:** there is no standalone styleguide HTML page; the running app
  and `ui.tsx` are the live reference.
