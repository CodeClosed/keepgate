# KeepGate

Guarded one-way Windows folder sync (`X → Y`) that automatically mirrors new and edited files while holding every deletion and kept-file name conflict for your approval. Approved deletions always go to the **Windows Recycle Bin** — never permanent delete.

- **Website:** https://codeclosed.github.io/keepgate/
- **Releases:** https://github.com/CodeClosed/keepgate/releases

## Download (Free & Open Source)

| Build | Best for | Direct link |
| --- | --- | --- |
| **Installer (`KeepGate-Setup.exe`)** | Most users — per-user Windows install with Start Menu shortcut & **automatic updates** | [Download latest installer](https://github.com/CodeClosed/keepgate/releases/latest/download/KeepGate-Setup.exe) |
| **Portable (`KeepGate-Portable.exe`)** | Running without installing — checks GitHub Releases and opens the download link when a new version is out | [Download latest portable](https://github.com/CodeClosed/keepgate/releases/latest/download/KeepGate-Portable.exe) |

### Windows SmartScreen note (free unsigned builds)

KeepGate is free and open source with no paid code-signing certificate, so Windows may show **"Windows protected your PC"** the first time you run it:

1. Click **More info**.
2. Click **Run anyway**.
3. You can inspect the full MIT source code, the GitHub Actions workflow that builds each release (`.github/workflows/release.yml`), and the SHA-512 checksums in `latest.yml` on GitHub Releases.

## Core safeguards

- **Zero cloud logins or APIs:** Works directly on local drives (`C:\`, `D:\`), OneDrive, Google Drive for Desktop, and mounted virtual drives such as WorkDrive TrueSync (`Z:\`).
- **Permission-gated deletions:** Removing a file in `X` leaves `Y` untouched and queues it under **Deletions** (and the system-tray popover) for **Keep in Y** or **Move to Recycle Bin**.
- **Virtual-drive Recycle Bin staging:** If a backup drive lacks a Windows `$Recycle.Bin` folder, KeepGate copies the approved item to local temp, sends that copy to the Windows Recycle Bin first, and only then removes it from `Y`.
- **Conflict protection:** When a new or modified file in `X` matches a file marked **Keep in Y** (or still in Pending Deletions), sync pauses only for that file and asks you to **Keep both**, **Keep old in Y**, or **Replace** (moving the old `Y` copy to the Recycle Bin first).
- **Offline & empty-root drive guard:** Unmounted drives pause cleanly instead of queuing false deletions.
- **Rename/move detection:** SHA-256 matching avoids delete prompts when you rename or move a file inside `X`.
- **Temp/lock noise filter:** Ignores `desktop.ini`, `Thumbs.db`, `~$*`, `.tmp`, and similar temporary files.
- **Auto-updates (installer build):** Uses `electron-updater` against GitHub Releases (unsigned SHA-512 verified), checking silently on launch and every 6 hours.

## Local development

```bash
npm install
npm test
npm start
```

### Local Windows build

```bash
# Fast local build (uncompressed store mode)
npm run build

# Compact release build (maximum compression)
npm run build:release
```

Note: In PowerShell, remove `ELECTRON_RUN_AS_NODE` if present before launching Electron, and set `$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'` for unsigned local builds.

## Publishing a new release (free via GitHub Actions)

1. Bump the version and create a git tag:
   ```bash
   npm version patch
   ```
2. Push the commit and tag to trigger `.github/workflows/release.yml`:
   ```bash
   git push origin main --follow-tags
   ```

GitHub Actions (`windows-latest`) runs the tests, builds `KeepGate-Setup.exe`, `KeepGate-Portable.exe`, `latest.yml`, and `.blockmap`, and publishes them live to GitHub Releases. Installed copies pick up the update automatically on the next check.

## License

MIT — see [LICENSE](./LICENSE).
