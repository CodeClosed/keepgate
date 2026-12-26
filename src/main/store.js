import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_SETTINGS = {
  theme: 'dark',
  scanIntervalSec: 30,
  notificationsEnabled: true,
  openAtLogin: false
};

const MAX_LOG_ENTRIES = 500;

function createEmptyState() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    pairs: [],
    syncedIndex: {},
    retainedPaths: {},
    pendingDeletions: [],
    pendingConflicts: [],
    activityLog: []
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class StateStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.filePath = path.join(userDataDir, 'state.json');
    this.state = createEmptyState();
    this._saveTimer = null;
    this._saveChain = Promise.resolve();
    this._listeners = new Set();
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emitChange() {
    const snapshot = this.getPublicState();
    for (const listener of this._listeners) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error('State listener error:', err);
      }
    }
  }

  async load() {
    await fs.mkdir(this.userDataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = {
        ...createEmptyState(),
        ...parsed,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        pairs: Array.isArray(parsed.pairs) ? parsed.pairs : [],
        syncedIndex: parsed.syncedIndex && typeof parsed.syncedIndex === 'object' ? parsed.syncedIndex : {},
        retainedPaths: parsed.retainedPaths && typeof parsed.retainedPaths === 'object' ? parsed.retainedPaths : {},
        pendingDeletions: Array.isArray(parsed.pendingDeletions) ? parsed.pendingDeletions : [],
        pendingConflicts: Array.isArray(parsed.pendingConflicts) ? parsed.pendingConflicts : [],
        activityLog: Array.isArray(parsed.activityLog) ? parsed.activityLog.slice(0, MAX_LOG_ENTRIES) : []
      };
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        // Backup corrupt file instead of silently losing it
        try {
          const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
          await fs.rename(this.filePath, backupPath);
        } catch {
          // ignore
        }
      }
      this.state = createEmptyState();
      await this.flush();
    }
    return this.state;
  }

  scheduleSave(delayMs = 150) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush().catch((err) => console.error('Failed to persist state:', err));
    }, delayMs);
    this._emitChange();
  }

  async flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    const payload = JSON.stringify(this.state, null, 2);
    this._saveChain = this._saveChain.then(async () => {
      await fs.mkdir(this.userDataDir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf8');

      let lastErr = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await fs.rename(tmpPath, this.filePath);
          return;
        } catch (err) {
          lastErr = err;
          if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
            await sleep(80 * (attempt + 1));
            continue;
          }
          break;
        }
      }
      try {
        await fs.unlink(tmpPath);
      } catch {
        // ignore
      }
      throw lastErr;
    });
    return this._saveChain;
  }

  notify() {
    this.scheduleSave();
  }

  getSettings() {
    return { ...this.state.settings };
  }

  updateSettings(patch) {
    const allowed = {};
    if (patch.theme === 'dark' || patch.theme === 'light') {
      allowed.theme = patch.theme;
    }
    if (typeof patch.scanIntervalSec === 'number' && Number.isFinite(patch.scanIntervalSec)) {
      allowed.scanIntervalSec = Math.max(5, Math.min(3600, Math.round(patch.scanIntervalSec)));
    }
    if (typeof patch.notificationsEnabled === 'boolean') {
      allowed.notificationsEnabled = patch.notificationsEnabled;
    }
    if (typeof patch.openAtLogin === 'boolean') {
      allowed.openAtLogin = patch.openAtLogin;
    }
    this.state.settings = { ...this.state.settings, ...allowed };
    this.scheduleSave(50);
    return this.getSettings();
  }

  getPairs() {
    return this.state.pairs;
  }

  getPair(pairId) {
    return this.state.pairs.find((p) => p.id === pairId) || null;
  }

  addPair({ name, x, y }) {
    const pair = {
      id: `p_${crypto.randomUUID().slice(0, 8)}`,
      name,
      x,
      y,
      paused: false,
      status: 'active',
      statusMessage: 'Starting initial scan...',
      lastScanAt: null,
      createdAt: new Date().toISOString()
    };
    this.state.pairs.unshift(pair);
    this.state.syncedIndex[pair.id] = {};
    this.state.retainedPaths[pair.id] = {};
    this.scheduleSave(50);
    return pair;
  }

  removePair(pairId) {
    const pair = this.getPair(pairId);
    if (!pair) return null;
    this.state.pairs = this.state.pairs.filter((p) => p.id !== pairId);
    delete this.state.syncedIndex[pairId];
    delete this.state.retainedPaths[pairId];
    this.state.pendingDeletions = this.state.pendingDeletions.filter((d) => d.pairId !== pairId);
    this.state.pendingConflicts = this.state.pendingConflicts.filter((c) => c.pairId !== pairId);
    this.scheduleSave(50);
    return pair;
  }

  getSyncedIndex(pairId) {
    if (!this.state.syncedIndex[pairId]) {
      this.state.syncedIndex[pairId] = {};
    }
    return this.state.syncedIndex[pairId];
  }

  getRetainedPaths(pairId) {
    if (!this.state.retainedPaths[pairId]) {
      this.state.retainedPaths[pairId] = {};
    }
    return this.state.retainedPaths[pairId];
  }

  getPendingDeletions() {
    return this.state.pendingDeletions;
  }

  getPendingConflicts() {
    return this.state.pendingConflicts;
  }

  addLog({ type, cls = '', path: logPath, pairId = null, pairName = 'System' }) {
    const entry = {
      id: `l_${crypto.randomUUID().slice(0, 8)}`,
      type,
      cls,
      path: logPath,
      pairId,
      pairName,
      timestamp: new Date().toISOString()
    };
    this.state.activityLog.unshift(entry);
    if (this.state.activityLog.length > MAX_LOG_ENTRIES) {
      this.state.activityLog.length = MAX_LOG_ENTRIES;
    }
    return entry;
  }

  getPublicState() {
    return {
      settings: { ...this.state.settings },
      pairs: this.state.pairs.map((p) => ({ ...p })),
      pendingDeletions: this.state.pendingDeletions.map((d) => ({ ...d })),
      pendingConflicts: this.state.pendingConflicts.map((c) => ({ ...c })),
      activityLog: this.state.activityLog.slice(0, 200).map((l) => ({ ...l })),
      syncedCounts: Object.fromEntries(
        this.state.pairs.map((p) => [p.id, Object.keys(this.state.syncedIndex[p.id] || {}).length])
      )
    };
  }
}
