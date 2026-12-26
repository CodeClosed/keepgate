---
name: KeepGate
description: Native Windows 11 Fluent 2 Dark-default (with Light Mode toggle) design system for guarded one-way folder sync.
colors:
  mica-base-dark: "#202020"
  mica-alt-dark: "#1b1b1b"
  card-bg-dark: "#2b2b2b"
  card-hover-dark: "#323232"
  card-subtle-dark: "#252525"
  ctrl-bg-dark: "#353535"
  input-bg-dark: "#272727"
  ink-dark: "#ffffff"
  ink-secondary-dark: "#c9c9c9"
  ink-muted-dark: "#9f9f9f"
  accent-dark: "#60cdff"
  accent-fg-dark: "#0b1116"
  emerald-ok-dark: "#6ccb5f"
  amber-warn-dark: "#f7c948"
  crimson-danger-dark: "#ff99a4"
  mica-base-light: "#f3f3f3"
  mica-alt-light: "#eaeaea"
  card-bg-light: "#fbfbfb"
  ctrl-bg-light: "#ffffff"
  ink-light: "#1a1a1a"
  ink-secondary-light: "#4a4a4a"
  ink-muted-light: "#5d5d5d"
  accent-light: "#005fb8"
  emerald-ok-light: "#0f7b0f"
  amber-warn-light: "#8a5100"
  danger-solid: "#c42b1c"
typography:
  sectionTitle:
    fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "-0.015em"
  itemTitle:
    fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "13.5px"
    fontWeight: 600
    lineHeight: 1.45
  body:
    fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  control:
    fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: 1.45
  monoPath:
    fontFamily: '"Cascadia Mono", "Consolas", ui-monospace, monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
  badge:
    fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.45
shape:
  cardRadius: "8px"
  controlRadius: "4px"
  pillRadius: "99px"
---

# KeepGate Design System (Windows 11 Fluent 2)

## 1. Visual World & North Star

KeepGate follows native **Windows 11 Fluent 2** conventions with **Dark Mode as default** and a first-class **Light Mode** toggle in the title bar and Settings. Every surface borrows the quiet calm of Windows 11 Settings: flat layered mica-tinted surfaces (`#202020` / `#2b2b2b` in dark, `#f3f3f3` / `#fbfbfb` in light), subtle hairline borders, recessed text boxes with bottom accent focus strokes, crisp prominent `Browse...` push buttons, and top pivot navigation with the 3px rounded active pill indicator.

## 2. Color Tokens

- **Dark Mode (Default):** Mica base `#202020`, footer/alt `#1b1b1b`, setting card `#2b2b2b`, subtle footer `#252525`, control `#353535`, input `#272727`, text `#ffffff` / `#c9c9c9` / `#9f9f9f`, accent `#60cdff` (ink `#0b1116`).
- **Light Mode:** Mica base `#f3f3f3`, footer/alt `#eaeaea`, setting card `#fbfbfb`, control `#ffffff`, text `#1a1a1a` / `#4a4a4a` / `#5d5d5d`, accent `#005fb8` (ink `#ffffff`).
- **Semantic States:**
  - **Auto-copying / Keep in Y:** `#6ccb5f` (dark) / `#0f7b0f` (light)
  - **Offline drive paused / Pending deletions:** `#f7c948` (dark) / `#8a5100` (light)
  - **Move to Recycle Bin / Validation error:** `#ff99a4` outline (dark) / `#c42b1c` solid hover & light mode danger.

## 3. Typography

- **UI Sans:** `"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif` — section titles `16px/600`, item titles `13.5px/600`, body/controls `13px`, captions/meta `12px`, badges `11px` with `font-variant-numeric: tabular-nums`.
- **Windows Paths:** `"Cascadia Mono", "Consolas", ui-monospace, monospace` at `12px` (inputs) and `11.5px` (pair and deletion rows).

## 4. Layout & Surface Hierarchy

- **Main Window:** Custom frameless Windows 11 window (`860 × 680`, min `640 × 520`), draggable title bar (`-webkit-app-region: drag`) with Light/Dark quick toggle and native caption buttons (`Minimize`, `Maximize`, `Close to tray`).
- **Navigation:** Top Pivot bar (`Pairs`, `Deletions`, `Activity`, `Settings`) with a `Scan now` button aligned right.
- **Settings-Card Pair Builder:** Single grouped card with two clean rows (`Source (X)` and `Backup (Y)`), each holding icon, label, full-width path input, and prominent `Browse...` button (`min-width: 112px`).
- **System Tray Flyout:** `372 × 470` frameless top-most window anchored cleanly near the Windows tray icon, with pair filter chips, grouped deletion quick-decisions (`Keep in Y` / `Recycle Bin`), compact pair status list, `Scan`, and `Open`.

## 5. Components & Safety Patterns

- **Tactile Push Buttons:** `4px` radius, `32px` min-height (`28px` compact), solid high-contrast disabled state (`#292929`/`#8c8c8c` dark, `#ececec`/`#5e5e5e` light).
- **Spatial Isolation on Destructive Decisions:** `Keep in Y` and `Move to Recycle Bin` always maintain `18px` horizontal gap (`14px` bulk toolbar).
- **Inline Confirmation:** Pair `Remove` swaps into `Cancel` + `Confirm remove` inline (never deletes backup files on disk).
- **Folder Grouping:** Multiple pending deletions sharing a parent folder collapse into a single expandable group card (`Inspect files`).

## 6. Motion & Accessibility

- Micro-transitions run at `110ms–140ms ease`.
- Folder expansion and inline toasts use `fluentReveal` (`160ms cubic-bezier(0.16, 1, 0.3, 1)`).
- Respects `prefers-reduced-motion: reduce`.
- Consistent `2px solid var(--accent)` keyboard `:focus-visible` outlines across every interactive control.

## 7. Responsive Breakpoint

- Below `640px`, `.setting-row` stacks into label → input → full-width `Browse...` button, pair/deletion action buttons flow below metadata, and the Activity pair column hides cleanly.

## 8. Icons & Assets

- Crisp inline stroke SVGs (`1.8px` stroke) for all UI controls.
- `assets/icon.png` / `assets/icon.ico` (cobalt `#2563eb` → `#60cdff` rounded square with white `→`), `assets/tray-ok.png`, and `assets/tray-pending.png` (with `#f7c948` amber pending dot).
