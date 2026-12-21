---
name: Ocean
description: Shared design system of the Ocean apps (ADTsunami, Mailocean, Hydrophone, Echolot). Direction "Almanach": paper and ink, tabular figures, structure carried by space and few rules, square corners, time drawn as days.
version: 3 (2026-12-21, "Almanach v3, living chart"). v2 (2026-12-20) rows that v3 replaces say so in their reason; v1 (frosted glass, Geist) is archived in _overhaul/patches/DESIGN.v1.md.
source: design-system/css/globals.css, design-system/css/motion.css, design-system/components/** (synced into each app by design-system/sync.mjs)
typography:
  words: { fontFamily: "IBM Plex Sans", weights: [400, 500], subsets: [latin, latin-ext] }
  codes: { fontFamily: "IBM Plex Mono", weights: [400, 500], use: "codes, identifiers and keys only" }
  scale: { xs: "12/16", sm: "14/20", base: "16/24", 2xl: "24/32", 3xl: "32/40" }
rounded: { surfaces: "0", controls: "2px", true-circles: "9999px" }
spacing: { unit: "4px", tick: "24px" }
---

# Ocean design system, v3: Almanach, living chart

This file is a decision ledger. Every value a person can see has a row with one sentence of reason, and the reason
comes from the direction. "Standard", "default" or a missing row counts as a defect (owner correction #30). If you add
or change a value, add or change its row in the same edit.

## 1. Direction

**Almanach**: the screen is set like a printed tide table. These are numbers people check every morning, so the page is
built for reading figures: tabular figures in the interface face, no boxes around them, space instead of rules wherever
space can group, square corners, and colour only where it carries information (the live series, now, status). Time is
drawn as days: the one recurring mark in the system is a tick per day on a time axis, with today in the live colour.
Recognition comes from the type, the marks and the motion, not from a layer laid on top. There are no gradients, glows,
glass, grain or overlays.

Revised after owner correction #34: figures left the monospace (a "monospace on stats" template sign), middot chains
left the copy, and the 24 px tick rule (which encoded nothing) was replaced by the day axis.

**v3, living chart** (owner review, 2026-12-21): v2 was faithful and still read as nameless: a wall of light text on
graphite, hatched charts nobody could read, forms and comments floating with nothing to hold them, empty pages. v3
keeps the paper, the ink, the type and the motion, and adds four things: one card level for work units, a stage ramp
for the lead journey, a wider spread of text tiers in dark, and a chart grammar with no hatch in data. Pages whose
content is narrow are capped (`max-w-work`), and a page whose sections are all empty shows one teaching empty state.

Chosen in a blind round against stock shadcn and two other directions (`_overhaul/DIRECTION.md` round 2, DECISIONS
#29, #31). Tide, the round-1 winner, failed the greyscale-versus-stock test: its components were the shadcn kit with
the cards removed.

## 2. Type

| Decision | Value | Why |
|---|---|---|
| Word face | IBM Plex Sans 400/500 | A grotesk with a drawn, slightly mechanical voice and clear tabular figures, so words and numbers share one face. Geist is the stock shadcn/Vercel face, and keeping it made every screen read as the kit. |
| Figures | Plex Sans with tabular lining figures (`figure` utility, `data-numeric` cells, `tabular-nums`) | Digits of equal width align a column of amounts on their own, and the comma keeps its normal narrow width ("57,50", not "57 ,50"). A monospace for stats is a template sign (owner #34). |
| Mono | IBM Plex Mono only for codes, identifiers and keys (error digest, ad ID, API token, CopyField) | Those strings are read character by character and copied, so equal-width characters help. A number is read as a quantity and does not need them. |
| Currency unit | Unit after the figure at a size from the scale (`unit` utility: 14 beside 24/32 figures, 12 in tables and running text) in the secondary colour, 0.2 em gap (`FigureValue`) | On a screen in one currency the unit never changes, so it steps back and the eye lands on the number. A size from the scale, never em, keeps a page at five sizes (owner #38.3). |
| Weights | 400 for text and figures, 500 for titles, labels and the current item | Two weights are enough when size carries the hierarchy. A third weight would shout in a screen of figures. |
| Sizes | 12, 14, 16, 24, 32 (xs, sm, base, 2xl, 3xl) | Five steps: 14 for work, 12 for meta, 16 for phone fields and section titles, 24 for page titles and secondary figures, 32 for the three figures that matter. |
| Figure size | Primary row 32 (24 in a narrow container), secondary row 24, weight 400 | The size carries the emphasis; at 400 a large figure stays light, like print, and does not darken the page. |
| Tracking | 0 everywhere; −0.01 em on the wordmark only | Plex is spaced for text and figures. No negative tracking below 28 px. |
| Roles (v3) | page title 24/32·500; section 16/24·500 ink; group overline 12/16·500 secondary (20 above, 8 below); read-only label 12/16·400 muted, 4 px above its value; value 14/20·400 ink (key facts 16/24); field label 14/20·500 ink; primary figure 32/40·400; prose 14/22, at most 68ch | One style per role, so a label never reads as a value. v2 let four label styles meet on one screen ("Najbliższe spotkania dziś" read like the meeting under it). |
| Polish | latin-ext subsets, long-word checks ("Zakwalifikowany", "Brzęczyszczykiewicz") on every component | Polish is the first language of these products, and diacritics and long words are the normal case. |

## 3. Colour

| Decision | Value | Why |
|---|---|---|
| Light page (paper) | oklch(0.985 0.003 90) | Warm paper (H 90), so the white floats read as a separate sheet without any shadow. |
| Ink | oklch(0.20 0.01 250) | Cool ink (H 250), so text never reads brown on warm paper. |
| Dark page | oklch(0.205 0.007 75), warm graphite | The same table at night under a lamp: tinted toward the paper, not a cool near-black (a "near-black with one neon accent" is a template default). |
| Layers (dark) | sidebar 0.185, page 0.205, card 0.235, float 0.27, hover 0.30 | One lightness step per layer replaces shadows, which do not read on dark. v3 adds the card step between page and float. |
| Surfaces (v3) | work units on a card: white on paper, 0.235 on graphite, with the hairline; one level, never nested | A form, a comment, a recording, a plan or a rule is one thing you act on, and it needs an edge. v2 had "card = page (one plane)", and comments, links and forms floated with nothing to hold them (owner review). Figure rows and charts stay on the plane. |
| Text tiers (v3) | ink (0.20 / 0.94), secondary (0.42 / 0.80), muted (0.525 / 0.72), disabled (0.57 / 0.60) | Measured (APCA): ink Lc 90+, secondary 65+, muted 50+ in dark; light muted keeps 4.5:1 on the muted and accent fills. Muted is for 12 px labels and meta only; quiet 14 px text uses secondary. Replaces v2's dark 0.94/0.85/0.78, three whites that read as one. |
| Stage ramp (v3) | `--stage-1…6`, hues 255, 232, 210, 188, 168, 150 (deep water to shore, ending on the success hue); marks light L 0.56 C 0.11, dark L 0.74 C 0.085; tints light oklch(0.955 0.03 H), dark oklch(0.27 0.035 H) | The lead journey is the product's spine, so each step gets its own colour, the same in the badge, funnel, timeline and stage path. Equal lightness keeps the steps peers; hues in water order make the order readable. Marks and fills only (4.3:1+ on paper, 7:1+ on graphite); stage text stays ink on the tint (12:1+). Exits use status colours. Colour is never the only cue: the label and order are always there. |
| Hairline rule (`--border`) | 0.885 paper / 0.34 night (v3; was 0.32) | It divides rows and sections without drawing the eye. |
| Strong rule (`--input`) | 0.66 / 0.50 | The edge of anything you type into or that floats above the page. Measured at Lc 30 or more, the APP floor for meaningful lines. |
| Live colour (`--brand-ink`) | sea teal oklch(0.50 0.10 170) / oklch(0.78 0.08 190) | The one hue of "now": the live series, today's tick, the new-work mark. Water, not mint: in dark it stays low in chroma so it never reads as a neon accent. |
| Status | success H 160, warning H 70–80, destructive H 28–30, info H 245; a quiet tint behind, the ink-strength hue for text | Status needs a hue, but each tint stays faint so a list of badges does not turn into confetti. |
| Destructive plate | brick oklch(0.50–0.52 0.15 28) with paper text, both themes | A destructive button weighs the same in both themes and never outweighs the primary (a light salmon plate did in dark). Confirming a delete uses it; focus starts on the safe action. |
| Placeholder | its own tier: 4.6:1 light, 5:1 dark on the field | Readable, plainly not a value, the same step in both themes. |
| Chart series | one L and C per theme, hues apart; series 1 = live teal | Series are peers. Only the series that matters gets the live hue. |

## 4. Shape, rules and the signature

| Decision | Value | Why |
|---|---|---|
| Radius: surfaces, menus, dialogs, tables | 0 | A printed table is cut square. There are few surfaces (no cards), so square edges appear only on what floats or holds a table. |
| Radius: buttons, fields, badges, chips, checkboxes | 2 px | Enough to soften the pixel corner at 1x on things you touch, without reading as "rounded". |
| True circles | radio, the chart's hollow "today" point | A radio is round by convention and the convention is the affordance; a data point is a point. Nothing else is round. |
| App mark (LogoMark) | the rounded tile of the app icon | It is the same mark as the favicon and the home-screen icon, so it keeps the icon's shape. |
| Day axis (the signature) | a time axis is an ink baseline with one 4 px tick under every day's point (per week past 31 days); today's tick is 8 px in the live colour; a day still running is a dashed segment ending in a hollow point | It encodes real quantities: each tick is a day of the selected period and sits exactly under that day's value; the live tick says where "now" is. It replaces the 24 px tick rule, which hit neither days nor columns (owner #34). |
| Sections | grouped by space (a 40 px gap between sections, 8–20 px inside); no rule over section heads or figure rows | Thin rules on everything is a template sign ("newspaper styling"). Space groups, and a line appears only where it does a job. |
| Lines that stay | table header (ink), table rows (hairline), floats (strong rule), the narrow top bar and sidebar edge (hairline), footers of dialogs and auth pages (hairline) | Each separates two things that would otherwise touch: rows read across, a float lifts off the page, chrome stops where content starts. |
| Road (the signature, owner #38.5) | the way from lead to won as one water level that drops at each stage by exactly stage ÷ leads, engraved in ink rows under a hairline for all the leads (`<Road>`); standing between count and cost on a wide screen, lying under them on a phone | It encodes the quantity ADTsunami exists for, and it is drawn in the same engraving as the door screens' sea, so the suite's world reaches the working screens as data, not as decoration. v3: replaced by Funnel in ADTsunami (the engraving read as texture, not as counts); kept for Mailocean until its adoption. |
| Engraved rows (`engraved`) | 1 px rows every 3 px in the current colour at 55 % | v3: door screens and the legacy Road/TrendChart only. In data it turns to moiré at 1x and nobody could read the spend chart (owner review); data volume is a solid fill in the series colour. Never under text, a table or a form. |
| Chart grammar (v3) | quantity per day → bars (weekly past 45 days); rate over time → line, no fill; share → stacked bar; stages → Funnel; against a goal → Gauge; ranking → sorted horizontal bars. Solid fills; a running period at 35 % with a 1 px dashed outline and "(trwa)"; Y labels outside the plot, at most 3 gridlines; the title states measure and unit; the plot is one focus stop with ←/→ and a live readout | A chart answers one question at a glance and is usable by keyboard and screen reader; v2 had one chart shape for every question. |
| Door field (`DoorField` → `TideField`) | an engraved sea under the form on door screens only (sign-in, reset, invite, not found); a slow loop on sines, 30 fps, DPR ≤ 1.5, lazy chunk on idle, still frame under reduced motion and on weak devices; one wave in the live colour | A door is passed in seconds, so it may carry the suite's world (owner #39). The live wave is the mark's own wave (#38.7). |
| TideProgress | A process drawn as water (#48, #50): engraved level rising to the real share (`value` of `of`), or swelling around half without one; the surface is the sign-in sea's live-colour wave, drifting. Always says what is happening, its stages (current marked in live colour) and what to expect. The end state (what happened, next step) belongs to the caller. Transform only; still under reduced motion. |
| Ledger | Label + number rows (#53): label 14 secondary, number in ink, tabular, right-aligned; no rules between rows (space groups them). Overdue numbers in destructive. Empty = one muted line from the caller. |
| FilterMore | Phone filters (#41.5): beyond search, filters fold behind one "Filtry (n)" button below @xl/main; inline and always shown above it. Fields stay in the form (display only), so posted parameters never change. |
| Gauge (a plain share) | a 2 px hairline track filled in ink to `value / of` (`<Gauge>`), only where a real denominator exists: a funnel stage against its leads, spend against a budget; over 100 % it turns destructive | A share is drawn to scale, so the shape is visible before the number is read, and the number beside it states the same share on the same base. No dotted leaders (dotted lines as decoration are a sign). |

## 5. Marks: current, selected, under the pointer

| Decision | Value | Why |
|---|---|---|
| Current / selected in a list | a 2 px ink bar at the leading edge, label in 500 (nav item, table row, select and combobox item, preset) | One "this one" mark for anything in a list, learned once. A ledger marks its line at the margin; a stock tinted pill does not. |
| Chosen cell in a grid | ink plate, paper type (segmented choice, calendar day, time in the times column, checked checkbox, switch on) | In a grid of equal cells there is no margin to mark, so the chosen cell is printed in reverse. It reads in greyscale and without colour. |
| Nav items | ink at 400, current in 500 with the bar; group labels in muted | Inactive items are where you can go, not disabled, so they stay in ink. Only labels step back. |
| Under the pointer / keys | accent fill only, no bar | Hover is temporary and selection is a state. Giving them different marks keeps them from being confused. |
| Active filter | ink boundary and the value in 500 on a closed Select or Combobox | A filtered view must be visible with the list closed (owner #28.4). |
| Today in the calendar | 2 px live-teal underline | "Now" is the live hue everywhere. |
| Stage in a badge (v3) | stage tint, 6 px square in the stage colour, the word in ink (`variant="stage1…6"`) | The same legend mark as status; the ramp carries the order, the ink keeps the word readable on every tint. |
| Status in a badge | 6 px square mark plus the word | A legend mark, as in print. Square to match the shape rule. Colour is never the only cue. |
| Live mark (status line) | 6 px square in the status colour, on the first line of the statement | The same legend mark as the badge: it says the state, the words say it too. |

## 6. Density and spacing

| Decision | Value | Why |
|---|---|---|
| Unit | 4 px; gaps 8 / 12 / 20 inside a group, 40 between sections | The gap between groups is at least twice the gap inside, so space alone shows what belongs together. |
| Control height | 32 px visual, 40 px hit area, 44 px on coarse pointers | A tool density for daily use with a mouse. Touch reaches the 44 px floor without changing the look. |
| Rows | 40 px table rows, 32 px menu/list items, 32 px nav items (40 on phone) | 40 px fits two weights of 14/20 type with air. Lists are tighter because they are scanned and then dismissed. |
| Page | 32 px side padding (24 tablet, 16 phone), max content 1600 px | Wide screens show more columns, not wider ones. Beyond 1600 px, figures drift too far apart to compare. |
| Work width (v3) | `max-w-work` (72rem) for pages of forms, lists, plans and rules; dense tables keep 1600 | A form pinned to the far edge of 1600 px is a sparse page, not a wide one (owner review, Alerts and AI manager). |
| Sparse-page rule (v3) | gap inside a group at most half the gap between groups; a side form column only when the main column is at least as tall, else a Sheet from the primary action; a page whose sections are all empty shows one teaching EmptyState | Space must still say what belongs together when the page has little in it. |
| Grid | lower section on 6 columns (chart 4, side 2), secondary figures 6 across from @3xl | One grid for figures and sections, so the side column aligns with the fifth figure. |

## 7. Elevation

| Decision | Value | Why |
|---|---|---|
| Panels | `--elev-panel`: a hairline, no shadow | A panel is part of the sheet. |
| Floats (menus, lists, popovers, dialogs, toasts) | white or float fill plus the strong rule, no blur shadow | A flat system has one elevation idea, the rule. A soft shadow was the last stock trait left (critic, round 2). |
| Tooltip | ink plate, paper type, no arrow | A note printed in reverse, read in passing, distinct from interactive floats; it sits 8 px from its trigger and at least 8 px from the viewport edge (collision padding), so an arrow would point at what is already beside it. |
| Scrim | ink at 28 % / 60 % | It dims the sheet behind a dialog enough to show focus, while the table under it stays legible. |

## 8. Icons

| Decision | Value | Why |
|---|---|---|
| Set | lucide | Complete coverage for three products. The look is set by the rule below, not by the set. |
| Stroke | 1.5 px, square caps, mitre joins, forced by one CSS rule (`svg.lucide`) | Strokes then end like the square corners and rules around them. One rule means no call site can drift. |
| Size | 16 px in controls and nav, 14 px in xs buttons | Matches the cap height of 14 px text, so icon and label read as one line. |
| When icons appear | collapsed rail, icon-only actions (always with a tooltip), status marks, the field's own affordance (calendar, clock, chevron, search) | Never beside a word that already says it: an icon there is decoration. |
| Checkbox tick | drawn as a path at the icon stroke (CSS variable `--mark-tick`) | A text glyph "✓" looked like "√" (critic). Drawing the tick makes it belong to the icon family. |
| Switch | 28 × 16 track; off = an outlined square thumb on the field, on = ink plate with a paper thumb, slid on the swap clock | "On" is the only filled state, as with the checkbox, so off never reads as indeterminate. Square to match the controls. |
| Disabled controls | text, boxes and boundaries at the disabled tier (≈4:1), no fill change on text | "Present, plainly off": the box stays visible so the label still names something. |
| Icons in menus | none beside a word that already says it (account menu, row menus, palette pages) | Same rule as everywhere; a destructive item is said by its word and its colour. |

## 9. Motion

Character: an instrument. State changes are immediate, and only quantities move. Lists are drawn out of what opened
them. Nothing bounces, and nothing scales the type you are about to read. CSS only. Every recipe is checked frame by
frame (`_overhaul/captures/*/motion`) and tunable live at `/tune` (1×, 0.5×, 0.25×).

| Recipe | Timing | Why |
|---|---|---|
| Press | 150 ms, scale 0.97 | Physical acknowledgement under the finger. Polish's press rule wins over the character rule here. |
| Hover | 150 ms on fills and text colour; a boundary drawn as an inset shadow changes at once | Hover is feedback, not an event. Shadows are not animated (#41.4). |
| Unroll (menu, select, combobox, date picker, popover) | in 160 ms on ease-out (clip from the trigger edge + 4 px travel); out 120 ms, fade only | A list grows from its trigger (owner #28.4). Type is at its final size from the first frame, so it can be read at once. Leaving should not compete with the choice just made. |
| Unroll from the keyboard | none | Someone moving with arrows wants the list now (#28.4; `InputModality` sets `html[data-input]`). |
| Tooltip | 600 ms delay, 125 / 90 ms fade, 300 ms skip delay | It is read, not watched. Once one tooltip is open, the next opens without the wait. |
| Dialog | 220 / 160 ms, fade + 8 px rise | A sheet is laid down onto the table. No scale, because scaling text blurs it. |
| Sheet | 280 / 200 ms from its edge | It travels further, so it takes longer at the same speed. |
| Toast | 240 / 170 ms, 16 px rise | It arrives from where it rests and is readable by about 100 ms. |
| Expand | rows open at once; the content is revealed from its top edge, clip-path + opacity 250 / 190 ms | Only transform, opacity, clip-path and colour animate (owner #41.4), so the page reflows once and the reveal carries the eye. |
| Roll (figures) | 340 ms over 0.6 em per digit; a new slot takes its width at once and rolls in with the others, a leaving slot is gone at once (99 → 100 → 99) | The one place motion carries meaning: direction says up or down, and only the changed digits move. Widths never animate (#41.4). |
| Swap (copy → copied) | 200 ms, scale + opacity (no blur: filters are not animated, #41.4) | Confirms the action on the spot. |
| Shake (field error) | 300 ms, 6 px, once when the error appears | Points to the field without colour alone. It does not repeat while the error stays. |
| Async | progress after 300 ms, held at least 500 ms; skeleton after 1 s | Fast work shows nothing, so it never flickers. Slow work is visibly in progress. |
| Reduced motion | fades only, no travel, no roll | Same information, no movement. |
| Curves | ease-out `cubic-bezier(.32,.72,0,1)`, ease-in-out `(.77,0,.175,1)`, roll `(.33,1,.68,1)` | A long, decelerating tail, like a needle settling. |

Allowed animated properties: transform (translate, scale), opacity, clip-path and colour. Nothing animates width,
height, grid tracks, shadows, filters or background position (owner #41.4; check: `grep` of `transition`/`@keyframes`
in css/ and components/). Hit areas: every control reaches 40 × 40 px (44 × 44 under `pointer: coarse`) through
`hitClass` (`::after`) or `fieldHitClass` (transparent border on inputs), so the look stays 28–32 px (owner #38.1).

## 10. Controls (owner #28: no system controls)

| Control | Built on | Why |
|---|---|---|
| Select | Radix Select (popper), hidden named input | A styled, accessible list. The form and the URL see exactly what a native `<select name>` sent. "" options travel as a sentinel inside Radix. |
| Combobox | Popover + cmdk, diacritic-folding filter | For long lists or lists searched by name (accounts, campaigns, people). "lodz" finds "Łódź". |
| DateField (date / datetime / time) | text input read liberally (PL and EN), Calendar + times column + presets, hidden named input | You can type it, as Postel's law asks ("jutro 9", "3.1.2027", "9.45"), and it is written back in one form. Unreadable text stays, with a plain-language error. |
| Checkbox, Radio, Switch | native inputs with `appearance:none`, drawn by CSS | Keeps name, value, form reset, LiveFilterForm, label clicks and Playwright `check()` unchanged. |
| Tooltip instead of `title=` | Radix Tooltip | `title` cannot be styled, appears late, and is not shown to touch or keyboard users. |
| AlertDialog instead of `confirm()` | Radix AlertDialog | It states the consequence in the product's words and defaults focus to the safe action. |
| Proof | `_overhaul/tools/controls-proof.mjs`: 34/34 on /states, both themes | Proved on one filter before any bulk replacement (#28.2). |

Native selects are gone: no component renders `<select>`, and `NativeSelect` is kept only until the last app call site
moves (Phase 4). Then it, `select-chevron` and `base-select` are removed.

## 11. Components (state maps in `_overhaul/STATE-MAPS.md`)

Primitives in `components/ui/`: Button, Input, Textarea, Label, Select, Combobox, Checkbox/Radio/Switch, Badge, Table,
DropdownMenu, AlertDialog, Sheet, Popover, Tooltip, Calendar, control.ts, named-field.ts.
Patterns in `components/`: AppShell, PageHeader, Panel, Figure/FigureRow, StatusLine, SegmentedControl, SectionTabs,
FilterBar, LiveFilterForm, DateField, TrendChart, AnimatedNumber, Skeleton, EmptyState, ErrorState, Toast, CopyField,
ThemeToggle, LocaleSwitcher, AuthLayout, Wordmark/LogoMark, InputModality, Gauge, CommandPalette frame, AccountMenu.

| Decision | Why |
|---|---|
| Figure is a labelled group (`role=group`, name = label; label, value, note as paragraphs) | Screen readers announce "Wydatki, grupa, 230,00 zł"; pages and tests find a figure by its name. |
| FigureRow is a subgrid: a long label ("Koszt zakwalifikowanego leada") wraps to two lines while every value in the row stays on one line | Polish labels are long; truncating hides the name, misaligned values break the row. |
| StatusLine: one statement per line below the `@xl` container width, a row above | Wrapped statements read as ragged fragments on a phone. |
| PageHeader: actions centred on the title's 32 px line, not on the description | Aligned to one baseline, not floating between two (critic alm-r2). |
| Chart floor: zero sits 4 px above the axis | A run of zero days reads as data on the floor, not as a coloured axis (critic alm-r2). |
| Chart labels: the regular label before the last gives way when closer than one label step | "19 gru" and "dziś" never touch. |
| DayBars (v3): solid bars per day in the series colour, max 8rem wide; the running day at 35 % with a dashed edge and "(trwa)"; Y labels in a 2.5rem gutter, two gridlines; a labelled dashed average of finished days; a readout line with the total or the hovered/focused day; one focus stop with ←/→, Home/End; the numbers as a table behind "Pokaż tabelę" | A spend per day is a quantity, so it is bars; v2's hatched line could not be read (owner review). The readout and the table make the same numbers reachable without a pointer. |
| Funnel (v3): an inverted pyramid of bands centred on one axis, each as wide as its share of the first step (a 2 px stub at least), in its stage colour; a lighter neck between steps with the drop ("−36"); count, share and step conversion in a fixed right column; the same facts in a tooltip on hover and keyboard focus | The lead journey should look like one: the shape shows where leads are lost before a number is read. Counts are not assumed to nest, so the band is capped at the first step and the numbers say the rest. |
| DeltaChip (v3): arrow, signed percentage and the verdict word on the verdict's tint; the sentence for screen readers | A change is scanned, not read: a chip is found at a glance, and the tint follows good or bad news, not the direction. |
| Thumb (v3): stored preview, then thumbnail, then a tinted tile with the format's icon, named; explicit size; image created after hydration | A blank box says "broken". The image waits for hydration because a deferred lazy image reports the same state as a broken one. |
| Facts (v3): read-only label and value pairs as one `<dl>`, label 12 px muted 4 px above the value in ink at 14 px; two columns from a 36rem container; a long value spans both | A label never reads as a value, and contact data and form answers line up instead of forming a wall of text. |
| StagePath (v3): the lead journey as square stage marks joined by rules; reached steps in their stage colour, the current one named in 500 and `aria-current="step"`; an exit replaces the steps after it in its status colour | Where a lead stands is seen before anything is read, and colour is never the only cue: the current step is also bold and announced. |
| TimelineList (v3): history newest first on a 1 px rail, an 8 px square per event in its kind's colour, time on the right in tabular figures; what a person wrote in a framed comment at most 68ch wide | Events read as a sequence, and a person's words stand apart from the app's sentences. |
| LinkChip (v3): an address in running text as a chip with the host in 500, the path quiet and cut, an external-link mark; opens in a new tab with `noopener noreferrer nofollow`; the accessible name is the whole address plus "opens in a new tab" | A long URL no longer breaks a note, the host shows where the link goes, and nothing the cut hides is lost to screen readers. |
| AudioPlayer (v3): play/pause 40 px (44 on touch), the clock, a native range rail with the speakers' turns behind it (played full, the rest 40 %), speed 1–2×, mute, an error line; `aria-valuetext` "2 min 13 s of 9 min 47 s"; SeekButton starts it from a transcript line. Video keeps the native player | The browser's player differs per browser and theme and cannot show who speaks when. A native range keeps every keyboard and screen-reader behaviour for free. |
| Teaching empty state (v3): when every section of a page is empty, the page shows one EmptyState with `options` (the things to start with as links on a surface, 16/500 title, at most 40rem) instead of a row of empty sections | A page of empty headings reads as broken and hides where to start; one choice list teaches the first step. |

## 12. Copy

| Decision | Why |
|---|---|
| Polish first, written as a person would say it; same keys in `pl.json` and `en.json` | Polish is the users' working language. English is a translation, not the source. |
| Every percentage states its basis ("Procent i pasek: jaka część leadów doszła do tego etapu."), and a bar beside a percentage uses the same basis | "75%" without "of what" is a guess (critic, round 2); a bar on one base next to a number on another says two things at once (critic alm-r2). |
| With nothing to compare against, one sentence under the figures, not the same note under each | A note repeated twelve times is noise; the absence is one fact about the period. |
| Empty states say why it is empty and what fills it, in one line, with no illustration | The person needs the next step, not a picture. |
| Errors say what happened and what to type ("Wpisz np. 20.12.2026 albo „jutro”.") | An error is an instruction, not a verdict. |

## 13. Accessibility

WCAG 2.1 AA in both themes, checked per theme; the lower critic score counts. There is one 2 px focus ring everywhere,
and components never remove it. Text and lines are measured with APCA (`charles-color-analysis`, APP thresholds).
Targets are 40 px on fine pointers and 44 px on coarse ones. Colour is never the only cue (marks, words, the bar).
Motion has a reduced-motion path. A theme switch does not flash, and nothing changes colour on its own clock.

## 14. Do and don't

- Do: group with space; mark the current thing with the leading ink bar; set figures with tabular figures; draw time as days.
- Do: give every new value a row in this file, with its reason.
- Don't: nest a card, or add a shadow, a gradient, a glow, glass or grain (v3: one card level for work units only).
- Don't: hatch data; use the stage ramp for anything but the lead journey.
- Don't: round a surface, or scale type in an animation.
- Don't: use the mono for figures or words, chain meta with middots, or put an icon beside a word that already says it.
- Don't: edit a synced file inside an app. Change `design-system/` and run `node design-system/sync.mjs`.

## 15. Known risk

Plex Sans, square corners, an inverted chosen cell and a leading bar on the current nav item are also traits of IBM
Carbon (critic alm-r2). What separates Ocean: warm paper and graphite instead of Carbon's cool greys and blue, 2 px
(not 0) on controls, no blue interactive colour, figures without boxes, the day axis and the gauge. Any change that adds
a Carbon trait (blue focus, 0 px controls, tiles) must be checked against this note.
