import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import chokidar from 'chokidar';
import {
  checkFolderAccessible,
  isNoiseFile,
  isStrictlyInside,
  toRelPosix,
  fromRelPosix,
  buildKeptCopyName
} from './path-utils.js';

const FULL_HASH_LIMIT = 10 * 1024 * 1024; // 10 MB
const EDGE_CHUNK_SIZE = 64 * 1024; // 64 KB
const MTIME_TOLERANCE_MS = 2000; // FAT/virtual-drive mtime slack

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function computeFingerprint(filePath, size) {
  const hash = crypto.createHash('sha256');
  hash.update(String(size));
  hash.update(':');

  if (size <= FULL_HASH_LIMIT) {
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(64 * 1024);
      let pos = 0;
      while (true) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (bytesRead === 0) break;
        hash.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } finally {
      await fh.close();
    }
    return hash.digest('hex');
  }

  // Large file: hash first 64KB + last 64KB + size
  const fh = await fs.open(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(EDGE_CHUNK_SIZE);
    const tail = Buffer.allocUnsafe(EDGE_CHUNK_SIZE);
    const hRes = await fh.read(head, 0, EDGE_CHUNK_SIZE, 0);
    hash.update(head.subarray(0, hRes.bytesRead));
    const tPos = Math.max(0, size - EDGE_CHUNK_SIZE);
    const tRes = await fh.read(tail, 0, EDGE_CHUNK_SIZE, tPos);
    hash.update(tail.subarray(0, tRes.bytesRead));
  } finally {
    await fh.close();
  }
  return hash.digest('hex');
}

async function copyFileWithRetry(srcPath, destPath, retries = 3) {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      await fs.copyFile(srcPath, destPath);
      const stat = await fs.stat(srcPath);
      await fs.utimes(destPath, stat.atime, stat.mtime).catch(() => {});
      return stat;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EBUSY' || err.code === 'EACCES' || err.code === 'EPERM')) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function walkDirectory(rootDir) {
  const files = new Map();
  const stack = [rootDir];

  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (isNoiseFile(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      let lstat;
      try {
        lstat = await fs.lstat(fullPath);
      } catch {
        continue;
      }
      // Never follow symlinks / junctions
      if (lstat.isSymbolicLink()) continue;

      if (lstat.isDirectory()) {
        stack.push(fullPath);
      } else if (lstat.isFile()) {
        const relPath = toRelPosix(rootDir, fullPath);
        files.set(relPath, {
          relPath,
          fullPath,
          size: lstat.size,
          mtimeMs: lstat.mtimeMs
        });
      }
    }
  }
  return files;
}

async function findAvailableKeptPath(destPath) {
  const dir = path.dirname(destPath);
  const base = path.basename(destPath);
  for (let idx = 1; idx < 10000; idx++) {
    const candidate = path.join(dir, buildKeptCopyName(base, idx));
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
  }
  return path.join(dir, buildKeptCopyName(base, Date.now()));
}

function sameRelCI(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

function findMapKeyCI(obj, relPath) {
  if (!obj || !relPath) return null;
  if (Object.prototype.hasOwnProperty.call(obj, relPath)) return relPath;
  const target = relPath.toLowerCase();
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === target) return key;
  }
  return null;
}

function deleteMapKeyCI(obj, relPath) {
  const key = findMapKeyCI(obj, relPath);
  if (key !== null) delete obj[key];
}

export class SyncEngine {
  constructor(store, { trashFn, notifyFn, emptyRootConfirmMs = 3000 } = {}) {
    this.store = store;
    this.trashFn = trashFn || (async () => {
      throw new Error('trashFn is required to move files to the Recycle Bin');
    });
    this.notifyFn = notifyFn || (() => {});
    this.emptyRootConfirmMs = emptyRootConfirmMs;

    this.watchers = new Map();
    this.inFlightPairs = new Set();
    this.rescanRequested = new Set();
    this.debounceTimers = new Map();
    this.pendingEmptyRoot = new Map(); // pairId -> timestamp
    this.notifyBuffers = new Map(); // pairId -> { pairName, count, timer }
    this.conflictNotifyBuffers = new Map(); // pairId -> { pairName, count, timer }
    this.scanTimer = null;
    this._stopped = false;
  }

  start() {
    this._stopped = false;
    for (const pair of this.store.getPairs()) {
      if (!pair.paused) {
        this._ensureWatcher(pair);
      }
    }
    this.scanAll().catch((err) => console.error('Startup scan failed:', err));
    this.updateScanInterval();
  }

  stop() {
    this._stopped = true;
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    for (const entry of this.notifyBuffers.values()) {
      clearTimeout(entry.timer);
    }
    this.notifyBuffers.clear();
    for (const entry of this.conflictNotifyBuffers.values()) {
      clearTimeout(entry.timer);
    }
    this.conflictNotifyBuffers.clear();
    for (const watcher of this.watchers.values()) {
      watcher.close().catch(() => {});
    }
    this.watchers.clear();
  }

  updateScanInterval() {
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    if (this._stopped) return;
    const sec = this.store.getSettings().scanIntervalSec || 30;
    this.scanTimer = setInterval(() => {
      this.scanAll().catch((err) => console.error('Periodic scan error:', err));
    }, Math.max(5, sec) * 1000);
  }

  _ensureWatcher(pair) {
    if (this._stopped || pair.paused) return;
    if (this.watchers.has(pair.id)) return;

    const watcher = chokidar.watch(pair.x, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      ignorePermissionErrors: true,
      ignored: (filePath) => {
        const base = path.basename(filePath);
        if (!base || filePath === pair.x) return false;
        return isNoiseFile(base);
      },
      awaitWriteFinish: {
        stabilityThreshold: 800,
        pollInterval: 150
      }
    });

    const triggerDebouncedScan = () => {
      this._schedulePairScan(pair.id, 600);
    };

    watcher
      .on('add', triggerDebouncedScan)
      .on('change', triggerDebouncedScan)
      .on('unlink', triggerDebouncedScan)
      .on('unlinkDir', triggerDebouncedScan)
      .on('error', () => {
        this._schedulePairScan(pair.id, 1200);
      });

    this.watchers.set(pair.id, watcher);
  }

  async _closeWatcher(pairId) {
    const timer = this.debounceTimers.get(pairId);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(pairId);
    }
    const watcher = this.watchers.get(pairId);
    if (watcher) {
      this.watchers.delete(pairId);
      await watcher.close().catch(() => {});
    }
  }

  _schedulePairScan(pairId, delayMs = 600) {
    if (this._stopped) return;
    const prev = this.debounceTimers.get(pairId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.debounceTimers.delete(pairId);
      this.scanPair(pairId).catch((err) => console.error(`Scan error (${pairId}):`, err));
    }, delayMs);
    this.debounceTimers.set(pairId, t);
  }

  _queueDeletionNotification(pair, newCount) {
    if (!this.store.getSettings().notificationsEnabled || newCount <= 0) return;
    const existing = this.notifyBuffers.get(pair.id);
    if (existing) {
      clearTimeout(existing.timer);
      existing.count += newCount;
      existing.timer = setTimeout(() => this._flushNotification(pair.id), 2000);
      return;
    }
    const entry = {
      pairName: pair.name,
      count: newCount,
      timer: setTimeout(() => this._flushNotification(pair.id), 2000)
    };
    this.notifyBuffers.set(pair.id, entry);
  }

  _flushNotification(pairId) {
    const entry = this.notifyBuffers.get(pairId);
    if (!entry) return;
    this.notifyBuffers.delete(pairId);
    if (!this.store.getSettings().notificationsEnabled) return;
    const totalForPair = this.store.getPendingDeletions()
      .filter((d) => d.pairId === pairId).length;
    if (totalForPair <= 0) return;

    const title = `KeepGate — ${entry.pairName}`;
    const body = totalForPair === 1
      ? '1 file removed from X is waiting for approval (Backup Y is untouched).'
      : `${totalForPair} files removed from X are waiting for approval (Backup Y is untouched).`;
    try {
      this.notifyFn({ kind: 'deletion', title, body, pairId });
    } catch (err) {
      console.error('Notification error:', err);
    }
  }

  _queueConflictNotification(pair, newCount) {
    if (!this.store.getSettings().notificationsEnabled || newCount <= 0) return;
    const existing = this.conflictNotifyBuffers.get(pair.id);
    if (existing) {
      clearTimeout(existing.timer);
      existing.count += newCount;
      existing.timer = setTimeout(() => this._flushConflictNotification(pair.id), 500);
      return;
    }
    const entry = {
      pairName: pair.name,
      count: newCount,
      timer: setTimeout(() => this._flushConflictNotification(pair.id), 500)
    };
    this.conflictNotifyBuffers.set(pair.id, entry);
  }

  _flushConflictNotification(pairId) {
    const entry = this.conflictNotifyBuffers.get(pairId);
    if (!entry) return;
    this.conflictNotifyBuffers.delete(pairId);
    if (!this.store.getSettings().notificationsEnabled) return;
    const totalForPair = this.store.getPendingConflicts()
      .filter((c) => c.pairId === pairId).length;
    if (totalForPair <= 0) return;

    const title = `KeepGate — File conflict in ${entry.pairName}`;
    const body = totalForPair === 1
      ? '1 new file in X matches a protected file in Y. Sync is paused for that file.'
      : `${totalForPair} new files in X match protected files in Y. Sync is paused for those files.`;
    try {
      this.notifyFn({ kind: 'conflict', title, body, pairId });
    } catch (err) {
      console.error('Conflict notification error:', err);
    }
  }

  async addPair({ name, x, y }) {
    const pair = this.store.addPair({ name, x, y });
    this._ensureWatcher(pair);
    await this.scanPair(pair.id);
    return this.store.getPair(pair.id);
  }

  async togglePause(pairId) {
    const pair = this.store.getPair(pairId);
    if (!pair) return null;
    pair.paused = !pair.paused;
    if (pair.paused) {
      pair.status = 'paused';
      pair.statusMessage = 'Paused by user';
      await this._closeWatcher(pair.id);
      this.store.notify();
    } else {
      pair.status = 'active';
      pair.statusMessage = 'Resuming...';
      this._ensureWatcher(pair);
      this.store.notify();
      await this.scanPair(pair.id);
    }
    return this.store.getPair(pairId);
  }

  async removePair(pairId) {
    await this._closeWatcher(pairId);
    this.pendingEmptyRoot.delete(pairId);
    const buf = this.notifyBuffers.get(pairId);
    if (buf) {
      clearTimeout(buf.timer);
      this.notifyBuffers.delete(pairId);
    }
    const cBuf = this.conflictNotifyBuffers.get(pairId);
    if (cBuf) {
      clearTimeout(cBuf.timer);
      this.conflictNotifyBuffers.delete(pairId);
    }
    return this.store.removePair(pairId);
  }

  async scanAll() {
    const pairs = this.store.getPairs().slice();
    for (const pair of pairs) {
      if (this._stopped) break;
      if (pair.paused) continue;
      await this.scanPair(pair.id);
    }
  }

  async scanPair(pairId) {
    const pair = this.store.getPair(pairId);
    if (!pair || pair.paused) return;

    if (this.inFlightPairs.has(pairId)) {
      this.rescanRequested.add(pairId);
      return;
    }
    this.inFlightPairs.add(pairId);

    try {
      await this._runScanOnce(pair);
    } finally {
      this.inFlightPairs.delete(pairId);
      if (this.rescanRequested.delete(pairId) && !this._stopped) {
        this._schedulePairScan(pairId, 300);
      }
    }
  }

  async _runScanOnce(pair) {
    const prevStatus = pair.status;

    // 1. Check Source (X) drive accessibility — never queue deletions if unmounted!
    const xCheck = await checkFolderAccessible(pair.x);
    if (!xCheck.ok) {
      pair.status = 'offline';
      pair.statusMessage = `Drive ${xCheck.driveRoot} offline · Paused safely`;
      pair.lastScanAt = new Date().toISOString();
      if (prevStatus !== 'offline') {
        this.store.addLog({
          type: 'Guard',
          cls: 'warn',
          path: `${pair.x} (${xCheck.reason}) — 0 false deletions queued`,
          pairId: pair.id,
          pairName: pair.name
        });
      }
      this.store.notify();
      return;
    }

    // 2. Check Backup (Y) drive accessibility
    const yCheck = await checkFolderAccessible(pair.y);
    if (!yCheck.ok) {
      pair.status = 'backup-offline';
      pair.statusMessage = `Backup drive ${yCheck.driveRoot} offline · Paused`;
      pair.lastScanAt = new Date().toISOString();
      if (prevStatus !== 'backup-offline') {
        this.store.addLog({
          type: 'Guard',
          cls: 'warn',
          path: `${pair.y} (${yCheck.reason})`,
          pairId: pair.id,
          pairName: pair.name
        });
      }
      this.store.notify();
      return;
    }

    // Ensure watcher is active if drive just reconnected
    this._ensureWatcher(pair);

    const syncedIndex = this.store.getSyncedIndex(pair.id);
    const retainedPaths = this.store.getRetainedPaths(pair.id);
    const currentFiles = await walkDirectory(pair.x);
    const alreadyPendingSet = new Set(
      this.store.state.pendingDeletions
        .filter((d) => d.pairId === pair.id)
        .map((d) => d.relPath)
    );
    const unpendingSyncedCount = Object.keys(syncedIndex).filter(
      (rel) => !alreadyPendingSet.has(rel)
    ).length;

    // 3. Suspicious empty-root guard against virtual-drive remount glitches
    if (unpendingSyncedCount >= 5 && currentFiles.size === 0) {
      const seenAt = this.pendingEmptyRoot.get(pair.id);
      if (!seenAt || Date.now() - seenAt < this.emptyRootConfirmMs) {
        if (!seenAt) {
          this.pendingEmptyRoot.set(pair.id, Date.now());
          this.store.addLog({
            type: 'Guard',
            cls: 'warn',
            path: `${pair.x} reported 0 files (previously ${unpendingSyncedCount}) — waiting to confirm before queueing deletions`,
            pairId: pair.id,
            pairName: pair.name
          });
          this._schedulePairScan(pair.id, this.emptyRootConfirmMs + 250);
        }
        pair.status = 'offline';
        pair.statusMessage = 'Source folder unexpectedly empty · Verifying';
        pair.lastScanAt = new Date().toISOString();
        this.store.notify();
        return;
      }
    }
    this.pendingEmptyRoot.delete(pair.id);

    let changedState = prevStatus !== 'active';
    pair.status = 'syncing';

    // Identify missing previously-synced files and newly appeared files
    const missingCandidates = [];
    for (const [relPath, entry] of Object.entries(syncedIndex)) {
      if (!currentFiles.has(relPath)) {
        missingCandidates.push({ relPath, entry });
      }
    }

    const newCandidates = [];
    for (const [relPath, fileInfo] of currentFiles.entries()) {
      if (!syncedIndex[relPath]) {
        newCandidates.push(fileInfo);
      }
    }

    // Reconcile existing pending conflicts before scanning new/missing candidates
    const keptConflicts = [];
    for (const conflict of this.store.state.pendingConflicts) {
      if (conflict.pairId !== pair.id) {
        keptConflicts.push(conflict);
        continue;
      }
      if (!currentFiles.has(conflict.relPath)) {
        changedState = true;
        if (conflict.origin === 'pending-deletion') {
          let yStatCheck = null;
          try {
            yStatCheck = await fs.stat(conflict.pathY);
          } catch {
            yStatCheck = null;
          }
          if (yStatCheck) {
            const existsPending = this.store.state.pendingDeletions.some(
              (d) => d.pairId === pair.id && d.relPath === conflict.relPath
            );
            if (!existsPending) {
              this.store.state.pendingDeletions.push({
                id: `d_${crypto.randomUUID().slice(0, 8)}`,
                pairId: pair.id,
                pairName: pair.name,
                relPath: conflict.relPath,
                fileName: conflict.fileName,
                pathY: conflict.pathY,
                size: typeof yStatCheck.size === 'number' ? yStatCheck.size : (conflict.ySize || 0),
                deletedAt: new Date().toISOString()
              });
            }
          }
        }
        continue;
      }
      let yStillExists = true;
      try {
        await fs.access(conflict.pathY);
      } catch {
        yStillExists = false;
      }
      if (!yStillExists) {
        changedState = true;
        continue;
      }
      keptConflicts.push(conflict);
    }
    this.store.state.pendingConflicts = keptConflicts;

    // Protect retained, pending-deletion, and conflicted paths from being overwritten by rename moves (case-insensitive for Windows)
    const protectedTargetSet = new Set(Object.keys(retainedPaths).map((k) => k.toLowerCase()));
    for (const d of this.store.state.pendingDeletions) {
      if (d.pairId === pair.id) protectedTargetSet.add(d.relPath.toLowerCase());
    }
    for (const c of this.store.state.pendingConflicts) {
      if (c.pairId === pair.id) protectedTargetSet.add(c.relPath.toLowerCase());
    }

    // 4. Rename / Move detection (match size + content fingerprint)
    const handledNew = new Set();
    const handledMissing = new Set();

    if (missingCandidates.length > 0 && newCandidates.length > 0) {
      const newBySize = new Map();
      for (const nc of newCandidates) {
        if (!newBySize.has(nc.size)) newBySize.set(nc.size, []);
        newBySize.get(nc.size).push(nc);
      }

      for (const { relPath: oldRel, entry: oldEntry } of missingCandidates) {
        const sizeMatches = newBySize.get(oldEntry.size);
        if (!sizeMatches || sizeMatches.length === 0) continue;

        const oldPathY = fromRelPosix(pair.y, oldRel);
        let oldStatY;
        try {
          oldStatY = await fs.stat(oldPathY);
        } catch {
          continue;
        }

        let oldFp = oldEntry.fingerprint;
        if (!oldFp) {
          try {
            oldFp = await computeFingerprint(oldPathY, oldStatY.size);
          } catch {
            continue;
          }
        }

        for (const nc of sizeMatches) {
          if (handledNew.has(nc.relPath)) continue;
          if (protectedTargetSet.has(nc.relPath.toLowerCase())) continue;
          let newFp;
          try {
            newFp = await computeFingerprint(nc.fullPath, nc.size);
          } catch {
            continue;
          }
          if (newFp === oldFp) {
            const newPathY = fromRelPosix(pair.y, nc.relPath);
            try {
              await fs.mkdir(path.dirname(newPathY), { recursive: true });
              await fs.rename(oldPathY, newPathY);
            } catch {
              try {
                await copyFileWithRetry(nc.fullPath, newPathY);
                await this.trashFn(path.resolve(oldPathY));
              } catch {
                continue;
              }
            }
            await fs.utimes(newPathY, new Date(), new Date(nc.mtimeMs)).catch(() => {});

            delete syncedIndex[oldRel];
            syncedIndex[nc.relPath] = {
              size: nc.size,
              mtimeMs: nc.mtimeMs,
              fingerprint: newFp
            };
            // Clear any stale pending deletion or retained mark
            this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
              (d) => !(d.pairId === pair.id && (d.relPath === oldRel || d.relPath === nc.relPath))
            );
            delete retainedPaths[nc.relPath];

            handledMissing.add(oldRel);
            handledNew.add(nc.relPath);
            changedState = true;
            this.store.addLog({
              type: 'Renamed',
              cls: 'info',
              path: `${oldRel} → ${nc.relPath}`,
              pairId: pair.id,
              pairName: pair.name
            });
            break;
          }
        }
      }
    }

    // 5. Auto-copy new and modified files (X -> Y), pausing any file that conflicts with a protected Y copy
    let newlyConflicted = 0;
    const activeConflictsByRel = new Map();
    for (const c of this.store.state.pendingConflicts) {
      if (c.pairId === pair.id) activeConflictsByRel.set(c.relPath.toLowerCase(), c);
    }

    for (const [relPath, fileInfo] of currentFiles.entries()) {
      if (handledNew.has(relPath)) continue;
      const destPath = fromRelPosix(pair.y, relPath);
      const prevIndex = syncedIndex[relPath];

      // Already paused on a conflict — refresh X metadata without touching Y
      const existingConflict = activeConflictsByRel.get(relPath.toLowerCase());
      if (existingConflict) {
        if (
          existingConflict.xSize !== fileInfo.size
          || Math.abs(existingConflict.xMtimeMs - fileInfo.mtimeMs) > MTIME_TOLERANCE_MS
        ) {
          const updatedFp = await computeFingerprint(fileInfo.fullPath, fileInfo.size).catch(() => existingConflict.xFingerprint);
          existingConflict.xSize = fileInfo.size;
          existingConflict.xMtimeMs = fileInfo.mtimeMs;
          existingConflict.xFingerprint = updatedFp;
          changedState = true;
        }
        continue;
      }

      let yStat = null;
      try {
        yStat = await fs.stat(destPath);
      } catch {
        yStat = null;
      }

      const matchingPending = this.store.state.pendingDeletions.find(
        (d) => d.pairId === pair.id && sameRelCI(d.relPath, relPath)
      );
      const retainedKey = findMapKeyCI(retainedPaths, relPath);
      const retainedEntry = retainedKey ? retainedPaths[retainedKey] : undefined;

      if (yStat && (retainedEntry || matchingPending)) {
        const xFp = await computeFingerprint(fileInfo.fullPath, fileInfo.size).catch(() => null);
        const yFp = await computeFingerprint(destPath, yStat.size).catch(() => null);

        // Case A: User previously chose "Keep old in Y" for this exact X file fingerprint
        if (retainedEntry && retainedEntry.ignoredSourceFingerprint && xFp && xFp === retainedEntry.ignoredSourceFingerprint) {
          continue;
        }

        // Case B: Identical content (e.g., Ctrl+Z restore) — no overwrite risk
        if (xFp && yFp && xFp === yFp) {
          this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
            (d) => !(d.pairId === pair.id && sameRelCI(d.relPath, relPath))
          );
          if (retainedKey) delete retainedPaths[retainedKey];
          syncedIndex[relPath] = {
            size: fileInfo.size,
            mtimeMs: fileInfo.mtimeMs,
            fingerprint: xFp
          };
          changedState = true;
          this.store.addLog({
            type: 'Restored',
            cls: 'info',
            path: fileInfo.fullPath,
            pairId: pair.id,
            pairName: pair.name
          });
          continue;
        }

        // Case C: Different content — pause THIS file and surface a conflict prompt
        const origin = matchingPending ? 'pending-deletion' : 'retained';
        if (matchingPending) {
          this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
            (d) => !(d.pairId === pair.id && sameRelCI(d.relPath, relPath))
          );
        }

        const conflict = {
          id: `c_${crypto.randomUUID().slice(0, 8)}`,
          pairId: pair.id,
          pairName: pair.name,
          relPath,
          fileName: path.posix.basename(relPath),
          pathX: fileInfo.fullPath,
          pathY: destPath,
          xSize: fileInfo.size,
          xMtimeMs: fileInfo.mtimeMs,
          xFingerprint: xFp,
          ySize: yStat.size,
          yMtimeMs: yStat.mtimeMs,
          yFingerprint: yFp,
          origin,
          detectedAt: new Date().toISOString()
        };
        this.store.state.pendingConflicts.push(conflict);
        activeConflictsByRel.set(relPath.toLowerCase(), conflict);
        newlyConflicted += 1;
        changedState = true;
        this.store.addLog({
          type: 'Conflict',
          cls: 'warn',
          path: `${destPath} — new file in X paused (previously ${origin === 'retained' ? 'kept in Y' : 'pending deletion'})`,
          pairId: pair.id,
          pairName: pair.name
        });
        continue;
      }

      const needsCopy = !yStat
        || fileInfo.size !== yStat.size
        || Math.abs(fileInfo.mtimeMs - yStat.mtimeMs) > MTIME_TOLERANCE_MS;

      if (needsCopy) {
        try {
          const copiedStat = await copyFileWithRetry(fileInfo.fullPath, destPath);
          const fp = await computeFingerprint(fileInfo.fullPath, copiedStat.size).catch(() => null);

          syncedIndex[relPath] = {
            size: copiedStat.size,
            mtimeMs: copiedStat.mtimeMs,
            fingerprint: fp
          };

          // If file was previously retained or pending deletion and reappeared/updated in X, un-retain & resolve
          const hadPending = this.store.state.pendingDeletions.some(
            (d) => d.pairId === pair.id && d.relPath === relPath
          );
          if (hadPending) {
            this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
              (d) => !(d.pairId === pair.id && d.relPath === relPath)
            );
          }
          delete retainedPaths[relPath];

          changedState = true;
          this.store.addLog({
            type: hadPending ? 'Restored' : (yStat ? 'Updated' : 'Copied'),
            cls: hadPending ? 'info' : '',
            path: fileInfo.fullPath,
            pairId: pair.id,
            pairName: pair.name
          });
        } catch (err) {
          this.store.addLog({
            type: 'Guard',
            cls: 'warn',
            path: `Copy failed for ${fileInfo.fullPath} (${err?.code || err?.message})`,
            pairId: pair.id,
            pairName: pair.name
          });
          changedState = true;
        }
      } else {
        // Keep index fresh (and clear stale pending deletion if file reappeared unchanged)
        const hadPending = this.store.state.pendingDeletions.some(
          (d) => d.pairId === pair.id && d.relPath === relPath
        );
        if (hadPending) {
          this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
            (d) => !(d.pairId === pair.id && d.relPath === relPath)
          );
          this.store.addLog({
            type: 'Restored',
            cls: 'info',
            path: fileInfo.fullPath,
            pairId: pair.id,
            pairName: pair.name
          });
          changedState = true;
        }
        if (!prevIndex || prevIndex.size !== fileInfo.size || Math.abs(prevIndex.mtimeMs - fileInfo.mtimeMs) > MTIME_TOLERANCE_MS) {
          const fp = await computeFingerprint(fileInfo.fullPath, fileInfo.size).catch(() => null);
          syncedIndex[relPath] = {
            size: fileInfo.size,
            mtimeMs: fileInfo.mtimeMs,
            fingerprint: fp
          };
          changedState = true;
        }
      }
    }

    // 6. Queue permission-gated deletions (never delete from Y automatically!)
    let newlyQueued = 0;
    const pendingSet = new Set(
      this.store.state.pendingDeletions
        .filter((d) => d.pairId === pair.id)
        .map((d) => d.relPath)
    );

    // Clear ignoredSource* on retained paths whose file was removed from X again
    for (const [relPath, entry] of Object.entries(retainedPaths)) {
      if (entry && entry.ignoredSourceFingerprint && !currentFiles.has(relPath)) {
        delete entry.ignoredSourceFingerprint;
        delete entry.ignoredSourceSize;
        delete entry.ignoredSourceMtimeMs;
        changedState = true;
      }
    }

    for (const { relPath: oldRel, entry: oldEntry } of missingCandidates) {
      if (handledMissing.has(oldRel)) continue;
      if (activeConflictsByRel.has(oldRel.toLowerCase())) continue;

      if (findMapKeyCI(retainedPaths, oldRel)) {
        // User explicitly chose "Keep in Y" earlier; leave in Y and drop from active index
        delete syncedIndex[oldRel];
        changedState = true;
        continue;
      }

      const pathY = fromRelPosix(pair.y, oldRel);
      let yStat;
      try {
        yStat = await fs.stat(pathY);
      } catch {
        // Already gone from Y (manually removed); clean up index & pending
        delete syncedIndex[oldRel];
        this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
          (d) => !(d.pairId === pair.id && d.relPath === oldRel)
        );
        changedState = true;
        continue;
      }

      if (!pendingSet.has(oldRel)) {
        this.store.state.pendingDeletions.push({
          id: `d_${crypto.randomUUID().slice(0, 8)}`,
          pairId: pair.id,
          pairName: pair.name,
          relPath: oldRel,
          fileName: path.posix.basename(oldRel),
          pathY,
          size: typeof yStat.size === 'number' ? yStat.size : (oldEntry.size || 0),
          deletedAt: new Date().toISOString()
        });
        pendingSet.add(oldRel);
        newlyQueued += 1;
        changedState = true;
      }
    }

    pair.status = 'active';
    pair.statusMessage = 'Auto-copying';
    pair.lastScanAt = new Date().toISOString();

    if (newlyQueued > 0) {
      this._queueDeletionNotification(pair, newlyQueued);
    }
    if (newlyConflicted > 0) {
      this._queueConflictNotification(pair, newlyConflicted);
    }
    this.store.notify();
  }

  async _cleanupEmptyParentsInY(pair, relPath) {
    let dirPosix = path.posix.dirname(relPath);
    while (dirPosix && dirPosix !== '.') {
      const dirY = fromRelPosix(pair.y, dirPosix);
      const dirX = fromRelPosix(pair.x, dirPosix);
      if (!isStrictlyInside(dirY, pair.y)) break;

      // Only clean up if the directory also no longer exists in X
      let existsInX = true;
      try {
        await fs.access(dirX);
      } catch {
        existsInX = false;
      }
      if (existsInX) break;

      let entries;
      try {
        entries = await fs.readdir(dirY);
      } catch {
        break;
      }
      if (entries.length > 0) break;

      try {
        await fs.rmdir(dirY);
      } catch {
        break;
      }
      dirPosix = path.posix.dirname(dirPosix);
    }
  }

  async approveDeletion(deletionId) {
    return this.approveDeletionsByIds([deletionId]);
  }

  async approveDeletionsByIds(ids) {
    const idSet = new Set(ids);
    const targets = this.store.state.pendingDeletions.filter((d) => idSet.has(d.id));
    if (targets.length === 0) return { recycled: 0, errors: [] };

    let recycled = 0;
    const errors = [];
    const succeededIds = new Set();

    for (const item of targets) {
      const pair = this.store.getPair(item.pairId);
      const resolvedY = path.resolve(item.pathY);
      if (pair && !isStrictlyInside(resolvedY, pair.y)) {
        errors.push({ id: item.id, error: 'Refused to remove path outside backup folder Y' });
        continue;
      }

      try {
        let exists = true;
        try {
          await fs.access(resolvedY);
        } catch {
          exists = false;
        }
        if (exists) {
          await this.trashFn(resolvedY);
        }
        succeededIds.add(item.id);
        recycled += 1;

        if (pair) {
          const syncedIndex = this.store.getSyncedIndex(pair.id);
          delete syncedIndex[item.relPath];
          await this._cleanupEmptyParentsInY(pair, item.relPath);
        }

        this.store.addLog({
          type: 'Recycled',
          cls: 'bin',
          path: item.pathY,
          pairId: item.pairId,
          pairName: item.pairName
        });
      } catch (err) {
        errors.push({ id: item.id, error: err?.message || String(err) });
        this.store.addLog({
          type: 'Guard',
          cls: 'warn',
          path: `Could not recycle ${item.pathY}: ${err?.message || err}`,
          pairId: item.pairId,
          pairName: item.pairName
        });
      }
    }

    if (succeededIds.size > 0) {
      this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
        (d) => !succeededIds.has(d.id)
      );
    }
    this.store.notify();
    await this.store.flush();
    return { recycled, errors };
  }

  async approveAll(pairIdOrAll = 'all') {
    const ids = this.store.state.pendingDeletions
      .filter((d) => pairIdOrAll === 'all' || d.pairId === pairIdOrAll)
      .map((d) => d.id);
    return this.approveDeletionsByIds(ids);
  }

  async keepDeletion(deletionId) {
    return this.keepDeletionsByIds([deletionId]);
  }

  async keepDeletionsByIds(ids) {
    const idSet = new Set(ids);
    const targets = this.store.state.pendingDeletions.filter((d) => idSet.has(d.id));
    if (targets.length === 0) return { kept: 0 };

    for (const item of targets) {
      const pair = this.store.getPair(item.pairId);
      if (pair) {
        const retained = this.store.getRetainedPaths(pair.id);
        retained[item.relPath] = {
          retainedAt: new Date().toISOString(),
          size: item.size
        };
        const syncedIndex = this.store.getSyncedIndex(pair.id);
        delete syncedIndex[item.relPath];
      }
      this.store.addLog({
        type: 'Kept',
        cls: 'info',
        path: item.pathY,
        pairId: item.pairId,
        pairName: item.pairName
      });
    }

    this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
      (d) => !idSet.has(d.id)
    );
    this.store.notify();
    await this.store.flush();
    return { kept: targets.length };
  }

  async keepAll(pairIdOrAll = 'all') {
    const ids = this.store.state.pendingDeletions
      .filter((d) => pairIdOrAll === 'all' || d.pairId === pairIdOrAll)
      .map((d) => d.id);
    return this.keepDeletionsByIds(ids);
  }

  async resolveConflict(conflictId, resolution) {
    const validResolutions = new Set(['keep-both', 'replace', 'keep-old']);
    if (!validResolutions.has(resolution)) {
      return { ok: false, error: `Unknown conflict resolution: ${resolution}` };
    }

    const conflict = this.store.state.pendingConflicts.find((c) => c.id === conflictId);
    if (!conflict) {
      return { ok: false, error: 'Conflict not found' };
    }

    const pair = this.store.getPair(conflict.pairId);
    if (!pair) {
      return { ok: false, error: 'Sync pair not found' };
    }

    const resolvedY = path.resolve(conflict.pathY);
    if (!isStrictlyInside(resolvedY, pair.y)) {
      return { ok: false, error: 'Refused to modify path outside backup folder Y' };
    }

    const syncedIndex = this.store.getSyncedIndex(pair.id);
    const retainedPaths = this.store.getRetainedPaths(pair.id);

    if (resolution === 'keep-old') {
      deleteMapKeyCI(retainedPaths, conflict.relPath);
      retainedPaths[conflict.relPath] = {
        retainedAt: new Date().toISOString(),
        size: conflict.ySize,
        ignoredSourceFingerprint: conflict.xFingerprint,
        ignoredSourceSize: conflict.xSize,
        ignoredSourceMtimeMs: conflict.xMtimeMs
      };
      deleteMapKeyCI(syncedIndex, conflict.relPath);
      this.store.state.pendingConflicts = this.store.state.pendingConflicts.filter((c) => c.id !== conflictId);
      this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
        (d) => !(d.pairId === pair.id && sameRelCI(d.relPath, conflict.relPath))
      );
      this.store.addLog({
        type: 'Kept',
        cls: 'info',
        path: `Kept old copy in Y (ignored new X): ${conflict.pathY}`,
        pairId: pair.id,
        pairName: pair.name
      });
      this.store.notify();
      await this.store.flush();
      return { ok: true, resolution };
    }

    // Both keep-both and replace need the new file in X to exist
    try {
      await fs.access(conflict.pathX);
    } catch {
      return { ok: false, error: `Source file no longer exists: ${conflict.pathX}` };
    }

    if (resolution === 'keep-both') {
      let keptFileName = null;
      let yExists = true;
      try {
        await fs.access(resolvedY);
      } catch {
        yExists = false;
      }

      if (yExists) {
        const keptPathY = await findAvailableKeptPath(resolvedY);
        keptFileName = path.basename(keptPathY);
        try {
          await fs.mkdir(path.dirname(keptPathY), { recursive: true });
          await fs.rename(resolvedY, keptPathY);
        } catch {
          try {
            await copyFileWithRetry(resolvedY, keptPathY);
            await this.trashFn(resolvedY);
          } catch (err) {
            const msg = err?.message || String(err);
            this.store.addLog({
              type: 'Guard',
              cls: 'warn',
              path: `Could not rename kept copy ${conflict.pathY}: ${msg}`,
              pairId: pair.id,
              pairName: pair.name
            });
            this.store.notify();
            return { ok: false, error: msg };
          }
        }
        const keptRel = toRelPosix(pair.y, keptPathY);
        retainedPaths[keptRel] = {
          retainedAt: new Date().toISOString(),
          size: conflict.ySize
        };
      }

      const copiedStat = await copyFileWithRetry(conflict.pathX, resolvedY);
      const newFp = await computeFingerprint(conflict.pathX, copiedStat.size).catch(() => null);
      syncedIndex[conflict.relPath] = {
        size: copiedStat.size,
        mtimeMs: copiedStat.mtimeMs,
        fingerprint: newFp
      };
      deleteMapKeyCI(retainedPaths, conflict.relPath);
      this.store.state.pendingConflicts = this.store.state.pendingConflicts.filter((c) => c.id !== conflictId);
      this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
        (d) => !(d.pairId === pair.id && sameRelCI(d.relPath, conflict.relPath))
      );
      this.store.addLog({
        type: 'Conflict',
        cls: 'info',
        path: keptFileName
          ? `Kept both: renamed old copy to ${keptFileName} and copied new X`
          : `Copied new X to ${conflict.pathY}`,
        pairId: pair.id,
        pairName: pair.name
      });
      this.store.notify();
      await this.store.flush();
      return { ok: true, resolution, keptFileName };
    }

    // resolution === 'replace': ALWAYS move old Y copy to Recycle Bin FIRST
    let yExists = true;
    try {
      await fs.access(resolvedY);
    } catch {
      yExists = false;
    }

    if (yExists) {
      try {
        await this.trashFn(resolvedY);
      } catch (err) {
        const msg = err?.message || String(err);
        this.store.addLog({
          type: 'Guard',
          cls: 'warn',
          path: `Replace aborted — could not recycle ${conflict.pathY}: ${msg}`,
          pairId: pair.id,
          pairName: pair.name
        });
        this.store.notify();
        return { ok: false, error: msg };
      }
    }

    const copiedStat = await copyFileWithRetry(conflict.pathX, resolvedY);
    const newFp = await computeFingerprint(conflict.pathX, copiedStat.size).catch(() => null);
    syncedIndex[conflict.relPath] = {
      size: copiedStat.size,
      mtimeMs: copiedStat.mtimeMs,
      fingerprint: newFp
    };
    deleteMapKeyCI(retainedPaths, conflict.relPath);
    this.store.state.pendingConflicts = this.store.state.pendingConflicts.filter((c) => c.id !== conflictId);
    this.store.state.pendingDeletions = this.store.state.pendingDeletions.filter(
      (d) => !(d.pairId === pair.id && sameRelCI(d.relPath, conflict.relPath))
    );
    if (yExists) {
      this.store.addLog({
        type: 'Recycled',
        cls: 'bin',
        path: conflict.pathY,
        pairId: pair.id,
        pairName: pair.name
      });
    }
    this.store.addLog({
      type: 'Replaced',
      cls: 'info',
      path: `${conflict.pathX} → ${conflict.pathY}`,
      pairId: pair.id,
      pairName: pair.name
    });
    this.store.notify();
    await this.store.flush();
    return { ok: true, resolution };
  }
}
