---
version: 1
slug: "src-app-dashboard-page-tsx"
primary_target: "src/app/dashboard/page.tsx"
related_targets: ["src/app/globals.css","src/app/dashboard/layout.tsx"]
---

# Surface brief: app-wide UI overhaul (foundation phase)

Scope: design tokens, dashboard shell (sidebar, header), shared ui components, Dashboard home. Mode: Operate. Redesign; brief pins the world to the SnowUI reference screenshot (user-supplied), light theme in the blue-drop logo colors. No right panel yet. Page-by-page follow-ups after foundation.

Constraints: compact desktop scale (9px/8px) stays; phone sizes unchanged; printed/PDF output unchanged (print roots keep legacy neutral tokens); table toolbar standard unchanged.

## Direction contract
THESIS: A calm, rounded, soft-tinted operations desk: white cards on a cool-white canvas, brand navy ink, pastel stat tiles. Refuses the stock grey shadcn look and the loud gradient admin template.
OWN-WORLD: Canvas oklch cool near-white, white cards with hairline border and faint shadow, navy ink, brand blue primary (#1f56a8), green leaf accent for positive/success, sky/blue/green/slate pastel tints. Active nav is a full tinted pill. 12-17px radii. Dark: blue-tinted charcoal, lighter blue primary, muted tints.
STORY: Staff land on Dashboard, see where to go (module tiles, reports they may access), and move through the app with a quieter, more legible shell. Primary action is opening a module.
FIRST VIEWPORT: Sidebar left (white, logo, grouped nav with pill active), slim header (trigger, page title, bell/theme/user), content: greeting row, grid of pastel module tiles, report cards only for authorised users.
FORM: SnowUI-style dashboard shell, seed: none (pinned) "gusto ko maging kamukha neto".
FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
