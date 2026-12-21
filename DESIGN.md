---
name: AIC Operations Desk
description: A calm, rounded, soft-tinted operations dashboard in the blue-drop and green-leaf logo colors.
colors:
  background: "oklch(0.972 0.01 250)"
  foreground: "oklch(0.24 0.045 262)"
  card: "oklch(1 0 0)"
  primary: "oklch(0.5 0.16 255)"
  primary-foreground: "oklch(0.99 0.003 250)"
  secondary: "oklch(0.955 0.012 250)"
  muted: "oklch(0.962 0.008 250)"
  muted-foreground: "oklch(0.5 0.03 255)"
  accent: "oklch(0.95 0.025 250)"
  border: "oklch(0.925 0.01 250)"
  input: "oklch(0.9 0.012 250)"
  ring: "oklch(0.55 0.13 259)"
  destructive: "oklch(0.577 0.245 27.325)"
  success: "oklch(0.55 0.14 140)"
  sidebar-accent: "oklch(0.955 0.03 245)"
  tint-blue: "oklch(0.945 0.035 250)"
  tint-blue-ink: "oklch(0.36 0.12 260)"
  tint-sky: "oklch(0.95 0.035 220)"
  tint-sky-ink: "oklch(0.38 0.08 225)"
  tint-green: "oklch(0.95 0.055 140)"
  tint-green-ink: "oklch(0.38 0.1 140)"
  tint-slate: "oklch(0.955 0.012 255)"
  tint-slate-ink: "oklch(0.38 0.035 255)"
typography:
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 400
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "10px"
    fontWeight: 500
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
  headline:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
  display:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 600
rounded:
  sm: "7.2px"
  md: "9.6px"
  lg: "12px"
  xl: "16.8px"
  pill: "9999px"
spacing:
  unit: "3px"
  xs: "6px"
  sm: "9px"
  md: "12px"
  lg: "18px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    height: "27px"
    padding: "0 7.5px"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "27px"
  badge-default:
    backgroundColor: "{colors.tint-blue}"
    textColor: "{colors.tint-blue-ink}"
    rounded: "{rounded.pill}"
  badge-success:
    backgroundColor: "{colors.tint-green}"
    textColor: "{colors.tint-green-ink}"
    rounded: "{rounded.pill}"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.xl}"
    padding: "18px 18px"
  stat-tile:
    backgroundColor: "{colors.tint-blue}"
    textColor: "{colors.tint-blue-ink}"
    rounded: "{rounded.xl}"
    padding: "6px 9px"
  nav-item-active:
    backgroundColor: "{colors.sidebar-accent}"
    textColor: "{colors.primary}"
---

# Design System: AIC Operations Desk

## Overview
**Creative North Star: "The Quiet Operations Desk"**

White cards sit on a cool near-white canvas, inked in brand navy, with pastel tiles carrying status. The build follows the user-supplied SnowUI reference, recolored to the logo: a blue drop (primary) and a green leaf (success). Neutrals carry a faint blue hue so borders, text and surfaces share the logo's family. Operate mode: the shell recedes and the document registers do the work.

It refuses the stock grey shadcn look and the loud gradient admin template. Desktop runs a deliberately compact scale (11px body, 10px smallest, nothing below 10px); phones keep default sizes; printed and PDF documents keep legacy neutral tokens.

**Key Characteristics:**
- Cool-white canvas, white cards, hairline borders, one faint shadow.
- Brand blue is the only action color; green appears only for healthy or positive state.
- Pastel tints (blue, sky, green, slate) mark status; exceptions stay slate.
- Large soft radii (12 to 17px), pill badges, full-pill active nav.
- Dark theme is blue-tinted charcoal with a lighter blue primary and muted tints.

## Colors
A blue-family palette with a single green counterpoint, all tinted toward hue 250-262.

### Primary
- **Drop Blue** (oklch(0.5 0.16 255)): links, focus ring, selected-tile ring, sidebar primary. Primary buttons fill with a left-to-right gradient from `--primary-from` oklch(0.52 0.13 235) to `--primary-to` oklch(0.4 0.15 266); both are reset to the solid neutral primary in print roots. Dark theme lifts it to oklch(0.72 0.12 250).
- **Focus Blue** (oklch(0.55 0.13 259)): focus ring and rings at 50% alpha.

### Secondary
- **Leaf Green** (oklch(0.55 0.14 140)): success state and positive indicators; chart-3 and chart-5 extend it.

### Neutral
- **Cool Canvas** (oklch(0.982 0.005 250)): page background.
- **Card White** (oklch(1 0 0)): cards, popovers, sidebar.
- **Navy Ink** (oklch(0.24 0.045 262)): foreground text.
- **Mist Text** (oklch(0.5 0.03 255)): muted foreground.
- **Hairline** (oklch(0.925 0.01 250)): borders; inputs use oklch(0.9 0.012 250).
- **Alert Red** (oklch(0.577 0.245 27.325)): destructive, used as 10% tinted fill with red text.

### Tints
Four pastel pairs (fill and ink): blue, sky, green, slate, defined as `--tint-*` and `--tint-*-fg`, with dark-theme counterparts.

### Named Rules
**The Healthy-Gets-Color Rule.** Total, completed, paid and approved states take blue or green; pending and created take sky; draft and cancelled stay slate on the tile and the badge; deleted and rejected are soft red.
**The Tinted-Neutral Rule.** No pure grey in the app shell; every neutral carries blue chroma. Only print roots (`.print-scale`, `.liquidation-document`) and `@media print` use true neutrals.

### Status and Warning
Every register takes its status colour from one map, `src/lib/statusTone.ts`: the badge in a row and the tile above the table use the same tone, so a status never changes colour between pages. Created is sky, Printed is blue, Completed, Approved, Sent and Fulfilled are green, Draft and Cancelled are slate, Deleted and Rejected are soft red, Void and Unpaid are outline.
Warnings use `--warning` and `--tint-amber` (with `--tint-amber-fg`); there is no brand warning colour, so amber is the one hue outside the logo palette. Raw palette classes (blue-600, slate-500, amber-700 and similar) are not used in app screens; use the tokens. Print and preview documents are the exception.

## Typography
**Body and Heading Font:** Inter (via `--font-inter`), mono is Geist Mono.

### Hierarchy
- **Display** (600, 19px desktop / 30px phone): rare large figures.
- **Headline** (600, 13px; the app-bar page title is `text-lg`, 13px at 600): page and section titles.
- **Title** (600, 11px): card titles, tile figures use `text-xl` (16px) with tabular numerals.
- **Body** (400, 11px desktop; 14px phone): default text.
- **Label** (500, 10px, the desktop floor): tile labels, badges, secondary text, at 80% opacity on tints.

## Layout
Sticky 56px header (`h-14`, translucent background with blur) above content; white left sidebar with grouped nav. Spacing unit is 0.1875rem (3px) on desktop and 0.25rem on phones and print roots. Module tiles use a grid of 2, 3, then 4 columns (`sm`, `lg`, `xl`) with 12px gaps. Document registers use fixed table layout, 2px by 6px cell padding (`.compact-register`), 24px table head (`h-8`), 24px row action buttons, two compact lines per row. Desktop type scale is 10, 11, 11, 13, 16, 19, 23, 27px (`--text-xs` to `--text-4xl`). Breakpoint at 768px switches between phone (44px touch targets, 16px inputs) and compact desktop.

## Elevation & Depth
Flat with tonal layering: white cards over the canvas, separated by hairline borders at 70% alpha plus one faint card shadow. Tiles lift 1 to 2px with the same shadow on hover.

**Shadow Vocabulary**
- **Card:** `0 1px 2px oklch(0.3 0.06 260 / 0.05), 0 4px 14px oklch(0.3 0.06 260 / 0.04)` for cards, hovered and selected tiles. Dark: `0 1px 2px oklch(0 0 0 / 0.3)`.

### Named Rules
**The One Shadow Rule.** Everything that floats uses the card shadow; no other elevation values.

## Shapes
Base radius 0.75rem (12px). Scale: sm 7.2px, md 9.6px, lg 12px, xl 16.8px. Cards and tiles use xl, buttons md, badges full pill, active nav a full tinted pill. Borders are 1px hairline; selection uses a 2px primary ring.

## Components
### Buttons
Soft and compact. Default: blue gradient fill (hover shifts brightness: darker in light mode, lighter in dark mode), near-white text, 9.6px radius, 24px high on desktop (`h-9 md:h-8`; 36px on phones), 1px press-down on active, 50% opacity disabled, 3px ring at 50% on focus. Outline sits on background with hairline border; secondary is pale blue; ghost and destructive (10% red tint) complete the set. Sizes: xs 6, sm 8, default 9, lg 10 spacing units (18 to 30px); icon variants square.

### Badges
Pill, pastel tint with tinted ink, 10px text, 500 weight, 6px side padding. Variants: default (blue), success (green), info (sky), secondary (slate), destructive (red 10%), outline, ghost, link.

### Cards
White, 16.8px radius, 70% hairline border, card shadow, 6-unit vertical and horizontal padding, 6-unit gap.

### Scan Status
One look for a document's scanned copy (`src/components/scan-status.tsx`). Default is a secondary badge with an external-link icon, or 10px muted text when unscanned. The `compact` variant is a 24px icon: green external-link when a scan exists, muted file-x when not. It sits beside the status badge in the Delivery Receipts status cell so the row keeps its two lines.

### Status Tiles (signature)
White cards above each register: count (16px, 600, tabular), label (10px, muted), optional labelled amount ("Total ₱0.00"), and a pastel icon chip on the right whose glyph is specific to the status (Layers, FileCheck, FilePen, Ban, CircleSlash, Clock, BadgeCheck...). Min width 28 units, 16.8px radius, hairline border and card shadow. Selected: 2px primary ring; focus is a separate 2px outline with offset; hover lifts 1px. Dashboard module tiles are the larger version (min height 24 units, padding 4 units, lift 2px).

### Navigation
White sidebar, grouped with labels. Active item (11px) is a rounded-md pill filled with sidebar-accent (oklch(0.955 0.03 245)), semibold, in accent-foreground blue, with a 2px primary bar on its left edge (parents and sub-items alike). Hover uses the same fill.

## Do's and Don'ts
### Do:
- **Do** take colors from the tokens above; tint neutrals toward hue 250.
- **Do** use the pastel tint pair for any status chip or tile.
- **Do** keep desktop text at 11px body and 10px secondary with nothing below 10px, and phone at default sizes.
- **Do** put `print-scale` on any new print root and give it an explicit text size.
- **Do** use 12 to 17px radii and the single card shadow.
- **Do** let the top bar own the page title: register pages keep an `sr-only` h1, record pages use one visible heading size (`text-lg font-semibold`, `SECTION_HEADING`), and the dashboard layout wraps every page in `PageFrame` (one 18px block gap, same start position under the top bar).
### Don't:
- **Don't** use stock grey neutrals in the app shell. The one gradient is the primary button fill; no gradient panels, text or backgrounds.
- **Don't** let printed or PDF documents pick up the app theme.
- **Don't** use green for anything but positive state.
- **Don't** add new shadow values or hard offsets.
- **Don't** restyle `.login-shell`; it keeps its own brand block.

<!-- Not canonized: default button and input resolve to 27px (h-9 at 3px), not 24px; only register row actions are 24px; login-shell and logo-loader hardcoded hex values (outside the token system); mixed legacy arbitrary sizes in per-page forms. -->
