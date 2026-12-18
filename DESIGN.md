---
name: MailOcean
description: Internal cold-email outreach console. AppWave ink and mint, frosted glass, dense data.
colors:
  backdrop-dark: "#0b0b10"
  backdrop-light: "#eef1f5"
  glass-panel-dark: "rgb(22 22 28 / 0.64)"
  glass-panel-light: "rgb(255 255 255 / 0.62)"
  glass-dense-dark: "rgb(18 18 23 / 0.86)"
  glass-dense-light: "rgb(255 255 255 / 0.88)"
  glass-float-dark: "rgb(22 22 28 / 0.94)"
  glass-float-light: "rgb(255 255 255 / 0.94)"
  ink: "#0b0b10"
  paper: "#ffffff"
  text-secondary-dark: "#c5c2c2"
  text-secondary-light: "#3f424b"
  text-muted-dark: "#99a1af"
  text-muted-light: "#5d6370"
  mint: "#6ee7b7"
  mint-ink-light: "#047857"
  coral-dark: "#f2603c"
  coral-light: "#c2410c"
  amber-dark: "#fcd34d"
  amber-light: "#92400e"
typography:
  display:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
rounded:
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  full: "9999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "12": "48px"
components:
  button-primary-dark:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "36px"
  button-primary-light:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    height: "36px"
  badge:
    rounded: "{rounded.full}"
    typography: "{typography.label}"
    height: "20px"
    padding: "0 8px"
---

# Design System: MailOcean

## Overview

**Creative North Star: "Sea Glass"**

Frosted, worn-smooth panels floating over deep ink water, with AppWave's mint as the only light caught in the glass. This is an Operate surface: a small sales team scans tables, stats and replies all day, so the glass is atmosphere and the data stays crisp. Translucency shows on the chrome (sidebar, stat cards, top bar) where the backdrop glow can read through it. Wherever people read rows of text, surfaces get close to opaque. Dark is the reference theme because AppWave's own site is dark-only. Light is the same system in daylight: pale cool paper with faint mint and sky tide glows.

**Key characteristics**
- Monochrome ink/white actions from AppWave (white primary on ink). Mint `#6ee7b7` is the one brand colour, used sparingly.
- Three glass levels. Opacity rises with text density and with how likely content is to scroll underneath.
- One typeface (Geist) with tabular numerals for all figures.
- A 1px specular top edge on every glass surface (AppWave's `inset 0 1px 0 white/6`).
- Signature: the **wave**. AppWave's logo underline appears as the progress glyph (sending, syncing, AI classifying) and the empty-state mark, and nowhere else.
- Brand voice from appwave.dev is plain, direct, no jargon. UI copy follows it: sentence case, verb-first actions ("Pause campaign", "Mark as interested").

**Sources.** Brand values were extracted on 2026-12-11 from https://appwave.dev/en (HTML), its CSS bundle `https://appwave.dev/_next/static/chunks/2kskf6wswd3v9.css` (`--surface-base #0b0b10`, `--surface-raised #111116`, `--surface-overlay #1a1a20`, `--text-primary #fff`, `--text-secondary #c5c2c2`, `--text-muted #99a1af`, `--text-decor #7a808a`, `--confirm #6ee7b7`, required-field marker `#f2603c`, `--motion-ease cubic-bezier(.16,1,.3,1)`, `--dur-micro/short/long .12/.24/.36s`, Inter 400/500/600, glass `rgba(25,25,25,.6)` + `border white/8` + `backdrop-blur-xl`), and the logo at https://appwave.dev/logo_white.svg plus `/og-image.png`. The following are **derived for MailOcean and are not AppWave brand values**: the whole light theme, sky/violet/amber hues, the chart palette, the classification colours and the glass alpha levels. Supporting guidance: ui-ux-pro-max (glassmorphism style entry, Inter "Spatial Clear" pairing) and the Vercel Web Interface Guidelines.

## Colors

Ink and white do the work. Mint marks "live / positive / selected". Every other hue carries a meaning (status, classification, chart series) and never decorates.

Theme switching follows shadcn: light values on `:root` and dark values on `.dark` (class on `<html>`). The default follows the system setting, and the user can override it. Set `color-scheme` per theme, and set `<meta name="theme-color">` to `--background`.

### Backdrop (what glass sits on)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--background` | `#eef1f5` | `#0b0b10` (brand surface-base) | Solid page colour, theme-color meta |
| `--backdrop-glow` | `radial-gradient(60rem 40rem at 10% -10%, rgb(110 231 183 / .22), transparent 60%), radial-gradient(50rem 36rem at 100% 110%, rgb(125 211 252 / .18), transparent 60%)` | same shapes with mint `/.14` and sky `/.10` | Painted once on a `position: fixed; inset: 0; z-index: -1` layer behind the shell. Never `background-attachment: fixed` |

The backdrop is only these two soft glows. No photos, video, dot patterns or charts go behind glass.

### Glass surfaces

| Token (Tailwind / shadcn alias) | Light | Dark | Opaque fallback L / D | Blur | Use |
|---|---|---|---|---|---|
| `--glass-panel` (`--sidebar`) | `rgb(255 255 255 / .62)` | `rgb(22 22 28 / .64)` | `#ffffff` / `#111116` | `--blur-panel` 24px, `saturate(140%)` | Sidebar, stat cards, empty states. Decorative, short text only |
| `--glass-dense` (`--card`) | `rgb(255 255 255 / .88)` | `rgb(18 18 23 / .86)` | `#ffffff` / `#111116` | `--blur-dense` 16px | Data tables, inbox list, reading pane, forms, settings |
| `--glass-float` (`--popover`) | `rgb(255 255 255 / .94)` | `rgb(22 22 28 / .94)` | `#ffffff` / `#1a1a20` | `--blur-float` 32px | Anything content scrolls under or that floats: top bar, sticky table headers, bulk-action bar, menus, popovers, dialogs, sheets, toasts |
| `--scrim` | `rgb(11 11 16 / .32)` | `rgb(0 0 0 / .60)` | same | 4px | Behind dialogs and sheets |

### Lines, fills, highlights

| Token | Light | Dark | Use |
|---|---|---|---|
| `--border` | `rgb(11 11 16 / .08)` | `rgb(255 255 255 / .08)` (brand) | Glass edges, dividers, row separators |
| `--input` | `rgb(11 11 16 / .44)` | `rgb(255 255 255 / .34)` | Form control borders: ≥3:1 against `--glass-dense` (3.0 / 3.1) |
| `--field` | `#ffffff` | `rgb(255 255 255 / .04)` | Input, select and textarea fill |
| `--glass-highlight` | `inset 0 1px 0 rgb(255 255 255 / .70)` | `inset 0 1px 0 rgb(255 255 255 / .06)` (brand) | Specular top edge on every glass surface |
| `--muted` | `rgb(11 11 16 / .04)` | `rgb(255 255 255 / .05)` | Skeletons, inset wells, code blocks |
| `--accent` (shadcn: **hover tint**, not brand) | `rgb(11 11 16 / .06)` | `rgb(255 255 255 / .08)` | Row, menu item and ghost button hover |
| `--secondary` | `rgb(11 11 16 / .05)` | `rgb(255 255 255 / .06)` | Secondary button fill |

### Text

| Token | Light | Dark | Use |
|---|---|---|---|
| `--foreground` (= `--card-/--popover-/--secondary-/--accent-foreground`) | `#0b0b10` | `#ffffff` (brand) | Names, subjects, values, headings |
| `--text-secondary` | `#3f424b` | `#c5c2c2` (brand) | Snippets, metadata, body copy |
| `--muted-foreground` | `#5d6370` | `#99a1af` (brand) | Timestamps, helper text, table headers, placeholders |
| `--text-decor` | `#9aa0aa` | `#7a808a` (brand) | Non-informational glyphs only. **Never text** |

### Brand, action, status

| Token | Light | Dark | Use |
|---|---|---|---|
| `--primary` / `--primary-foreground` | `#0b0b10` / `#ffffff` | `#ffffff` / `#0b0b10` | Primary buttons, selected segmented control, checked checkbox |
| `--brand` | `#6ee7b7` | `#6ee7b7` (brand `--confirm`) | Mint fills: unread dot, live dot, glows, progress wave. Never text on light |
| `--brand-ink` | `#047857` | `#6ee7b7` | Mint as text or line: tide line, positive deltas, inline links in AI notes |
| `--success` | = `--brand-ink` | = `--brand-ink` | Delivered, connected, healthy mailbox |
| `--warning` | `#92400e` | `#fcd34d` | Warm-up limits, bounce-rate alerts |
| `--destructive` | `#c2410c` | `#f2603c` (brand required marker) | Errors, delete, disconnect, required `*` |
| `--destructive-foreground` | `#ffffff` (5.18:1) | `#0b0b10` (6.09:1) | Text on destructive fill |
| `--info` | `#075985` | `#7dd3fc` | Neutral system notices |
| `--ring` (= `--sidebar-ring`) | `#0b0b10` | `#ffffff` | Focus ring (see Accessibility) |

Status backgrounds (alerts, banners) use the hue at 14% (light) or 16% (dark) alpha over the surface, with the text colour from this table.

### Reply classification

Badges always show a 6px dot and the text label, so the classification never depends on colour alone. The contrast column is badge text on its own tint over `--glass-dense`.

| Class | Token prefix | Light fg / tint | Dark fg / tint | Contrast L / D |
|---|---|---|---|---|
| Interested | `--cls-interested` | `#046c4e` / `rgb(16 185 129 / .14)` | `#6ee7b7` / `rgb(110 231 183 / .16)` | 5.51 / 8.08 |
| Not interested | `--cls-not-interested` | `#3f424b` / `rgb(11 11 16 / .06)` | `#c5c2c2` / `rgb(255 255 255 / .08)` | 8.59 / 8.15 |
| Out of office | `--cls-ooo` | `#8a3c0b` / `rgb(245 158 11 / .14)` | `#fcd34d` / `rgb(245 158 11 / .16)` | 6.72 / 9.35 |
| Unsubscribe | `--cls-unsubscribe` | `#5b21b6` / `rgb(139 92 246 / .14)` | `#c4b5fd` / `rgb(167 139 250 / .16)` | 7.35 / 7.52 |
| Other | `--cls-other` | `#075985` / `rgb(14 165 233 / .14)` | `#7dd3fc` / `rgb(56 189 248 / .16)` | 6.39 / 8.01 |

Each class defines `-fg` and `-bg`, for example `--cls-interested-fg` and `--cls-interested-bg`. The dot uses `-fg`.

### Chart series

Contrast is against `--glass-dense` (non-text minimum 3:1). shadcn ships `--chart-1..5`; `--chart-6` is added alongside.

| Token | Light | Dark | Contrast L / D | Default meaning |
|---|---|---|---|---|
| `--chart-1` | `#059669` | `#6ee7b7` | 3.65 / 11.70 | Replies / positive (mint) |
| `--chart-2` | `#0284c7` | `#7dd3fc` | 3.97 / 10.70 | Sent |
| `--chart-3` | `#7c3aed` | `#c4b5fd` | 5.52 / 9.66 | Opens / clicks |
| `--chart-4` | `#a16207` | `#fcd34d` | 4.77 / 12.37 | Out of office / warm-up |
| `--chart-5` | `#d9480f` | `#f2603c` | 4.16 / 5.53 | Bounces / errors |
| `--chart-6` | `#64748b` | `#99a1af` | 4.61 / 6.86 | Other / baseline |

### Named rules

**The One Light Rule.** Mint is the only brand hue. It covers less than 5% of any screen: dots, the tide line, one chart series, the progress wave. Primary buttons are ink or white, never mint.

**The Meaning-Only Rule.** Amber, violet, sky and coral appear only as status, classification or chart series. They never decorate.

## Typography

**Family:** Geist (Vercel, SIL OFL 1.1) via `next/font/google` as the variable font, `subsets: ["latin", "latin-ext"]` (Polish diacritics), exposed as `--font-geist` and mapped to `--font-sans`. Fallback is `system-ui, sans-serif`; `next/font` generates a metric-adjusted fallback face, so the swap does not shift layout. Geist replaced Inter (AppWave's face) in December 2026: a slightly more technical grotesk that reads well in dense tables and has crisper figures.
**Mono:** the system stack `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace` (AppWave's `--font-mono`). Use it only for DNS records (SPF/DKIM/DMARC), message IDs, raw headers and API keys.

**Character:** a single neutral grotesk lets the glass and the data carry the identity. Hierarchy comes from weight and colour, not extra faces.

Use the Tailwind 4 default type scale unchanged (shadcn assumes it):

| Role | Utility | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|---|
| Display | `text-3xl` | 30 / 36 | 600 | -0.02em | Stat values (always `tabular-nums`) |
| Page title | `text-2xl` | 24 / 32 | 600 | -0.02em | The one h1 per page, in `PageHeader` |
| Headline | `text-xl` | 20 / 28 | 600 | -0.01em | Standalone page titles (sign-in card), secondary stat values |
| Title | `text-base` | 16 / 24 | 600 | 0 | Card and dialog titles, reading-pane subject |
| Body | `text-sm` | 14 / 20 | 400 | 0 | Default UI, table cells, forms |
| Reading | `text-base` | 16 / 24 | 400 | 0 | Email bodies in the reading pane, max `68ch` (brand `--measure`) |
| Label | `text-xs` | 12 / 16 | 500 | 0 | Badges, table headers, captions, timestamps. Nothing below 12px |

- **Tabular numerals** (`tabular-nums`) on every stat, numeric table column, date/time, percentage, count badge and chart axis. Geist's figures are proportional by default, so `globals.css` sets `font-variant-numeric: tabular-nums` on every `<table>` and `<time>`; elsewhere add the utility.
- Weight 500 for nav, buttons and labels; 600 for headings, stat values and the sender of an unread message. No 700.
- Sentence case everywhere, with no all-caps headers. Use `text-wrap: balance` on headings and `truncate` with `min-w-0` on table and list text.

## Layout

The spacing base is Tailwind's `--spacing: 0.25rem`. Use only steps 1, 2, 3, 4, 5, 6, 8, 12 (4–48px). Density is high.

| Token | Value | Use |
|---|---|---|
| `--sidebar-width` | 15rem (240px), or the 4rem icon rail the member chose; from `lg` only | App shell |
| `--topbar-height` | 3.5rem (56px) | Sticky top bar |
| `--row-height` | 2.5rem (40px) | Table rows. Inbox rows are 4.5rem (72px) |
| `--control-height` | 2.25rem (36px). `sm` 2rem, `lg` 2.5rem | Buttons, inputs, selects |
| Page padding | 24px (`p-6`), 16px below `md` | Content area |
| Panel padding | 20px (`p-5`) cards, 24px dialogs | |
| Gaps | 16px between panels, 8–12px inside | |

Breakpoints are the Tailwind defaults (family rules: `../design-system/DESIGN.md` §5). Below `lg` the sidebar is an off-canvas sheet behind the top bar's menu button (the top bar then shows the wordmark, theme toggle and account menu), so tablets get the full width for dense data. The inbox is two-pane at `lg` and up, single-pane with a back button below. The shell (sidebar, top bar, menu sheet, inbox panes) switches on the viewport; everything inside a page switches on the room the page gets: `<main>` is `@container/main` and page layouts use `@2xl/main:` … `@5xl/main:` (main is about 22rem wide at 390 px, 45 at 768, 46 at 1024, 62 at 1280 and 69 from 1440, so `@6xl/main` never fires). The page never scrolls sideways; `e2e/responsive.spec.ts` checks every main page at 320, 390, 768, 1024, 1440 and 1920 px.

Tables: the table container (`ui/table.tsx`) is an unnamed `@container`. Its inline-size containment makes a wide table scroll inside its panel instead of widening the page, and cells hide by priority with container queries (`hidden @xl:table-cell`). The first column caps so it fits a phone (`max-w-[min(14.5rem,100cqw_-_…)]`). Put the width limit and `truncate` on an element inside the cell: CSS leaves `max-width` on a `<td>` undefined, so only some engines honour it. Every other horizontal scroll box (`overflow-x-auto` around raw tables, tab rows, `<pre>`) gets `contain-inline-size`; native `input[type=file]` ignores containment and gets `w-full`. Grid and flex children holding long or truncated text, selects or inputs get `min-w-0`.

## Elevation & Depth

Depth comes from translucency, blur and the specular edge. Shadows are soft and ambient, never structural.

| Level | Fill | Backdrop filter | Border | Shadow (light / dark) |
|---|---|---|---|---|
| 0 Backdrop | `--background` + `--backdrop-glow` | none | none | none |
| 1 Panel | `--glass-panel` | `blur(24px) saturate(140%)` | `--border` | `0 1px 2px rgb(11 11 16/.04), 0 8px 24px rgb(11 11 16/.06)` / `0 8px 32px rgb(0 0 0/.35)` |
| 2 Dense | `--glass-dense` | `blur(16px)` | `--border` | same as level 1 |
| 3 Float | `--glass-float` | `blur(32px) saturate(140%)` | `--border` | `0 12px 40px rgb(11 11 16/.14)` / `0 16px 48px rgb(0 0 0/.55)` |

Every level adds `--glass-highlight` to its box-shadow. Tailwind tokens are `--blur-panel: 24px`, `--blur-dense: 16px`, `--blur-float: 32px`, `--shadow-panel`, `--shadow-float`.

**The No-Nesting Rule.** Glass never sits inside glass. Elements inside a glass surface use `--muted` or `--accent` tints and no `backdrop-filter`. Nested backdrop filters cost GPU time and sample only their parent.

**The In-Flow Rule.** Panel and Dense surfaces stay in document flow and never overlap other content. Anything sticky, fixed or floating is Float.

## Shapes

`--radius: 0.75rem`. The shadcn derivation gives `sm` 8px, `md` 10px, `lg` 12px, `xl` 16px.

- `full`: badges, avatars, icon buttons, toggles (AppWave's icon buttons are round).
- `md`: buttons, inputs, selects, menu items.
- `lg`: table panels, stat cards, inbox panes.
- `xl`: dialogs, sheets, empty-state panels (AppWave's glass cards use 16px).
- Dividers are 1px `--border`. Icons are Lucide, 16px in UI and 20px in empty states, stroke 1.75. No emoji.

## Motion

| Token | Value | Use |
|---|---|---|
| `--ease-glide` | `cubic-bezier(.16, 1, .3, 1)` (brand) | All enters |
| `--ease-exit` | `cubic-bezier(.4, 0, 1, 1)` | Exits |
| `--dur-micro` | 120ms (brand) | Hover, press, colour, every exit |
| `--dur-short` | 240ms (brand) | Popover, menu, tooltip, toast enter (AppWave `dropdown-in`: `scale(.96) translateY(-4px)` → none) |
| `--dur-long` | 360ms (brand) | Dialog and sheet enter, sidebar collapse |

- Animate only `opacity`, `transform`, `color`, `background-color` and `border-color`. Never `transition: all`. Never animate `backdrop-filter`, blur or alpha levels.
- Progress wave: an SVG sine stroke (the AppWave logo underline shape) translating 1.6s linear infinite, at most one per view. `Button pending` shows it before the label and sets `aria-busy`.
- Utilities in `globals.css`:
  - `animate-enter`: page content and stat tiles settle in from `opacity .4` and `translateY(4px)` over 240ms.
  - `animate-pop`: nav counts and unread dots.
  - `animate-tide-in`: the active nav tide line grows from its centre.
  - `animate-tide-rise`: chart bars rise from the baseline, 12ms apart, capped at 360ms.
  - `animate-live`: one soft ring every 2.4s around the dot of a live campaign, on the campaign page only.
  - `animate-wave-drift`.
- Buttons press to `scale(.98)` and transition only colour, opacity and transform (120ms).
- `prefers-reduced-motion: reduce`: remove all transforms, cap fades at 120ms, show a static wave next to the text "Sending…" or "Syncing…", turn off skeleton shimmer and smooth scroll. The global rule also drops animation delays, so staggered elements never wait hidden.

## Accessibility (glass-specific)

**Worst-case backdrop.** Panel and Dense are in-flow, so their worst backdrop is the glow at its peak, with both gradients composited (light `#c3eaeb`, dark `#233b3c`). Float surfaces can have anything scroll under them, so their worst case is a solid opposite-polarity block (`#0b0b10` under light, `#ffffff` under dark). The ratios below use that alpha-composited result, before blur, which only averages toward the mean.

| Text token on… | Panel L / D | Dense L / D | Float (worst) L / D | Opaque fallback (worst: `#fff` / `#1a1a20`) L / D |
|---|---|---|---|---|
| `--foreground` | 17.84 / 15.94 | 19.01 / 17.84 | 17.24 / 15.43 | 19.63 / 17.32 |
| `--text-secondary` | 9.12 / 9.01 | 9.72 / 10.08 | 8.81 / 8.72 | 10.04 / 9.79 |
| `--muted-foreground` | 5.48 / 6.13 | 5.84 / 6.86 | 5.29 / 5.93 | 6.03 / 6.66 |
| `--brand-ink` | 4.98 / 10.46 | 5.31 / 11.70 | 4.82 / 10.12 | 5.48 / 11.36 |
| `--destructive` | 4.70 / 4.94 | 5.01 / 5.53 | 4.55 / 4.79 | 5.18 / 5.37 |
| `--warning` | 6.44 / 11.05 | 6.87 / 12.37 | 6.23 / 10.70 | 7.09 / 12.01 |

Every text token meets 4.5:1 on every level in both themes. Never put these colours on lower alphas than listed, and never put text directly on the backdrop.

Rules:
1. **Density decides opacity.** Body text, tables, lists, the inbox and forms use Dense or Float. Panel carries at most a heading, a label and a number.
2. **No busy backdrops.** If a backdrop ever gains an image or pattern (sign-in, marketing), every text-bearing surface above it is Dense or higher.
3. **Opaque fallback.** Swap every `--glass-*` to its opaque fallback and drop `backdrop-filter` when `@media (prefers-reduced-transparency: reduce)` matches, when `@supports not (backdrop-filter: blur(1px))` matches, or when `html[data-surface="solid"]` is set (a future user preference hook). In light fallback mode cards keep `--border` and `--shadow-panel` so they still separate from `#eef1f5`.
4. **Focus on glass.** `:focus-visible` draws a 2px solid `--ring` outline with a 2px offset, which is ≥15:1 against every glass level. Never remove it. Sticky top bars and bulk bars must not cover the focused row (`scroll-margin-top: var(--topbar-height)` + header height).
5. **Non-text contrast.** Input borders (`--input`), chart series and the active tide line (`--brand-ink`) are ≥3:1 against their surface. Selected and active states always pair colour with a second cue (weight, tide line, check icon).
6. **Targets.** At least 24×24px on desktop (controls are 32–40px tall). At least 44×44px for touch below `md`.
7. Set `color-scheme` to match the theme so native scrollbars and inputs render correctly, and keep `theme-color` in sync with `--background`.

## Components

### App shell
- Backdrop layer, then sidebar (Panel, full height, sticky) and main column. The top bar (Float, 56px, sticky, bottom `--border`) holds the page title or breadcrumb, a search/command trigger (⌘K), the theme toggle and the account menu.
- Nav item: 36px tall, `md` radius, 16px icon, 14/500 `--text-secondary`. Hover uses `--accent`. Active is `--accent` + `--foreground` + a 2px `--brand-ink` **tide line** on the inner left edge, plus `aria-current="page"`.
- Wordmark: the MailOcean mark followed by "mailocean" in lowercase Geist 600, echoing AppWave's lowercase wordmark. The AppWave logo does not appear in the app.
- Mark (`LogoMark` in `src/components/wave-mark.tsx`, static copies in `src/app/icon.svg`, `favicon.ico`, `apple-icon.png`): a 32-unit tile with radius 9 in `--logo-tile` (ink `#0b0b10`; `#16161c` with a `white/14` edge in dark). It holds a white envelope flap (`M8.5 10.5 16 16l7.5-5.5`, stroke 2.2) over two periods of the mint wave, clipped to a 16-unit window. While the wordmark is hovered, the wave drifts one period per 1.6s. `large` (40px mark, `text-2xl`) is used on the standalone pages.

### Page header
- `PageHeader` (`src/components/page-header.tsx`) opens every top-level page: the h1 (Page title, 24/600), one line of `--text-secondary` saying what the page is for (max `2xl`), and the page's primary actions right-aligned (primary button last). Below `sm` the actions wrap under the text. Section tabs, when present, follow 16px below.

### Data table
- Container is Dense, `lg` radius, with toolbar (search, filters, column menu) inside its top padding. The header row (`TableHeader`) is sticky with an opaque `--glass-dense-solid` fill (`bg-dense-solid`, not Float: it sits inside Dense, and glass never nests), a 1px `--border` shadow line, 12/500 `--muted-foreground` sentence case and sort icons. It sticks inside the table's own scroll box, so long tables pass `containerClassName` with a height limit (contacts: `max-h-[max(24rem,calc(100dvh-16rem))]`).
- Rows are 40px with 12px horizontal cell padding and 1px `--border` separators, no zebra striping. Hover uses `--accent` at 70% over 120ms. Selected rows get `--brand` at 8% plus the 2px `--brand-ink` tide line on the first cell.
- The first text column of a person or mailbox shows a 32px `BlobAvatar` (seeded by the row id) before the name and a muted second line.
- Status cells use `Badge` status variants (below), never bare coloured text.
- Numeric columns are right-aligned and `tabular-nums`. Text truncates with the full value in a tooltip. The first column is a 40px checkbox.
- Selecting rows shows a Float bulk-action bar pinned to the bottom of the panel ("3 selected · Pause · Move to campaign · Delete").
- Loading shows skeleton rows at real row height (`--muted`). Errors show an inline message in the table body with a retry action.

### Status badges
- `Badge` variants `success`, `warning`, `danger`, `info`, `neutral`: 20px, `full` radius, 12/500, a 6px dot in `currentColor` plus the label. Tints and text reuse the classification tokens (`success` = `--cls-interested-*`, `warning` = `--cls-ooo-*`, `info` = `--cls-other-*`, `neutral` = `--cls-not-interested-*`); `danger` is `--destructive` on its own 6% (light) / 12% (dark) tint, 4.6:1 / 4.9:1 on Dense.
- Mapping: mailbox working = success, failing = danger, paused = neutral; contact valid = success, risky = warning, invalid = danger, blocked = neutral; campaign active = success, paused = warning, draft = neutral; member active = success, deactivated = neutral.

### Stat cards
- Panel, `lg` radius, 20px padding. Hierarchy: the outcomes (sent, replies, positive) are large tiles; the warning counts (bounces, opt-outs) are compact tiles stacked in a narrower fourth column (`lg`: `repeat(3, 1fr) .8fr`; two columns below `lg`), 16px gaps.
- Large tile: label 12/500 muted with a 8px dot in its chart series colour, delta top right (arrow icon + % in `--success` or `--destructive`; the arrow and the screen-reader word carry the meaning, not colour alone), value `text-3xl` 600 tabular, then a mini trend filling the spare height (40–64px), then the note in 12 `--text-secondary`. Compact tile: label, value `text-xl` 600 with the delta inline, note.
- Mini trend (`Sparkline`): 1.5px line in the series colour over an area at 30% that fades to transparent towards the baseline (CSS mask on its own `<svg>` layer), no axes, `aria-hidden`; the value is restated in text. Positive shows its share of replies as a 6px bar instead.
- Values use `AnimatedNumber` (`src/components/animated-number.tsx`): the first render prints the final value; when it changes (new range, refresh) it counts to the new value over 600ms (ease-out quart) and glows mint (`value-flash`, `--brand` 28% fading out over 1.2s). Screen readers get only the final value; with reduced motion the number swaps without counting.
- Charts: bars fill with a vertical gradient from the series colour to 35% at the baseline, dashed `--border` gridlines at quarters, the hovered day gets an `--accent` column. Funnel and share bars run from the series colour at 45–50% to full.

### Inbox / replies
- Two panes, both Dense: list (24–26rem) and reading pane.
- List row (72px): sender (14/600 `--foreground` unread, 14/500 `--text-secondary` read), time (12 muted tabular, right), subject (14 `--text-secondary`), one-line snippet (14 muted, `line-clamp-1`), classification badge. Unread shows a 6px `--brand` dot plus the weight change. Selected uses the same treatment as table rows.
- Reading pane: subject in Title, sender/recipient/campaign in 12 muted, then the classification badge with "AI · 92%" and a dropdown to correct it. Manual overrides read "Marked by you". Body is Reading size at max 68ch. The reply composer is docked at the bottom.
- Badge: 20px tall, `full` radius, `0 8px` padding, 12/500, 6px dot + label, `--cls-*-fg` on `--cls-*-bg`.

### Forms
- Label above the control (14/500 `--foreground`), helper text below (12 muted). Placeholders are never labels.
- Control: 36px, `md` radius, `--field` fill, 1px `--input` border. On focus the border becomes `--foreground` and the ring appears.
- Error: `--destructive` border, message below with an icon, `aria-describedby`; focus the first invalid field on submit. Mark required fields with `*` in `--destructive` (as on appwave.dev).
- Disabled: 50% opacity, `cursor: not-allowed`.

### Buttons
- Heights 32/36/40, `md` radius, 14/500, 16px icon with an 8px gap.
- **Primary:** `--primary` fill, `--primary-foreground` text. Hover is `opacity .9`, press is `scale(.98)` at 120ms.
- **Secondary:** `--secondary` fill + `--border` border (AppWave's `white/3` + `white/12` glass button). Hover deepens the fill to `--accent`.
- **Ghost:** no fill, `--accent` on hover. **Destructive:** `--destructive` fill with `--destructive-foreground`. **Link:** `--foreground`, underline offset 2px.
- Icon buttons are 36px round, with `aria-label`. Loading state: keep the width, swap the label for the static wave glyph + "Saving…", and disable the button.

### Overlays
- Dialog: Float, `xl` radius, 24px padding, max-width 30rem (forms) or 40rem (previews), over `--scrim`.
- Menus and popovers: Float, `md` radius, items 32px. Toasts: Float, bottom-right, auto-dismiss 5s, pause on hover, and announced with `aria-live="polite"`.

### Empty states
- `EmptyState` (`src/components/empty-state.tsx`): Panel, `xl` radius, centred in the content area, max-width 28rem, 40px vertical padding. `compact` drops the surface for use inside a Dense panel (empty table, filtered list).
- Illustration: a 120×80 inline SVG drawn only in tokens: an envelope (`--glass-dense-solid` fill, `--text-decor` stroke) with a `--brand` unread dot, floating (`animate-float`, 3px over 6s) above a `--brand-ink` wave and a fainter `--text-decor` swell on a `--brand` 15% shadow. Decorative (`aria-hidden`).
- Title-size heading saying what is missing ("No campaigns yet"), one line of `--text-secondary` saying what to do, and one primary action ("Create campaign"). Secondary routes, if any, are ghost buttons after it.
- Filtered-empty states offer "Clear filters" (secondary, `sm`) instead of a create action.

### Sign-in and other public pages
- `AuthLayout`: from `lg`, a brand panel (Panel, `xl` radius, min 30rem tall) beside the form card (Dense, max 24rem). The panel holds the large wordmark, a 30/600 brand line (a paragraph, not a heading: the form title is the h1), three benefits with mint check discs (`--brand` 20% with a `--brand-ink` check) and a calm tide of two wave swells at the bottom (`--brand` 10% fills, `--brand-ink` 60% and `--text-decor` 60% lines). Below `lg` only the wordmark and the card show. Locale switcher and theme toggle sit under the card.

## Do's and Don'ts

### Do:
- **Do** route every surface through `--glass-panel`, `--glass-dense` or `--glass-float` (or the matching `glass-*` utility). Never use ad-hoc `bg-white/x` + `backdrop-blur-*`.
- **Do** use `tabular-nums` for every number a user compares.
- **Do** keep primary actions ink-on-white or white-on-ink, as AppWave does.
- **Do** ship the opaque fallback with the glass. It is part of the component, not an afterthought.
- **Do** define the Tailwind mapping in `@theme inline` (`--color-background: var(--background)`, … `--color-chart-6`, `--color-cls-*`, `--color-dense-solid`, `--font-sans: var(--font-geist)`), with `@custom-variant dark (&:is(.dark *))` and blur/shadow/ease tokens in `@theme`.

### Don't:
- **Don't** confuse shadcn's `--accent` (hover tint) with the brand mint (`--brand` / `--brand-ink`).
- **Don't** put body text, table rows or inbox snippets on Panel, or any text directly on the backdrop.
- **Don't** nest glass, animate blur, or use `background-attachment: fixed`.
- **Don't** use mint as a button fill, or mint text in the light theme (use `--brand-ink`).
- **Don't** add new hues, gradients on text, or the AppWave dot pattern inside the app.
