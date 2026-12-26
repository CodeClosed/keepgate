---
version: 1
slug: "docs-index-html"
primary_target: "docs/index.html"
related_targets: ["docs/styles.css","docs/app.js"]
---

# Surface Brief: KeepGate Landing Website

- **Scope:** `docs/index.html`, `docs/styles.css`, `docs/app.js`
- **Visitor Mode:** Persuade
- **Established Visual World:** `DESIGN.md` (Windows 11 Fluent 2 Dark default with Light Mode toggle — preserve `DESIGN.md` unchanged)
- **Audience:** Everyday Windows 10/11 users backing up local folders and mounted cloud/virtual drives (e.g., `Z:`, OneDrive, Google Drive for Desktop)
- **Visitor Job & Primary Action:** Understand in seconds that KeepGate auto-copies `X → Y` while gating every deletion and kept-file conflict behind human approval, trust the free unsigned release via an honest SmartScreen guide and open source links, and download `KeepGate-Setup.exe` (auto-updating installer primary, `KeepGate-Portable.exe` secondary).
- **Constraints:** Zero cost / GitHub Pages static HTML, no personal paths or usernames, no backend, no paid code signing, preserve `DESIGN.md` palette/typography/control tokens, code-led build.
- **Sample Content Note:** Demo files (`Q4_Budget.xlsx`, `Proposal.docx`) and paths (`Z:\WorkDrive\Finance`, `D:\Backups\WorkDrive`) inside the interactive preview are synthetic illustrative examples, labeled honestly in the console UI.
- **Build Path:** Code-led (no image generation / established world).
- **Web Typography Adaptation:** Landing-page headings scale up from the compact desktop app ramp (`DESIGN.md` `16px` section cap) to `clamp(28px, 4.1vw, 40px)` hero title and `20px` section headings, keeping `Segoe UI Variable` and `Cascadia Mono` unchanged.

## Direction contract

THESIS: KeepGate's landing page refuses generic SaaS hero chrome and icon-card grids by putting a working, clickable KeepGate Deletion & Conflict Gate console right underneath the download bar — proving the core safety promise in the first viewport before asking for a click.
OWN-WORLD: Native Windows 11 Fluent 2 Dark Mode (`#202020` mica base, `#1b1b1b` alt strip, `#2b2b2b` settings cards, `#252525` subtle footers, `#353535` controls, `#60cdff` sky accent, `#6ccb5f` keep green, `#f7c948` warning amber, `#ff99a4`/`#c42b1c` Recycle Bin red) with a persisted Light Mode toggle (`#f3f3f3` / `#fbfbfb` / `#005fb8`), Segoe UI Variable + Cascadia Mono paths, pivot tabs with 3px active indicator, hairline borders, and 18px spatial isolation between safe and destructive buttons.
STORY: Visitors arrive, immediately see the offer and installer download button, click through a real Deletion Gate and Name Conflict (plus a simulated `Z:` disconnect pause), scan Windows 11 Settings-style rows covering virtual drives and safeguards, verify the release openly and read the honest 2-step SmartScreen note, and pick Installer (auto-updates) or Portable.
FIRST VIEWPORT: Quiet top bar (`KeepGate` icon/wordmark, section links, Dark/Light toggle), centered hero intro ("Your backup copies everything. Deleting waits for you." + concise one-sentence subcopy + centered `#btnDownloadInstaller` and `Portable .exe` download pair + centered platform/license metadata underneath), and the interactive `#gateConsole` window strip, vertically centered across the desktop viewport so the next section begins cleanly below the fold.
FORM: Position 3 of grounded structural candidates (Interactive Deletion Gate Console), `seed:6a4b58c32eb4cc6e`. Code-led build.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
