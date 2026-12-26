# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Electron (Node.js) + chokidar + electron-builder (standalone portable Windows `.exe` with native system tray, Win32 Recycle Bin via `shell.trashItem`, native folder dialogs, and Windows 11 Dark/Light HTML/CSS UI).

## Users

A Windows desktop user maintaining important files across local folders and mounted virtual/cloud drives (`WorkDrive TrueSync (Z:)`, OneDrive, `C:\`, `D:\`) who wants automatic backups without the risk of silent cascading deletions.

## Product Purpose

A standalone Windows one-way guarded sync utility (`X → Y`) that mirrors additions and edits from source folders (`X`) to backup folders (`Y`) automatically, while intercepting every deletion in `X` so nothing is ever removed from `Y` without explicit human approval. Success means the user trusts their backups implicitly and can clear or keep pending deletions in seconds.

## Positioning

Unlike standard two-way cloud sync clients (which silently propagate accidental deletes) or raw CLI scripts, this tool treats every mounted cloud drive and local folder as a plain Windows path—requiring zero cloud authentication or API setup—while placing a calm, human-in-the-loop gate in front of every deletion.

## Operating Context

- Runs continuously in the Windows system tray and starts with Windows.
- Two primary surfaces: a **compact tray popover** for quick status and instant approve/keep decisions, and a **full desktop management window** organized around a clear two-step flow:
  1. **Create & manage pairs (`X → Y`) first:** Pick Source folder (`X`) via native folder dialog, pick Destination/Backup folder (`Y`) via native folder dialog, save pair. Copying (creates & edits) runs automatically.
  2. **Pair-filtered deletion decisions:** Filter pending deletions by pair and approve **Move to Recycle Bin** or **Keep in Y**—deletions are the only action requiring user permission.
- Typical scale: 2–5 active `X → Y` folder pairs (e.g., `Z:\My Folders → D:\Backups\WorkDrive`, `OneDrive\VIT Docs → D:\Backups\VIT`).
- Mounted virtual drives (`Z:\`, OneDrive, Google Drive) can disconnect, delay mounting at boot, or miss filesystem events; the UI must clearly reflect unmounted/paused states without alarming or falsely queuing deletions.

## Capabilities and Constraints

- **One-way mirror (`X → Y`):** Debounced real-time watcher + lightweight periodic scan.
- **Permission-gated deletions:** Files deleted in `X` enter a **Pending Deletions** queue and trigger a Windows notification. User can **Move to Recycle Bin** (never permanent delete) or **Keep in Y**, individually or in bulk.
- **Safeguards:** Unmounted-drive guard (pauses pair cleanly if root drive is absent), rename/move detection (avoids false delete prompts), temp/lock file noise filter (`desktop.ini`, `~$*`, `.tmp`).
- **No cloud auth or APIs:** Pure local/mounted Windows paths.
- **Standalone delivery:** Packaged as a standalone portable Windows executable (`dist/KeepGate.exe`).
- **App name:** `KeepGate` (working name; easy to rename).

## Brand Commitments

- **Visual direction (user-pinned):** Native Windows 11 default style (Fluent 2 / Windows 11 Settings aesthetic) with **Dark Mode as default** plus a built-in Light Mode toggle, crisp WinUI setting-card rows, prominent native `Browse...` buttons beside recessed Windows path inputs, and a clean uncluttered `New sync pair` form.
- **App name:** Working name `KeepGate`.

## Evidence on Hand

- Confirmed real-world folder examples from user context: `WorkDrive TrueSync (Z:)`, OneDrive, `C:\`, `D:\`.
- No pre-existing brand assets, logo, or codebase prior to initial build.

## Product Principles

1. **Zero silent destruction:** Deletions are never automatic; the Recycle Bin is always the safety net even after approval.
2. **Deletions first, health always visible:** Pending deletion approvals surface immediately alongside each pair's sync health.
3. **Calm under virtual-drive flakiness:** Disconnected drives pause gracefully with clear state rather than firing false alarms.
4. **Fast triage at two scales:** One-click decisions in the tray popover; bulk review, folder grouping, and full history in the main window.
5. **Zero-friction local paths:** No accounts, tokens, or sync-provider wizards—just `X` and `Y`.
