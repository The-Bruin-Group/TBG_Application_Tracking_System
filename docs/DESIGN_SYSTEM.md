# The Bruin Group — ATS Design System

Reference for the applicant tracking system's visual language, as **built**. The
implementation is the source of truth:

- **Tokens** live in [`client/src/index.css`](../client/src/index.css) as a Tailwind
  v4 `@theme` block. That file is canonical; when this doc and the code disagree, the
  code wins.
- **Primitives** live in [`client/src/components/ui.tsx`](../client/src/components/ui.tsx)
  (`Button`, `Card`, `StageBadge`, `StatusBadge`, `Avatar`, `RatingStars`,
  `ProgressBar`, `EmptyState`, `Spinner`). Reuse these before building a new variant.

Palette is anchored on the official **UCLA brand colors**. Fonts are open-source
(Montserrat, IBM Plex Sans, IBM Plex Mono via Google Fonts).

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

1. **Blue leads, gold is earned.** UCLA Blue (the `bruin-*` ramp) carries all structural
   work: primary actions, links, focus, active nav. The solid primary button is the deep
   end of the ramp (`bruin-800`). **Gold is reserved** for a single meaningful signal —
   it marks *only* the stage the cycle is currently on (see §7), so gold appears in
   exactly one place at a time — plus sparing accents (rating stars, a highlighted term).
   Never a default button, never a large fill.
2. **Status is the interface.** An ATS lives on where each applicant stands. Two axes —
   the cycle **stage** and the applicant **status** — each map to one color and one word,
   used identically across badges, tables, and filters.
3. **Neutrals do the heavy lifting.** ~90% of the surface is tables and forms. Use the
   blue-tinted `slate-*` ramp for structure; reserve saturated color for meaning.
4. **Data reads as data.** UIDs, scores, timestamps, and counts use IBM Plex Sans with
   tabular figures (the `.tabular` class → `font-variant-numeric:tabular-nums`) so columns
   align. Mono is **not** for numbers — it's reserved for genuine code and identifiers
   (the Apps Script block, display codes). Names and prose use the body face.

---

## 2. Design Tokens (canonical)

Defined in `client/src/index.css` as a Tailwind v4 `@theme` block, so every token is
also a utility class. Two names are historical: UCLA Blue is exposed as **`bruin-*`**
(the original class names, retuned to UCLA Blue), and the stock **`slate-*`** ramp is
retuned to the blue-tinted neutrals so existing utilities adopt the system without a
rename.

```css
@theme {
  /* Brand — UCLA Blue (primary / structural), exposed as bruin-* */
  --color-bruin-50:#eff6fc;  --color-bruin-100:#daebfe; --color-bruin-200:#b4d3f0;
  --color-bruin-300:#8bb8e8; --color-bruin-400:#4e93ce; --color-bruin-500:#2774ae; /* core */
  --color-bruin-600:#216395; --color-bruin-700:#1a4f78; --color-bruin-800:#003b5c; /* darkest */
  --color-bruin-900:#002a42;
  /* Note: a few components reference `bruin-950`, which is NOT defined here —
     that utility currently resolves to nothing. Define it or switch those
     usages to `bruin-900`. */

  /* Brand — UCLA Gold (accent, restrained) */
  --color-gold-50:#fffbeb; --color-gold-100:#fff3c4; --color-gold-200:#ffe699;
  --color-gold-300:#ffd965; --color-gold-400:#ffd100; /* UCLA Gold */
  --color-gold-500:#ffb81c; --color-gold-600:#b9820a; /* gold-on-white text floor */
  --color-gold-700:#8a6108;

  /* Neutral — slate backbone, retuned blue-tinted */
  --color-slate-50:#f7f9fb; --color-slate-100:#eef2f6; --color-slate-200:#e1e7ee;
  --color-slate-300:#cad3de; --color-slate-400:#9aa7b7; --color-slate-500:#6b7a8d;
  --color-slate-600:#4e5b6b; --color-slate-700:#37424f; --color-slate-800:#232c36;
  --color-slate-900:#131a21;

  /* Semantic — pair -bg (tint block) with -fg (text on that tint) */
  --color-success:#1e8e5a; --color-success-bg:#e7f5ee; --color-success-fg:#14663f;
  --color-warning:#b7791f; --color-warning-bg:#fcf2e1; --color-warning-fg:#8a5a11; /* browner than gold */
  --color-danger:#c0392b;  --color-danger-bg:#fbebe9;  --color-danger-fg:#8e271c;
  --color-info:#216395;    --color-info-bg:#eff6fc;    --color-info-fg:#1a4f78;

  /* Type */
  --font-sans:'IBM Plex Sans', system-ui, sans-serif;
  --font-display:'Montserrat', 'Helvetica Neue', Arial, sans-serif;
  --font-mono:'IBM Plex Mono', ui-monospace, monospace;

  /* Focus ring */
  --tbg-ring:0 0 0 3px rgba(39,116,174,.35);

  /* Categorical chart palette — demographics only (see §3a) */
  --color-series-1:#2a78d6; --color-series-2:#eb6834; --color-series-3:#1baf7a;
  --color-series-4:#eda100; --color-series-5:#e87ba4; --color-series-6:#008300;
  --color-series-7:#4a3aa7; --color-series-8:#e34948;
  --color-series-undisclosed:#94a3b8; /* "prefer not to say" is always gray */
}
```

**Spacing, radius, and elevation** are **not** custom tokens — they use Tailwind's
default scales via utilities (4px spacing base; see §5 for the radius/shadow conventions
actually in use).

**Font loading** (`client/index.html`):
```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
```

**Global base** (`index.css`): body is `bg-bruin-50 text-slate-800 antialiased`, `14px`,
`line-height:1.5`.

---

## 3. Color Usage

| Role | Utility / token | Notes |
|---|---|---|
| Primary action button | `bg-bruin-800` (hover `bruin-900`, active `bruin-950`) | deep UCLA Blue |
| Link / active nav / accent structure | `bruin-*` (mid ramp) | |
| Headings / high-emphasis text | `text-slate-900` | display face |
| Body text | `text-slate-800` | |
| Muted / secondary text | `text-slate-500` | |
| Subtle / placeholder / disabled | `text-slate-400` | |
| Surface (cards, table, inputs) | `bg-white` | |
| App background | `bg-bruin-50` | |
| Borders | `border-slate-200` / `slate-300` | slate-300 for inputs & interactive edges |
| Advancing signal | `gold-*` (see §7) | **only the cycle's active stage** |
| Success / Warning / Danger / Info | semantic tokens | pair `-bg` + `-fg` for tinted blocks |

**Gold rules (strict):**
- ✅ The cycle's **current stage** — its `StageBadge` and the active step in the timeline.
- ✅ One consequential action button: the `gold` `Button` variant (advance to the next round).
- ✅ Small accents: rating stars, a highlighted search term (`bg-gold-200`).
- ❌ Never a default/primary button. ❌ Never large background fills. ❌ Never gold text
  below `gold-600` on white.
- Warning amber (`--color-warning #b7791f`) is intentionally **browner** than UCLA gold
  so "on hold / caution" is never confused with "advancing."

### 3a. Categorical chart palette (demographics)

The demographics screen is the only place that uses a categorical color scale. The eight
hues `--color-series-1…8` are ordered so adjacent pairs stay colorblind-separable —
**assign slots in order; never reorder or recycle them.** "Prefer not to say" is an
absence of data, not a category, so it always uses `--color-series-undisclosed` (gray).
Segments always ship with a legend and a table view, so identity is never color-alone.

---

## 4. Typography

Three faces, one job each. The display face (Montserrat) carries the TBG deck brand
into headings; the sans stays quiet and legible at data sizes.

| Role | Font | Size / line-height | Weight | Use |
|---|---|---|---|---|
| Display / hero | Montserrat | ~40 / 1.05 | 700 | page hero, hero metrics |
| H1 | Montserrat | ~30 / 1.1 | 600–700 | page title |
| Section heading | Montserrat | ~24 (`text-2xl`) / tight | 700 | `SectionHeading` |
| H3 | IBM Plex Sans | 16 / 1.4 | 600 | card / subsection |
| Body | IBM Plex Sans | 14 / 1.5 | 400 | default UI text |
| Body-sm | IBM Plex Sans | 13 / 1.45 | 400 | dense secondary text |
| Caption | IBM Plex Sans | 12 / 1.4 | 500 | timestamps-as-prose, helper |
| Overline | IBM Plex Sans | 11 / 1.45 | 600 | UPPERCASE labels, eyebrows |
| Data | IBM Plex Sans + `.tabular` | 12–13 | 500 | UIDs, scores, counts, aligned dates |
| Code | IBM Plex Mono | 13 | 400–500 | genuine code / display codes only |

Use `font-display` (Montserrat) for titles and hero numbers — it carries the TBG deck
brand across into the app. Use `.tabular` on any numeric
that sits in a column. Reserve `font-mono` for actual code and identifiers, not for
"technical-looking" numbers.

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

Specs below match `client/src/components/ui.tsx` exactly. Build with those primitives.

### Buttons (`Button`)
Base: inline-flex, `gap-2`, `font-semibold`, 150ms transitions, `disabled:opacity-45
disabled:cursor-not-allowed`. Focus ring is global (§5). **One primary per view.**

Sizes: `sm` `px-3 py-1.5 text-xs rounded-lg` · `md` (default) `px-4 py-2 text-xs
font-semibold rounded-lg` · `lg` `px-5 py-2.5 text-sm font-semibold rounded-xl`.

| Variant | Classes | Use |
|---|---|---|
| `primary` | `bg-bruin-800 text-white hover:bg-bruin-900 active:bg-bruin-950 shadow-sm` | main action |
| `secondary` | `bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 hover:border-slate-400 shadow-sm` | cancel / secondary |
| `ghost` | `text-bruin-800 hover:bg-bruin-100/60` | low-emphasis / inline |
| `gold` | `bg-gold-500 text-bruin-950 font-bold hover:bg-gold-600 shadow-sm` | **the** advancement action only |
| `danger` | `bg-danger text-white hover:bg-danger-fg shadow-sm` | reject / destructive |

### Card (`Card`)
`rounded-2xl border border-slate-200/80 bg-white shadow-sm`. The default container for
grouped content.

### Section heading (`SectionHeading`)
Montserrat `text-2xl font-bold tracking-tight text-slate-900`, optional `text-xs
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
When a `headshotUrl` is passed it renders a sized thumbnail (never the full image) and
falls back to initials on load failure. Headshots are gated by the caller — Rankings, and
candidates only once the round reaches `coffee_chat`; never in name-blind reviewer flows.

### Rating stars (`RatingStars`)
Five stars; filled `text-gold-500`, empty `text-slate-200`, with the numeric mean beside
them in `.tabular`. `null` → "Not scored". Carries an `sr-only` "X out of 5".

### Progress bar (`ProgressBar`)
Segmented `rounded-full` track (`h-2 bg-slate-100`); each segment is a colored width
proportional to its share of `total`. Zero total → empty track.

### Empty state (`EmptyState`) & Spinner (`Spinner`)
`EmptyState`: centered title (`text-slate-700`) + optional hint (`text-slate-500`), padded
`py-16`. `Spinner`: centered spinning ring (`border-t-bruin-500`) with a label. Both
invite action / explain what's loading — see §9.

### Forms
- **Label:** ~12.5px, weight 600, `text-slate-700`. Required → `*` in `text-danger`.
- **Input / select / textarea:** full width, 14px, ~`px-3 py-2`, border `slate-300`,
  `rounded-lg`, `bg-white`. Focus → border `bruin` + global ring. Error → border `danger`.
- **Helper text:** ~11.5px `text-slate-500`; error variant `text-danger-fg`.
- **Checkbox/radio:** `accent-color` the bruin blue.
- **Validation copy:** say what to fix, not "invalid" (e.g. *"Enter a UCLA email ending in
  @ucla.edu."*).

### Data table
The screen reviewers live in.
- Header: ~11px, weight 600, uppercase, `text-slate-500`, `bg-slate-50`, bottom border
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

### Stage — the cycle's phase (`Stage`, `STAGE_LABELS`)

`application → coffee_chat → group_showcase → final_round → decision`. Rendered by
`StageBadge`. The rule the club chose: **gold marks *only* the stage the cycle is
currently on** (`cycle.current_stage`), so gold is in exactly one place at a time.

| Stage | Label | Active (== current_stage) | Otherwise |
|---|---|---|---|
| `application` | Application | gold `bg-gold-100 text-gold-700 border-gold-300` | neutral `bg-slate-100 text-slate-600 border-slate-200` |
| `coffee_chat` | Coffee Chat | gold (as above) | blue `bg-bruin-50 text-bruin-700 border-bruin-200` |
| `group_showcase` | Group Showcase | gold | blue |
| `final_round` | Final Round | gold | blue |
| `decision` | Decision | gold | blue |

The `application` stage reads neutral (not blue) when not active, because it's the
name-blind intake round. `stageState(stage, current)` returns `complete | active | draft`
for timeline rendering.

### Status — where an applicant stands within their stage (`ApplicationStatus`)

Rendered by `StatusBadge`.

| Status | Label (UI) | Color | Meaning |
|---|---|---|---|
| `in_progress` | In progress | slate `bg-slate-100 text-slate-600` | still in the current round |
| `advanced` | Advanced | blue `bg-bruin-50 text-bruin-700` | moved to the next round |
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
- **Dark mode:** not implemented — the app ships a single light theme. Everything is
  tokenized, so a dark theme could be added by overriding the `@theme` colors, but no
  `dark:` variants exist today.
- **Rendered styleguide:** there is no standalone styleguide HTML page; the running app
  and `ui.tsx` are the live reference.
