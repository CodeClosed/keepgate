import {
  escapeHtml,
  breakablePath,
  formatBytes,
  formatRelativeTime,
  validatePathsClient,
  folderBasename,
  groupDeletions
} from './format.js';

let appState = {
  settings: { theme: 'dark', scanIntervalSec: 30, notificationsEnabled: true, openAtLogin: false },
  pairs: [],
  pendingDeletions: [],
  pendingConflicts: [],
  activityLog: [],
  syncedCounts: {}
};

let updaterState = {
  state: 'idle',
  currentVersion: '1.0.0',
  installMode: 'dev',
  latestVersion: null,
  progress: null,
  downloadUrl: null,
  releaseUrl: 'https://github.com/CodeClosed/keepgate/releases/latest',
  message: '',
  checkedAt: null
};

let activeTab = 'pairs';
let delFilter = 'all';
let conflictFilter = 'all';
let logFilter = 'all';
let confirmRemoveId = null;
const expandedGroups = new Set();
let toastTimer = null;

function showToast(message, isError = false) {
  const existing = document.querySelector('.inline-toast');
  if (existing) existing.remove();
  if (toastTimer) clearTimeout(toastTimer);

  const el = document.createElement('div');
  el.className = `inline-toast${isError ? ' error' : ''}`;
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.textContent = message;
  document.body.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), 3500);
}

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.getElementById('appRoot').dataset.theme = next;
  document.getElementById('themeLabel').textContent = next === 'dark' ? 'Light' : 'Dark';
  document.getElementById('themeIcon').innerHTML = next === 'dark'
    ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
    : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  const sel = document.getElementById('setThemeSelect');
  if (sel) sel.value = next;
}

function pendingForPair(pairId) {
  return appState.pendingDeletions.filter((d) => d.pairId === pairId).length;
}

function conflictsForPair(pairId) {
  return (appState.pendingConflicts || []).filter((c) => c.pairId === pairId).length;
}

function syncFormReady() {
  const xEl = document.getElementById('inputX');
  const yEl = document.getElementById('inputY');
  const x = xEl.value.trim();
  const y = yEl.value.trim();
  const err = validatePathsClient(x, y);
  const errBox = document.getElementById('validationMsg');

  xEl.classList.toggle('error', Boolean(err));
  yEl.classList.toggle('error', Boolean(err));
  errBox.textContent = err;
  errBox.classList.toggle('visible', Boolean(err));
  document.getElementById('btnCreatePair').disabled = !(x && y) || Boolean(err);
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.pivot-btn').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${tab}`);
  });
}

function renderStatusbar() {
  const activeCount = appState.pairs.filter((p) => p.status === 'active' || p.status === 'syncing').length;
  const offlineCount = appState.pairs.filter((p) => p.status === 'offline' || p.status === 'backup-offline').length;
  const pausedCount = appState.pairs.filter((p) => p.status === 'paused').length;

  const parts = [];
  if (appState.pairs.length === 0) {
    parts.push('No pairs configured');
  } else {
    parts.push(`Watching ${activeCount} active pair${activeCount === 1 ? '' : 's'}`);
    if (offlineCount) parts.push(`${offlineCount} offline paused`);
    if (pausedCount) parts.push(`${pausedCount} paused`);
  }

  document.getElementById('sbWatch').textContent = parts.join(' · ');
  const dot = document.getElementById('sbDot');
  dot.className = `status-dot ${offlineCount > 0 ? 'warn' : activeCount > 0 ? 'ok' : 'paused'}`;
  dot.style.marginTop = '0';

  const latestScan = appState.pairs
    .map((p) => p.lastScanAt)
    .filter(Boolean)
    .sort()
    .pop();
  document.getElementById('sbLastScan').textContent = `Last scan: ${formatRelativeTime(latestScan)}`;
}

function renderPairs() {
  const el = document.getElementById('pairsList');
  if (!appState.pairs.length) {
    el.innerHTML = '<div class="empty-state">No sync pairs configured yet. Choose Source (X) and Backup (Y) above to begin automatic one-way backup.</div>';
    return;
  }

  el.innerHTML = appState.pairs.map((p) => {
    const pCount = pendingForPair(p.id);
    const cCount = conflictsForPair(p.id);
    const fileCount = appState.syncedCounts[p.id] ?? 0;
    const isOff = p.status === 'offline' || p.status === 'backup-offline';
    const isPaused = p.status === 'paused';
    const isConfirming = confirmRemoveId === p.id;
    const dotCls = (isOff || cCount > 0) ? 'warn' : isPaused ? 'paused' : 'ok';
    const tagCls = isOff ? 'warn' : isPaused ? 'muted' : '';
    const tagTxt = p.statusMessage || (isOff ? 'Drive offline · Paused safely' : isPaused ? 'Paused' : 'Auto-copying');

    return `
      <div class="pair-card ${isOff ? 'offline' : ''}">
        <div class="pair-left">
          <span class="status-dot ${dotCls}"></span>
          <div style="min-width:0">
            <div class="pair-title-row">
              <span class="pair-name">${escapeHtml(p.name)}</span>
              <span class="state-tag ${tagCls}">${escapeHtml(tagTxt)}</span>
            </div>
            <div class="pair-paths">
              <span class="path-seg">${breakablePath(p.x)}</span>
              <span class="path-arrow" aria-hidden="true">→</span>
              <span class="path-seg">${breakablePath(p.y)}</span>
            </div>
            <div class="pair-meta">${fileCount} tracked file${fileCount === 1 ? '' : 's'} · Scanned ${formatRelativeTime(p.lastScanAt)}</div>
          </div>
        </div>
        <div class="pair-actions">
          ${isConfirming
            ? `<button class="btn btn-sm" data-cancel-remove="1" type="button">Cancel</button>
               <button class="btn btn-sm btn-recycle" data-confirm-remove="${escapeHtml(p.id)}" type="button">Confirm remove</button>`
            : `${cCount > 0
                  ? `<button class="btn btn-sm btn-warn" data-jump-conflict="${escapeHtml(p.id)}" type="button">${cCount} conflict${cCount === 1 ? '' : 's'}</button>`
                  : ''}
               ${pCount > 0
                  ? `<button class="btn btn-sm btn-warn" data-jump-del="${escapeHtml(p.id)}" type="button">${pCount} deletion${pCount === 1 ? '' : 's'}</button>`
                  : `<button class="btn btn-sm" data-jump-del="${escapeHtml(p.id)}" type="button">0 deletions</button>`}
               ${!isPaused
                  ? `<button class="btn btn-sm" data-scan-pair="${escapeHtml(p.id)}" type="button">Scan</button>`
                  : ''}
               <button class="btn btn-sm" data-toggle-pause="${escapeHtml(p.id)}" type="button">${isPaused ? 'Resume' : 'Pause'}</button>
               <button class="btn btn-sm" data-ask-remove="${escapeHtml(p.id)}" type="button">Remove</button>`}
        </div>
      </div>
    `;
  }).join('');
}

function renderDeletions() {
  const totalPending = appState.pendingDeletions.length;
  const pills = document.getElementById('delFilterPills');

  if (delFilter !== 'all' && !appState.pairs.some((p) => p.id === delFilter)) {
    delFilter = 'all';
  }

  const pairButtons = appState.pairs.map((p) => {
    const cnt = pendingForPair(p.id);
    return `<button class="filter-chip ${delFilter === p.id ? 'active' : ''}" data-del-filter="${escapeHtml(p.id)}" type="button">${escapeHtml(p.name)} (${cnt})</button>`;
  }).join('');
  pills.innerHTML =
    `<button class="filter-chip ${delFilter === 'all' ? 'active' : ''}" data-del-filter="all" type="button">All pairs (${totalPending})</button>` +
    pairButtons;

  const filtered = appState.pendingDeletions.filter((d) => delFilter === 'all' || d.pairId === delFilter);
  document.getElementById('btnKeepFiltered').disabled = filtered.length === 0;
  document.getElementById('btnRecycleFiltered').disabled = filtered.length === 0;

  const list = document.getElementById('delList');
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state">No pending deletions for this filter. Automatic copying continues in the background.</div>';
    return;
  }

  const groups = groupDeletions(filtered);
  list.innerHTML = groups.map((g) => {
    const idsAttr = escapeHtml(JSON.stringify(g.ids));
    const isExpanded = g.isGroup && expandedGroups.has(g.key);
    return `
      <div class="del-card">
        <div class="del-top">
          <div class="del-left">
            <span class="row-ico" aria-hidden="true">
              ${g.isGroup
                ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ink-secondary)" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'
                : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ink-secondary)" stroke-width="1.8"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>'}
            </span>
            <div style="min-width:0">
              <div class="del-name-row">
                <span class="del-name">${escapeHtml(g.title)}</span>
                <span class="pair-chip">${escapeHtml(g.pairName)}</span>
              </div>
              <div class="del-path">${breakablePath(g.pathY)}</div>
              <div class="del-meta">
                <span>${formatBytes(g.size)}</span>
                <span>Removed from X ${formatRelativeTime(g.deletedAt)}</span>
                ${g.isGroup
                  ? `<button class="inspect-btn" data-inspect="${escapeHtml(g.key)}" type="button">${isExpanded ? 'Hide files' : 'Inspect files'}</button>`
                  : ''}
              </div>
            </div>
          </div>

          <div class="del-actions">
            <button class="btn btn-sm btn-keep" data-decide="keep" data-ids='${idsAttr}' type="button">Keep in Y</button>
            <button class="btn btn-sm btn-recycle" data-decide="recycle" data-ids='${idsAttr}' type="button">Move to Recycle Bin</button>
          </div>
        </div>
        ${g.isGroup ? `
          <div class="folder-children ${isExpanded ? 'open' : ''}">
            ${g.children.map((c) => `<div><span>${escapeHtml(c.fileName)}</span><span>${formatBytes(c.size)}</span></div>`).join('')}
          </div>` : ''}
      </div>
    `;
  }).join('');
}

function renderLogs() {
  const pills = document.getElementById('logFilterPills');
  const pairNames = [...new Set([
    ...appState.pairs.map((p) => p.name),
    ...appState.activityLog.map((l) => l.pairName).filter(Boolean)
  ])];

  if (logFilter !== 'all' && !pairNames.includes(logFilter)) {
    logFilter = 'all';
  }

  pills.innerHTML =
    `<button class="filter-chip ${logFilter === 'all' ? 'active' : ''}" data-log-filter="all" type="button">All pairs</button>` +
    pairNames.map((n) =>
      `<button class="filter-chip ${logFilter === n ? 'active' : ''}" data-log-filter="${escapeHtml(n)}" type="button">${escapeHtml(n)}</button>`
    ).join('');

  const rows = appState.activityLog.filter((l) => logFilter === 'all' || l.pairName === logFilter);
  const list = document.getElementById('logList');
  if (!rows.length) {
    list.innerHTML = '<div class="empty-state" style="border:none">No activity recorded yet for this filter.</div>';
    return;
  }

  list.innerHTML = rows.map((r) => `
    <div class="log-row">
      <span class="log-tag ${escapeHtml(r.cls || '')}">${escapeHtml(r.type)}</span>
      <span class="log-path" title="${escapeHtml(r.path)}">${escapeHtml(r.path)}</span>
      <span class="log-pair">${escapeHtml(r.pairName || 'System')}</span>
      <span class="log-time">${formatRelativeTime(r.timestamp)}</span>
    </div>
  `).join('');
}

function renderSettings() {
  const s = appState.settings;
  document.getElementById('setOpenAtLogin').checked = Boolean(s.openAtLogin);
  document.getElementById('setNotifications').checked = Boolean(s.notificationsEnabled);
  const scanSel = document.getElementById('setScanInterval');
  const valStr = String(s.scanIntervalSec || 30);
  if ([...scanSel.options].some((o) => o.value === valStr)) {
    scanSel.value = valStr;
  }
  applyTheme(s.theme);
}

function renderConflicts() {
  const conflicts = appState.pendingConflicts || [];
  const pills = document.getElementById('conflictFilterPills');

  if (conflictFilter !== 'all' && !appState.pairs.some((p) => p.id === conflictFilter)) {
    conflictFilter = 'all';
  }

  const pairButtons = appState.pairs.map((p) => {
    const cnt = conflictsForPair(p.id);
    return `<button class="filter-chip ${conflictFilter === p.id ? 'active' : ''}" data-conflict-filter="${escapeHtml(p.id)}" type="button">${escapeHtml(p.name)} (${cnt})</button>`;
  }).join('');
  pills.innerHTML =
    `<button class="filter-chip ${conflictFilter === 'all' ? 'active' : ''}" data-conflict-filter="all" type="button">All pairs (${conflicts.length})</button>` +
    pairButtons;

  const filtered = conflicts.filter((c) => conflictFilter === 'all' || c.pairId === conflictFilter);
  const list = document.getElementById('conflictList');
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state">No file conflicts. Protected backup copies in Y are safe from silent overwrites.</div>';
    return;
  }

  list.innerHTML = filtered.map((c) => {
    const originLabel = c.origin === 'pending-deletion' ? 'Was pending deletion' : 'Previously kept in Y';
    const xMtime = formatRelativeTime(c.xMtimeMs ? new Date(c.xMtimeMs).toISOString() : null);
    const yMtime = formatRelativeTime(c.yMtimeMs ? new Date(c.yMtimeMs).toISOString() : null);
    return `
      <div class="conflict-card">
        <div class="conflict-head">
          <div style="min-width:0">
            <div class="del-name-row">
              <span class="del-name">${escapeHtml(c.fileName)}</span>
              <span class="pair-chip">${escapeHtml(c.pairName)}</span>
              <span class="state-tag warn">${escapeHtml(originLabel)}</span>
            </div>
            <div class="del-meta">Detected ${formatRelativeTime(c.detectedAt)} · This file is paused until you choose</div>
          </div>
        </div>

        <div class="conflict-compare">
          <div class="conflict-side">
            <span class="conflict-side-label">New in X</span>
            <span class="conflict-side-path" title="${escapeHtml(c.pathX)}">${escapeHtml(c.pathX)}</span>
            <span class="conflict-side-meta">${formatBytes(c.xSize)} · ${escapeHtml(xMtime)}</span>
          </div>
          <div class="conflict-side">
            <span class="conflict-side-label">Protected in Y</span>
            <span class="conflict-side-path" title="${escapeHtml(c.pathY)}">${escapeHtml(c.pathY)}</span>
            <span class="conflict-side-meta">${formatBytes(c.ySize)} · ${escapeHtml(yMtime)}</span>
          </div>
        </div>

        <div class="conflict-actions">
          <div class="conflict-safe-group">
            <button class="btn btn-sm btn-keep" data-conflict-action="keep-both" data-conflict-id="${escapeHtml(c.id)}" type="button" title="Renames the old copy in Y to (kept copy) and copies the new file from X">Keep both</button>
            <button class="btn btn-sm" data-conflict-action="keep-old" data-conflict-id="${escapeHtml(c.id)}" type="button" title="Leaves the old copy in Y untouched and ignores this version in X">Keep old in Y</button>
          </div>
          <button class="btn btn-sm btn-recycle" data-conflict-action="replace" data-conflict-id="${escapeHtml(c.id)}" type="button" title="Moves the old copy in Y to the Windows Recycle Bin first, then copies the new file from X">Replace</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderUpdater() {
  const u = updaterState || {};
  const modeLabel = u.installMode === 'nsis'
    ? 'Installed (auto-updates)'
    : u.installMode === 'portable'
      ? 'Portable build'
      : 'Development build';

  const titleEl = document.getElementById('updateVersionTitle');
  const descEl = document.getElementById('updateStatusDesc');
  const checkBtn = document.getElementById('btnCheckUpdates');
  const applyBtn = document.getElementById('btnApplyUpdate');
  const banner = document.getElementById('updateBanner');
  const bannerText = document.getElementById('updateBannerText');
  const bannerBtn = document.getElementById('btnUpdateBannerAction');

  if (titleEl) {
    titleEl.textContent = `KeepGate v${u.currentVersion || '1.0.0'} · ${modeLabel}`;
  }

  let statusText = u.message;
  if (!statusText) {
    if (u.installMode === 'nsis') {
      statusText = 'Checks GitHub Releases silently on launch and every 6 hours';
    } else if (u.installMode === 'portable') {
      statusText = 'Portable builds notify you when a newer release is available to download';
    } else {
      statusText = 'Checks GitHub Releases for new published versions';
    }
  }
  if (descEl) {
    descEl.textContent = statusText;
  }

  if (checkBtn) {
    checkBtn.disabled = u.state === 'checking' || u.state === 'downloading';
    checkBtn.textContent = u.state === 'checking' ? 'Checking...' : 'Check for updates';
  }

  const canRestart = u.state === 'downloaded';
  const canDownload = u.state === 'available';

  if (applyBtn) {
    if (canRestart) {
      applyBtn.style.display = 'inline-flex';
      applyBtn.textContent = 'Restart & update';
    } else if (canDownload) {
      applyBtn.style.display = 'inline-flex';
      applyBtn.textContent = u.latestVersion ? `Download v${u.latestVersion}` : 'Download update';
    } else {
      applyBtn.style.display = 'none';
    }
  }

  if (banner && bannerText && bannerBtn) {
    if (canRestart) {
      banner.style.display = 'flex';
      bannerText.textContent = u.latestVersion
        ? `KeepGate v${u.latestVersion} has finished downloading and is ready to install.`
        : 'An update has finished downloading and is ready to install.';
      bannerBtn.textContent = 'Restart & update';
    } else if (canDownload) {
      banner.style.display = 'flex';
      bannerText.textContent = u.latestVersion
        ? `KeepGate v${u.latestVersion} is available on GitHub Releases.`
        : 'A newer version of KeepGate is available on GitHub Releases.';
      bannerBtn.textContent = 'Download update';
    } else {
      banner.style.display = 'none';
    }
  }
}

function renderAll() {
  const totalPending = appState.pendingDeletions.length;
  const totalConflicts = (appState.pendingConflicts || []).length;
  document.getElementById('pairCountTab').textContent = String(appState.pairs.length);
  const delBadge = document.getElementById('delCountTab');
  delBadge.textContent = String(totalPending);
  delBadge.classList.toggle('warn', totalPending > 0);

  const conflictBadge = document.getElementById('conflictCountTab');
  conflictBadge.textContent = String(totalConflicts);
  conflictBadge.classList.toggle('warn', totalConflicts > 0);

  const banner = document.getElementById('conflictBanner');
  if (totalConflicts > 0 && activeTab !== 'conflicts') {
    banner.style.display = 'flex';
    document.getElementById('conflictBannerText').textContent = totalConflicts === 1
      ? '1 file conflict paused — a new file in X matches a protected copy in Y.'
      : `${totalConflicts} file conflicts paused — new files in X match protected copies in Y.`;
  } else {
    banner.style.display = 'none';
  }

  renderStatusbar();
  renderPairs();
  renderDeletions();
  renderConflicts();
  renderLogs();
  renderSettings();
  renderUpdater();
}

// Event listeners
document.querySelectorAll('.pivot-btn').forEach((b) => {
  b.addEventListener('click', () => {
    switchTab(b.dataset.tab);
    renderAll();
  });
});

document.getElementById('btnReviewConflicts').addEventListener('click', () => {
  conflictFilter = 'all';
  switchTab('conflicts');
  renderAll();
});

document.getElementById('btnTheme').addEventListener('click', async () => {
  const nextTheme = appState.settings.theme === 'dark' ? 'light' : 'dark';
  appState.settings = await window.keepgate.updateSettings({ theme: nextTheme });
  applyTheme(appState.settings.theme);
});

document.getElementById('btnWinMin').addEventListener('click', () => window.keepgate.windowControl('minimize'));
document.getElementById('btnWinMax').addEventListener('click', () => window.keepgate.windowControl('maximize'));
document.getElementById('btnWinClose').addEventListener('click', () => window.keepgate.windowControl('close'));
document.getElementById('btnQuitApp').addEventListener('click', () => window.keepgate.windowControl('quit'));

document.getElementById('btnScanAll').addEventListener('click', async () => {
  const btn = document.getElementById('btnScanAll');
  btn.disabled = true;
  try {
    await window.keepgate.scanNow('all');
    showToast('Scan complete');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btnBrowseX').addEventListener('click', async () => {
  const chosen = await window.keepgate.pickFolder('Select Source Folder (X)');
  if (!chosen) return;
  document.getElementById('inputX').value = chosen;
  const lbl = document.getElementById('inputLabel');
  if (!lbl.value.trim()) lbl.value = folderBasename(chosen);
  syncFormReady();
});

document.getElementById('btnBrowseY').addEventListener('click', async () => {
  const chosen = await window.keepgate.pickFolder('Select Backup Folder (Y)');
  if (!chosen) return;
  document.getElementById('inputY').value = chosen;
  syncFormReady();
});

document.getElementById('inputX').addEventListener('input', syncFormReady);
document.getElementById('inputY').addEventListener('input', syncFormReady);

document.getElementById('btnCreatePair').addEventListener('click', async () => {
  const x = document.getElementById('inputX').value.trim();
  const y = document.getElementById('inputY').value.trim();
  const name = document.getElementById('inputLabel').value.trim();
  if (!x || !y || validatePathsClient(x, y)) return;

  const btn = document.getElementById('btnCreatePair');
  btn.disabled = true;
  const res = await window.keepgate.createPair({ x, y, name });
  if (!res.ok) {
    const errBox = document.getElementById('validationMsg');
    errBox.textContent = res.error || 'Could not create sync pair.';
    errBox.classList.add('visible');
    btn.disabled = false;
    return;
  }

  document.getElementById('inputX').value = '';
  document.getElementById('inputY').value = '';
  document.getElementById('inputLabel').value = '';
  syncFormReady();
  showToast(`Watching "${res.pair.name}" — auto-copy active`);
});

document.getElementById('pairsList').addEventListener('click', async (e) => {
  const jumpConflict = e.target.closest('[data-jump-conflict]');
  if (jumpConflict) {
    conflictFilter = jumpConflict.dataset.jumpConflict;
    switchTab('conflicts');
    renderAll();
    return;
  }
  const jump = e.target.closest('[data-jump-del]');
  if (jump) {
    delFilter = jump.dataset.jumpDel;
    renderDeletions();
    switchTab('deletions');
    return;
  }
  const scan = e.target.closest('[data-scan-pair]');
  if (scan) {
    await window.keepgate.scanNow(scan.dataset.scanPair);
    showToast('Pair scanned');
    return;
  }
  const pause = e.target.closest('[data-toggle-pause]');
  if (pause) {
    await window.keepgate.togglePause(pause.dataset.togglePause);
    return;
  }
  const askRem = e.target.closest('[data-ask-remove]');
  if (askRem) {
    confirmRemoveId = askRem.dataset.askRemove;
    renderPairs();
    return;
  }
  if (e.target.closest('[data-cancel-remove]')) {
    confirmRemoveId = null;
    renderPairs();
    return;
  }
  const confRem = e.target.closest('[data-confirm-remove]');
  if (confRem) {
    const id = confRem.dataset.confirmRemove;
    confirmRemoveId = null;
    await window.keepgate.removePair(id);
    showToast('Pair removed (backup files left untouched)');
  }
});

document.addEventListener('click', async (e) => {
  const df = e.target.closest('[data-del-filter]');
  if (df) { delFilter = df.dataset.delFilter; renderDeletions(); return; }

  const cf = e.target.closest('[data-conflict-filter]');
  if (cf) { conflictFilter = cf.dataset.conflictFilter; renderConflicts(); return; }

  const cAct = e.target.closest('[data-conflict-action]');
  if (cAct) {
    const id = cAct.dataset.conflictId;
    const resolution = cAct.dataset.conflictAction;
    cAct.disabled = true;
    const res = await window.keepgate.resolveConflict(id, resolution);
    if (!res?.ok) {
      cAct.disabled = false;
      showToast(`Conflict action failed: ${res?.error || 'Unknown error'}`, true);
      return;
    }
    if (resolution === 'keep-both') {
      showToast(res.keptFileName
        ? `Kept both — old copy renamed to ${res.keptFileName}`
        : 'Kept both files');
    } else if (resolution === 'replace') {
      showToast('Old copy moved to Recycle Bin and replaced with new file from X');
    } else {
      showToast('Kept old copy in Y (ignored this version in X)');
    }
    return;
  }

  const lf = e.target.closest('[data-log-filter]');
  if (lf) { logFilter = lf.dataset.logFilter; renderLogs(); return; }

  const insp = e.target.closest('[data-inspect]');
  if (insp) {
    const key = insp.dataset.inspect;
    if (expandedGroups.has(key)) expandedGroups.delete(key);
    else expandedGroups.add(key);
    renderDeletions();
    return;
  }

  const dec = e.target.closest('[data-decide]');
  if (dec) {
    const ids = JSON.parse(dec.dataset.ids || '[]');
    if (!ids.length) return;
    dec.disabled = true;
    if (dec.dataset.decide === 'keep') {
      const res = await window.keepgate.keepDeletions(ids);
      showToast(`Kept ${res.kept} item${res.kept === 1 ? '' : 's'} in Backup Y`);
    } else {
      const res = await window.keepgate.recycleDeletions(ids);
      if (res.errors?.length) {
        const firstErr = res.errors[0]?.error || 'Unknown error';
        showToast(`Moved ${res.recycled} to Recycle Bin (${res.errors.length} failed: ${firstErr})`, true);
      } else {
        showToast(`Moved ${res.recycled} item${res.recycled === 1 ? '' : 's'} to Recycle Bin`);
      }
    }
  }
});

document.getElementById('btnKeepFiltered').addEventListener('click', async () => {
  const res = await window.keepgate.keepAll(delFilter);
  showToast(`Kept ${res.kept} item${res.kept === 1 ? '' : 's'} in Backup Y`);
});

document.getElementById('btnRecycleFiltered').addEventListener('click', async () => {
  const res = await window.keepgate.recycleAll(delFilter);
  if (res.errors?.length) {
    const firstErr = res.errors[0]?.error || 'Unknown error';
    showToast(`Moved ${res.recycled} to Recycle Bin (${res.errors.length} failed: ${firstErr})`, true);
  } else {
    showToast(`Moved ${res.recycled} item${res.recycled === 1 ? '' : 's'} to Recycle Bin`);
  }
});

document.getElementById('setOpenAtLogin').addEventListener('change', async (e) => {
  await window.keepgate.updateSettings({ openAtLogin: e.target.checked });
});

document.getElementById('setNotifications').addEventListener('change', async (e) => {
  await window.keepgate.updateSettings({ notificationsEnabled: e.target.checked });
});

document.getElementById('setScanInterval').addEventListener('change', async (e) => {
  await window.keepgate.updateSettings({ scanIntervalSec: Number(e.target.value) });
  showToast('Scan interval updated');
});

document.getElementById('setThemeSelect').addEventListener('change', async (e) => {
  await window.keepgate.updateSettings({ theme: e.target.value });
});

document.getElementById('btnCheckUpdates').addEventListener('click', async () => {
  updaterState = await window.keepgate.checkForUpdates();
  renderUpdater();
});

async function handleApplyUpdate() {
  const res = await window.keepgate.installUpdate();
  if (!res?.ok) {
    showToast(res?.error || 'Could not start update', true);
  }
}

document.getElementById('btnApplyUpdate').addEventListener('click', handleApplyUpdate);
document.getElementById('btnUpdateBannerAction').addEventListener('click', handleApplyUpdate);

document.getElementById('btnOpenWebsite').addEventListener('click', async () => {
  await window.keepgate.openExternal('https://codeclosed.github.io/keepgate/');
});

document.getElementById('btnOpenReleases').addEventListener('click', async () => {
  await window.keepgate.openExternal('https://github.com/CodeClosed/keepgate/releases');
});

// Keep relative timestamps fresh every 30s
setInterval(() => {
  renderStatusbar();
  if (activeTab === 'pairs') renderPairs();
  if (activeTab === 'activity') renderLogs();
}, 30000);

// Wire Electron IPC updates
window.keepgate.onStateUpdated((next) => {
  appState = next;
  renderAll();
});

window.keepgate.onNavigateDeletions((pairId) => {
  delFilter = pairId || 'all';
  switchTab('deletions');
  renderAll();
});

window.keepgate.onNavigateConflicts((pairId) => {
  conflictFilter = pairId || 'all';
  switchTab('conflicts');
  renderAll();
});

window.keepgate.onNavigateSettings(() => {
  switchTab('settings');
  renderAll();
});

window.keepgate.onUpdaterStatus((next) => {
  updaterState = next;
  renderUpdater();
});

(async () => {
  const [state, uState] = await Promise.all([
    window.keepgate.getState(),
    window.keepgate.getUpdaterStatus()
  ]);
  appState = state;
  if (uState) updaterState = uState;
  renderAll();
})();
