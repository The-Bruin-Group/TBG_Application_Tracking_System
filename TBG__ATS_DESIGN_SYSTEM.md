# The Bruin Group — ATS Design System

Implementation spec for the applicant tracking system. This is the **source of truth** for
visual style. A rendered reference (`tbg-ats-styleguide.html`) shows the same system in the
browser; when the two disagree, **this document wins**.

Palette is anchored on the official **UCLA brand colors**. Fonts are open-source
(Bricolage Grotesque, Inter, JetBrains Mono via Google Fonts).

---

## How to use this doc (for the implementing agent)

1. **Tokens are canonical.** Define the CSS custom properties in §2 once, globally. Never
   hardcode a hex value in a component — reference the token (`var(--blue-500)`, etc.).
2. **Build components to the specs in §6**, using only tokens. Every value listed there
   resolves to a token in §2.
3. **The status model in §7 is domain-critical** — apply it identically everywhere an
   applicant's stage is shown (badges, table cells, filters, pipeline).
4. **Honor the quality floor in §8** on every component (focus rings, contrast, reduced
   motion, min row height).
5. If the stack is Tailwind or a CSS-in-JS system, map these tokens into that system's
   theme rather than inventing parallel values. Ask before introducing any color, font, or
   spacing value not defined here.

---

## 1. Principles

1. **Blue leads, gold is earned.** UCLA Blue (`--blue-500`) carries all structural work:
   primary actions, links, focus, active nav. **Gold is reserved** for a single meaningful
   signal (a candidate advancing) plus sparing highlights — never a default button, never a
   large fill. At UI contrast, gold reads as "caution," so it is used intentionally, not as
   chrome.
2. **Status is the interface.** An ATS lives on where each applicant stands. Every stage
   maps to one color and one word, used identically across badges, tables, and filters.
3. **Neutrals do the heavy lifting.** ~90% of the surface is tables and forms. Use the
   blue-tinted slate ramp for structure; reserve saturated color for meaning.
4. **Data reads as data.** UIDs, timestamps, scores, and counts use the mono face with
   tabular figures so columns align. Names and prose use the body face.

---

## 2. Design Tokens (canonical)

```css
:root {
  /* Brand — UCLA Blue (primary / structural) */
  --blue-50:#EFF6FC;  --blue-100:#DAEBFE; --blue-200:#B4D3F0;
  --blue-300:#8BB8E8; --blue-400:#4E93CE; --blue-500:#2774AE;   /* core */
  --blue-600:#216395; --blue-700:#1A4F78; --blue-800:#003B5C;   /* UCLA darkest */
  --blue-900:#002A42;

  /* Brand — UCLA Gold (accent, restrained) */
  --gold-50:#FFFBEB; --gold-100:#FFF3C4; --gold-200:#FFE699;
  --gold-300:#FFD965; --gold-400:#FFD100;   /* UCLA gold */
  --gold-500:#FFB81C; --gold-600:#B9820A;   /* gold-on-white text */
  --gold-700:#8A6108;

  /* Neutral — slate backbone (blue-tinted) */
  --n-0:#FFFFFF;  --n-50:#F7F9FB; --n-100:#EEF2F6; --n-200:#E1E7EE;
  --n-300:#CAD3DE; --n-400:#9AA7B7; --n-500:#6B7A8D; --n-600:#4E5B6B;
  --n-700:#37424F; --n-800:#232C36; --n-900:#131A21;

  /* Semantic */
  --success:#1E8E5A; --success-bg:#E7F5EE; --success-fg:#14663F;
  --warning:#B7791F; --warning-bg:#FCF2E1; --warning-fg:#8A5A11;
  --danger:#C0392B;  --danger-bg:#FBEBE9;  --danger-fg:#8E271C;
  --info:#216395;    --info-bg:#EFF6FC;    --info-fg:#1A4F78;

  /* Roles (alias tokens — reference these in components) */
  --bg:var(--n-50);            --surface:var(--n-0);
  --border:var(--n-200);       --border-strong:var(--n-300);
  --text:var(--n-800);         --text-muted:var(--n-500);   --text-subtle:var(--n-400);
  --primary:var(--blue-500);   --primary-hover:var(--blue-600); --primary-press:var(--blue-700);

  /* Type */
  --font-display:"Bricolage Grotesque", system-ui, sans-serif;
  --font-body:"Inter", system-ui, sans-serif;
  --font-mono:"JetBrains Mono", ui-monospace, monospace;

  /* Radius */
  --r-sm:4px; --r-md:6px; --r-lg:8px; --r-xl:12px; --r-pill:999px;

  /* Elevation */
  --sh-sm:0 1px 2px rgba(3,25,45,.06), 0 1px 1px rgba(3,25,45,.04);
  --sh-md:0 2px 6px rgba(3,25,45,.07), 0 4px 12px rgba(3,25,45,.06);
  --sh-lg:0 10px 28px rgba(3,25,45,.12), 0 4px 10px rgba(3,25,45,.06);
  --ring:0 0 0 3px rgba(39,116,174,.35);   /* focus ring */

  /* Spacing — 4px base */
  --s-1:4px; --s-2:8px; --s-3:12px; --s-4:16px; --s-5:20px;
  --s-6:24px; --s-8:32px; --s-10:40px; --s-12:48px;
}
```

**Font loading:**
```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Inter:wght@400;450;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
```

**Global base:** body uses `--font-body`, `14px`, `line-height:1.5`, color `--text`,
background `--bg`, `-webkit-font-smoothing:antialiased`.

---

## 3. Color Usage

| Role | Token | Notes |
|---|---|---|
| Primary action / link / active nav | `--primary` (`--blue-500`) | hover `--primary-hover`, pressed `--primary-press` |
| Headings / high-emphasis text | `--blue-900` / `--blue-800` | display face |
| Body text | `--text` (`--n-800`) | |
| Muted / secondary text | `--text-muted` (`--n-500`) | |
| Subtle / placeholder / disabled | `--text-subtle` (`--n-400`) | |
| Surface (cards, table, inputs) | `--surface` (`--n-0`) | |
| App background | `--bg` (`--n-50`) | |
| Borders | `--border` / `--border-strong` | strong for inputs & interactive edges |
| Accent / advancing signal | `--gold-400` (fill), `--gold-600/700` (text on white) | **restrained — see §7** |
| Success / Warning / Danger / Info | semantic tokens | pair `-bg` + `-fg` for tinted blocks |

**Gold rules (strict):**
- ✅ The "advance / interviewing" status and its badge.
- ✅ One consequential action button (e.g. *Advance to Round 2*).
- ✅ Small accents: a hairline, an eyebrow rule, a logo mark.
- ❌ Never a default/primary button. ❌ Never large background fills. ❌ Never gold text
  smaller than semibold on white below `--gold-600`.
- Warning amber (`--warning #B7791F`) is intentionally **browner** than UCLA gold so
  "on hold" is never confused with "advancing."

---

## 4. Typography

Three faces, one job each. Personality lives in the display face; body stays quiet and
legible at data sizes.

| Role | Font | Size / line-height | Weight | Tracking | Use |
|---|---|---|---|---|---|
| Display | Bricolage Grotesque | 40 / 1.05 | 700 | -0.025em | page hero |
| H1 | Bricolage Grotesque | 30 / 1.1 | 600 | -0.02em | page title |
| H2 | Bricolage Grotesque | 22 / 1.25 | 600 | -0.015em | section title |
| H3 | Inter | 16 / 1.4 | 600 | — | card / subsection |
| Body | Inter | 14 / 1.5 | 400 | — | default UI text |
| Body-sm | Inter | 13 / 1.45 | 400 | — | dense secondary text |
| Caption | Inter | 12 / 1.4 | 500 | — | timestamps-as-prose, helper |
| Overline | Inter | 11 / 1.45 | 600 | +0.1em, UPPERCASE | labels, eyebrows |
| Data / mono | JetBrains Mono | 13 | 500 | — | UIDs, scores, timestamps; `font-variant-numeric:tabular-nums` |

App default UI size is **14px**. Use mono + `tabular-nums` for anything numeric that sits in
a column (applicant UIDs, scores, counts, aligned dates).

---

## 5. Spacing, Radius, Elevation

- **Spacing:** 4px base — `--s-1`…`--s-12`. Use these for padding/margins/gaps; avoid
  arbitrary pixel values.
- **Radius:** `sm 4` (chips/inputs), `md 6` (buttons), `lg 8` (cards/wrappers),
  `xl 12` (large panels), `pill` (badges/toggles).
- **Elevation:** `sm` for resting cards, `md` for popovers/menus, `lg` for modals/dialogs.
  Shadows are subtle and cool-tinted — professional, not playful.
- **Focus:** every interactive element shows `--ring` on `:focus-visible`.

---

## 6. Components

Values below are exact and match the rendered reference. Build with tokens.

### Buttons
Base: `--font-body`, 13.5px, weight 600, padding `10px 16px`, radius `--r-md`, 8px gap for
icons, transitions on background/border/color. `:focus-visible` → `--ring`.
Disabled → `opacity:.45; cursor:not-allowed`. Sizes: sm `7px 12px / 12.5px`,
lg `13px 22px / 14.5px`. **One primary per view.**

| Variant | Background | Text | Border | Hover | Use |
|---|---|---|---|---|---|
| Primary | `--primary` | `#fff` | — | `--primary-hover` | main action |
| Secondary | `--surface` | `--n-700` | `--border-strong` | bg `--n-50`, border `--n-400` | cancel / secondary |
| Ghost | transparent | `--primary` | — | bg `--blue-50` | low-emphasis / inline |
| Gold | `--gold-400` | `--blue-900` | — | `--gold-500` | **the** advancement action only |
| Danger | `--danger` | `#fff` | — | `--danger-fg` | reject / destructive |

### Status badges
Pill (`--r-pill`), 12px / weight 600, padding `3px 10px`, 1px border, a 6px leading dot in
`currentColor`. One badge style per status — see §7 for the color mapping. "Withdrawn" adds
`text-decoration:line-through`.

### Pipeline strip
Horizontal equal-width stages, each with a 3px top bar in the stage color, a bold label, and
a count. The active/interview stage gets a `--gold-50` background tint + gold top bar (the
brand moment).

### Forms
- **Label:** 12.5px, weight 600, `--n-700`, 6px below. Required → `*` in `--danger`.
- **Input / select / textarea:** full width, 14px, padding `9px 12px`, border
  `--border-strong`, radius `--r-md`, background `--surface`.
  Focus → border `--primary` + `--ring`. Error → border `--danger`; focus ring
  `rgba(192,57,43,.28)`.
- **Helper text:** 11.5px `--text-muted`; error variant `--danger-fg`.
- **Checkbox/radio:** `accent-color:--primary`. **Toggle:** 38×22 pill, `--n-300` off /
  `--primary` on, 18px white knob with `--sh-sm`.
- **Validation copy:** say what to fix, not "invalid." e.g. *"Enter a full address ending in
  @ucla.edu."*

### Data table
The screen reviewers live in.
- Header: 11px, weight 600, uppercase, `+0.05em`, `--text-muted`, background `--n-50`,
  bottom border `--border`, padding `11px 16px`, left-aligned.
- Cell: `12px 16px`, border-bottom `--border`, `--n-700`, vertically centered.
- Row hover: background `--n-50`.
- **UID / dates:** mono, 12px, `--text-muted`. **Scores/counts:** mono, `tabular-nums`,
  **right-aligned**; empty = `—`.
- **Applicant cell:** 30px round avatar (initials, white on a status-neutral brand color) +
  name (13px, weight 600, `--n-800`) over a muted meta line.

### Tabs
Row with bottom border `--border`. Tab: `9px 14px`, 13px, weight 500, `--text-muted`;
active → `--primary`, weight 600, 2px bottom border `--primary`. Optional count pill (mono,
11px) — active pill uses `--blue-100` / `--blue-700`.

### Alerts
Flex row, radius `--r-lg`, 1px border, padding `13px 16px`, 20px round leading icon (white
glyph on the semantic color). Four variants pair `--{semantic}-bg` + `--{semantic}` border +
`--{semantic}-fg` text. **Voice:** state what happened and the next step, in the interface's
voice — errors don't apologize and are never vague.

---

## 7. Status Model (domain-critical)

Every applicant stage maps to exactly one color + one label, used identically everywhere.
Suggested `status` enum values are provided to align UI with the schema; adjust to match the
actual cycle/round model.

| Label (UI) | Suggested enum | Color token | Badge intent | Meaning |
|---|---|---|---|---|
| Submitted | `submitted` | `--n-500` (neutral) | slate | received, not yet triaged |
| Under Review | `under_review` | `--blue-500` | blue | actively being screened |
| Interviewing | `interviewing` | `--gold-400` | **gold** | in an interview round — **the advancing state** |
| Offer Extended | `offer` | `--success` | green | advanced to offer/accept |
| Waitlisted | `waitlisted` | `--warning` | amber | on hold |
| Rejected | `rejected` | `--danger` | red | not moving forward |
| Withdrawn | `withdrawn` | `--n-400` (muted) | slate, strikethrough | applicant withdrew |

**Why gold marks "Interviewing":** the interview round is the highest-signal moment in
recruitment — where the org actually meets future members. Anchoring the brand's most
recognizable color there makes the live stage impossible to miss in a dense table, and it's
the one place gold isn't decorative.

If a cycle has multiple interview rounds (Round 1 / Round 2 / Case / Social), keep them all
under the single gold "Interviewing" family and disambiguate with the round label or tab —
don't introduce new status colors per round.

---

## 8. Quality Floor (apply everywhere)

- **Contrast:** body text meets WCAG AA. Gold text on white must be `--gold-600` or darker.
- **Focus:** visible `--ring` on `:focus-visible` for every interactive element; never
  remove outlines without a replacement.
- **Keyboard:** tables, tabs, menus, and dialogs are fully keyboard-operable.
- **Reduced motion:** `@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`.
- **Density:** minimum interactive target 32px; table rows ≥ 44px including padding.
- **Responsive:** layouts hold down to mobile; sidebars collapse.

---

## 9. Voice & Copy

- Sentence case for labels and buttons; name things by what the user controls
  ("Advance to Round 2", not "Submit").
- An action keeps its name through the flow: a button that says *Advance* produces a toast
  that says *Advanced*.
- Empty states invite action ("No applicants in this round yet."); errors explain the fix.
- Plain verbs, no filler.

---

## Open decisions (confirm before building screens)

- **Status vocabulary / enum** — align the table in §7 with the real cycle + `round` model
  in the schema.
- **Dark mode & compact density** — both are cheap now since everything is tokenized; decide
  before layouts are built on top.
- **Token target format** — this doc ships CSS custom properties. If the frontend is Tailwind
  or CSS-in-JS, request a mapped `theme` / `tokens.ts` and it can be generated from these
  same values.
