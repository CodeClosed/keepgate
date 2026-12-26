import { escapeHtml, formatBytes, formatRelativeTime, groupDeletions } from './format.js';

let appState = {
  settings: { theme: 'dark' },
  pairs: [],
  pendingDeletions: [],
  pendingConflicts: []
};
let trayFilter = 'all';

function pendingForPair(pairId) {
  return appState.pendingDeletions.filter((d) => d.pairId === pairId).length;
}

function conflictsForPair(pairId) {
  return (appState.pendingConflicts || []).filter((c) => c.pairId === pairId).length;
}

function showTrayError(message) {
  const existing = document.querySelector('.inline-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'inline-toast error';
  toast.style.right = '10px';
  toast.style.left = '10px';
  toast.style.bottom = '52px';
  toast.setAttribute('role', 'alert');
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

function renderTray() {
  document.getElementById('trayRoot').dataset.theme = appState.settings?.theme === 'light' ? 'light' : 'dark';

  const activeCount = appState.pairs.filter((p) => p.status === 'active' || p.status === 'syncing').length;
  const offlineCount = appState.pairs.filter((p) => p.status === 'offline' || p.status === 'backup-offline').length;
  const totalPending = appState.pendingDeletions.length;
  const totalConflicts = (appState.pendingConflicts || []).length;
  const totalAlerts = totalPending + totalConflicts;

  const badge = document.getElementById('trayStateBadge');
  if (totalConflicts > 0) {
    badge.className = 'state-tag warn';
    badge.textContent = `${totalConflicts} conflict${totalConflicts === 1 ? '' : 's'}`;
  } else if (offlineCount > 0) {
    badge.className = 'state-tag warn';
    badge.textContent = `${offlineCount} offline`;
  } else if (totalPending > 0) {
    badge.className = 'state-tag warn';
    badge.textContent = `${totalPending} waiting`;
  } else {
    badge.className = 'state-tag';
    badge.textContent = 'Auto-copy on';
  }

  document.getElementById('trayStatusLine').textContent =
    `${activeCount} syncing` + (offlineCount ? ` · ${offlineCount} offline` : '');

  if (trayFilter !== 'all' && !appState.pairs.some((p) => p.id === trayFilter)) {
    trayFilter = 'all';
  }

  const pills = document.getElementById('trayFilterPills');
  pills.innerHTML =
    `<button class="filter-chip ${trayFilter === 'all' ? 'active' : ''}" style="padding:3px 9px;font-size:11px" data-tray-filter="all" type="button">All (${totalAlerts})</button>` +
    appState.pairs.map((p) => {
      const cnt = pendingForPair(p.id) + conflictsForPair(p.id);
      return `<button class="filter-chip ${trayFilter === p.id ? 'active' : ''}" style="padding:3px 9px;font-size:11px" data-tray-filter="${escapeHtml(p.id)}" type="button">${escapeHtml(p.name)} (${cnt})</button>`;
    }).join('');

  const filteredConflicts = (appState.pendingConflicts || []).filter(
    (c) => trayFilter === 'all' || c.pairId === trayFilter
  );
  const filteredDeletions = appState.pendingDeletions.filter(
    (d) => trayFilter === 'all' || d.pairId === trayFilter
  );
  const groups = groupDeletions(filteredDeletions);
  const box = document.getElementById('trayDelItems');

  const cardsHtml = [];
  for (const c of filteredConflicts) {
    cardsHtml.push(`
      <div class="tray-conflict-box">
        <div>
          <div class="del-name-row" style="gap:6px">
            <span class="del-name" style="font-size:12.5px">${escapeHtml(c.fileName)}</span>
            <span class="state-tag warn" style="font-size:10px;padding:0 5px">Conflict</span>
          </div>
          <div class="del-meta" style="font-size:11.5px;margin-top:2px">${escapeHtml(c.pairName)} · X ${formatBytes(c.xSize)} vs Y ${formatBytes(c.ySize)}</div>
        </div>
        <div class="tray-conflict-btns">
          <button class="btn btn-sm btn-keep" data-conflict-action="keep-both" data-conflict-id="${escapeHtml(c.id)}" type="button">Keep both</button>
          <button class="btn btn-sm" data-conflict-action="keep-old" data-conflict-id="${escapeHtml(c.id)}" type="button">Keep old</button>
          <button class="btn btn-sm btn-recycle" data-conflict-action="replace" data-conflict-id="${escapeHtml(c.id)}" type="button">Replace</button>
        </div>
      </div>
    `);
  }
  for (const g of groups) {
    const idsAttr = escapeHtml(JSON.stringify(g.ids));
    cardsHtml.push(`
      <div class="tray-del-box">
        <div>
          <div class="del-name" style="font-size:12.5px">${escapeHtml(g.title)}</div>
          <div class="del-meta" style="font-size:11.5px;margin-top:2px">${escapeHtml(g.pairName)} · ${formatBytes(g.size)} · ${formatRelativeTime(g.deletedAt)}</div>
        </div>
        <div class="tray-del-btns">
          <button class="btn btn-sm btn-keep" data-decide="keep" data-ids='${idsAttr}' type="button">Keep in Y</button>
          <button class="btn btn-sm btn-recycle" data-decide="recycle" data-ids='${idsAttr}' type="button">Recycle Bin</button>
        </div>
      </div>
    `);
  }

  if (!cardsHtml.length) {
    box.innerHTML = '<div class="tray-del-box" style="text-align:center;color:var(--ink-secondary);font-size:12px">No pending deletions or conflicts. Backups are up to date.</div>';
  } else {
    const moreCount = cardsHtml.length - 3;
    const moreTarget = filteredConflicts.length > 0 ? 'conflicts' : 'deletions';
    box.innerHTML = cardsHtml.slice(0, 3).join('') + (moreCount > 0
      ? `<button class="btn btn-sm" id="btnTrayMore" data-more-target="${moreTarget}" type="button">Review ${moreCount} more in KeepGate →</button>`
      : '');
  }

  const mini = document.getElementById('trayPairsMini');
  mini.innerHTML = appState.pairs.slice(0, 4).map((p) => {
    const isOff = p.status === 'offline' || p.status === 'backup-offline';
    const isPaused = p.status === 'paused';
    const dotCls = isOff ? 'warn' : isPaused ? 'paused' : 'ok';
    const lbl = isOff ? 'Offline' : isPaused ? 'Paused' : 'Syncing';
    return `
      <div class="tray-pair-mini">
        <span><strong>${escapeHtml(p.name)}</strong></span>
        <span style="display:inline-flex;align-items:center;gap:6px">
          <span>${lbl}</span>
          <span class="status-dot ${dotCls}" style="margin-top:0"></span>
        </span>
      </div>
    `;
  }).join('');
}

document.addEventListener('click', async (e) => {
  const tf = e.target.closest('[data-tray-filter]');
  if (tf) {
    trayFilter = tf.dataset.trayFilter;
    renderTray();
    return;
  }
  const cAct = e.target.closest('[data-conflict-action]');
  if (cAct) {
    const id = cAct.dataset.conflictId;
    const resolution = cAct.dataset.conflictAction;
    cAct.disabled = true;
    try {
      const res = await window.keepgate.resolveConflict(id, resolution);
      if (!res?.ok) {
        cAct.disabled = false;
        showTrayError(`Failed: ${res?.error || 'Could not resolve conflict'}`);
      }
    } catch (err) {
      cAct.disabled = false;
      showTrayError(`Failed: ${err?.message || err}`);
    }
    return;
  }
  const dec = e.target.closest('[data-decide]');
  if (dec) {
    const ids = JSON.parse(dec.dataset.ids || '[]');
    if (!ids.length) return;
    dec.disabled = true;
    try {
      if (dec.dataset.decide === 'keep') {
        await window.keepgate.keepDeletions(ids);
      } else {
        const res = await window.keepgate.recycleDeletions(ids);
        if (res?.errors?.length) {
          dec.disabled = false;
          const firstErr = res.errors[0]?.error || 'Could not move to Recycle Bin';
          const badge = document.getElementById('trayStateBadge');
          badge.className = 'state-tag warn';
          badge.textContent = 'Recycle failed';
          showTrayError(`Failed: ${firstErr}`);
        }
      }
    } catch (err) {
      dec.disabled = false;
      showTrayError(`Failed: ${err?.message || err}`);
    }
    return;
  }
  if (e.target.id === 'btnTrayMore') {
    if (e.target.dataset.moreTarget === 'conflicts') {
      window.keepgate.openConflicts(trayFilter);
    } else {
      window.keepgate.openDeletions(trayFilter);
    }
  }
});

document.getElementById('btnTrayScan').addEventListener('click', async () => {
  const btn = document.getElementById('btnTrayScan');
  btn.disabled = true;
  try {
    await window.keepgate.scanNow('all');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btnTrayOpen').addEventListener('click', () => {
  window.keepgate.windowControl('openMain');
});

window.keepgate.onStateUpdated((next) => {
  appState = next;
  renderTray();
});

(async () => {
  appState = await window.keepgate.getState();
  renderTray();
})();
