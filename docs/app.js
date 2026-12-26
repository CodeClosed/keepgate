(() => {
  const THEME_KEY = 'keepgate-site-theme';
  const root = document.documentElement;
  const themeBtn = document.getElementById('btnTheme');
  const themeLabel = document.getElementById('themeLabel');
  const themeIcon = document.getElementById('themeIcon');

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    root.dataset.theme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = next === 'light' ? '#f3f3f3' : '#202020';
    if (themeLabel) themeLabel.textContent = next === 'dark' ? 'Light' : 'Dark';
    if (themeBtn) {
      themeBtn.setAttribute('aria-label', next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    }
    if (themeIcon) {
      themeIcon.innerHTML = next === 'dark'
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    }
  }

  let initialTheme = 'dark';
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') initialTheme = saved;
  } catch {
    // ignore storage restrictions
  }
  applyTheme(initialTheme);

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        // ignore storage restrictions
      }
    });
  }

  // Interactive Deletion & Conflict Gate Console
  const state = {
    activeTab: 'deletion',
    deletion: 'pending', // 'pending' | 'kept' | 'recycled'
    conflict: 'pending', // 'pending' | 'keep-both' | 'keep-old' | 'replace'
    disconnected: false,
    logLine: 'Backup Y untouched · Auto-copy active · Recycle Bin safety net always on'
  };

  const tabBtns = document.querySelectorAll('[data-console-tab]');
  const panelDel = document.getElementById('panelDeletion');
  const panelConflict = document.getElementById('panelConflict');
  const delBadge = document.getElementById('demoDelBadge');
  const conflictBadge = document.getElementById('demoConflictBadge');
  const pairStatus = document.getElementById('demoPairStatus');
  const offlineBanner = document.getElementById('offlineBanner');
  const delItemCard = document.getElementById('delItemCard');
  const delResolvedCard = document.getElementById('delResolvedCard');
  const delResolvedTag = document.getElementById('delResolvedTag');
  const delResolvedText = document.getElementById('delResolvedText');
  const conflictItemCard = document.getElementById('conflictItemCard');
  const conflictResolvedCard = document.getElementById('conflictResolvedCard');
  const conflictResolvedTag = document.getElementById('conflictResolvedTag');
  const conflictResolvedText = document.getElementById('conflictResolvedText');
  const statusDot = document.getElementById('demoStatusDot');
  const logLineEl = document.getElementById('demoLogLine');
  const btnDisconnect = document.getElementById('btnToggleDisconnect');
  const btnReset = document.getElementById('btnResetDemo');

  const actionButtons = [
    document.getElementById('btnDemoKeep'),
    document.getElementById('btnDemoRecycle'),
    document.getElementById('btnDemoKeepBoth'),
    document.getElementById('btnDemoKeepOld'),
    document.getElementById('btnDemoReplace')
  ].filter(Boolean);

  function renderConsole() {
    tabBtns.forEach((btn) => {
      const isActive = btn.dataset.consoleTab === state.activeTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    panelDel.classList.toggle('active', state.activeTab === 'deletion');
    panelConflict.classList.toggle('active', state.activeTab === 'conflict');

    const delCount = state.deletion === 'pending' ? 1 : 0;
    const conflictCount = state.conflict === 'pending' ? 1 : 0;

    delBadge.textContent = String(delCount);
    delBadge.classList.toggle('warn', delCount > 0);
    conflictBadge.textContent = String(conflictCount);
    conflictBadge.classList.toggle('warn', conflictCount > 0);

    offlineBanner.hidden = !state.disconnected;
    actionButtons.forEach((btn) => {
      btn.disabled = state.disconnected;
    });

    if (state.disconnected) {
      pairStatus.className = 'state-tag warn';
      pairStatus.textContent = 'Z:\\ offline · Paused';
      statusDot.className = 'status-dot warn';
      btnDisconnect.textContent = 'Reconnect Z:';
      btnDisconnect.setAttribute('aria-pressed', 'true');
    } else if (conflictCount > 0) {
      pairStatus.className = 'state-tag warn';
      pairStatus.textContent = '1 conflict paused';
      statusDot.className = 'status-dot ok';
      btnDisconnect.textContent = 'Simulate Z: disconnect';
      btnDisconnect.setAttribute('aria-pressed', 'false');
    } else {
      pairStatus.className = 'state-tag';
      pairStatus.textContent = 'Watching WorkDrive';
      statusDot.className = 'status-dot ok';
      btnDisconnect.textContent = 'Simulate Z: disconnect';
      btnDisconnect.setAttribute('aria-pressed', 'false');
    }

    if (state.deletion === 'pending') {
      delItemCard.hidden = false;
      delResolvedCard.hidden = true;
    } else {
      delItemCard.hidden = true;
      delResolvedCard.hidden = false;
      if (state.deletion === 'kept') {
        delResolvedTag.className = 'state-tag';
        delResolvedTag.textContent = 'Kept in Y';
        delResolvedText.textContent = 'Q4_Budget.xlsx stays protected in D:\\Backups\\WorkDrive\\Finance. KeepGate will not ask again.';
      } else {
        delResolvedTag.className = 'state-tag bin';
        delResolvedTag.textContent = 'Recycled';
        delResolvedText.textContent = 'Q4_Budget.xlsx moved to the Windows Recycle Bin — never permanently deleted.';
      }
    }

    if (state.conflict === 'pending') {
      conflictItemCard.hidden = false;
      conflictResolvedCard.hidden = true;
    } else {
      conflictItemCard.hidden = true;
      conflictResolvedCard.hidden = false;
      if (state.conflict === 'keep-both') {
        conflictResolvedTag.className = 'state-tag';
        conflictResolvedTag.textContent = 'Kept both';
        conflictResolvedText.textContent = 'Old copy renamed to Proposal (kept copy).docx; new Proposal.docx copied from X.';
      } else if (state.conflict === 'keep-old') {
        conflictResolvedTag.className = 'state-tag';
        conflictResolvedTag.textContent = 'Kept old';
        conflictResolvedText.textContent = 'Protected 62 KB copy in Y left untouched; this version from X ignored.';
      } else {
        conflictResolvedTag.className = 'state-tag bin';
        conflictResolvedTag.textContent = 'Replaced safely';
        conflictResolvedText.textContent = 'Old 62 KB copy moved to Recycle Bin first, then new 84 KB Proposal.docx copied from X.';
      }
    }

    logLineEl.textContent = state.logLine;
    btnReset.hidden = state.deletion === 'pending' && state.conflict === 'pending' && !state.disconnected;
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.consoleTab;
      renderConsole();
    });
  });

  document.querySelectorAll('[data-switch-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.switchTab;
      renderConsole();
    });
  });

  document.getElementById('btnDemoKeep').addEventListener('click', () => {
    state.deletion = 'kept';
    state.logLine = 'Activity: Kept Q4_Budget.xlsx in Backup Y · Future scans remember this choice';
    renderConsole();
  });

  document.getElementById('btnDemoRecycle').addEventListener('click', () => {
    state.deletion = 'recycled';
    state.logLine = 'Activity: Approved deletion — Q4_Budget.xlsx moved to Windows Recycle Bin';
    renderConsole();
  });

  document.getElementById('btnDemoKeepBoth').addEventListener('click', () => {
    state.conflict = 'keep-both';
    state.logLine = 'Activity: Kept both — renamed old copy to Proposal (kept copy).docx and synced new file';
    renderConsole();
  });

  document.getElementById('btnDemoKeepOld').addEventListener('click', () => {
    state.conflict = 'keep-old';
    state.logLine = 'Activity: Kept protected Proposal.docx in Y · Ignored matching file in X';
    renderConsole();
  });

  document.getElementById('btnDemoReplace').addEventListener('click', () => {
    state.conflict = 'replace';
    state.logLine = 'Activity: Recycled old Proposal.docx first, then copied new version from X';
    renderConsole();
  });

  btnDisconnect.addEventListener('click', () => {
    state.disconnected = !state.disconnected;
    state.logLine = state.disconnected
      ? 'Guard: Drive Z:\\ is unavailable — paused pair cleanly with 0 false deletions'
      : 'Guard: Drive Z:\\ reconnected — resumed watching WorkDrive';
    renderConsole();
  });

  btnReset.addEventListener('click', () => {
    state.deletion = 'pending';
    state.conflict = 'pending';
    state.disconnected = false;
    state.activeTab = 'deletion';
    state.logLine = 'Backup Y untouched · Auto-copy active · Recycle Bin safety net always on';
    renderConsole();
  });

  renderConsole();

  // Lazily hydrate latest GitHub Release links & version (silent static fallback)
  async function hydrateLatestRelease() {
    try {
      const res = await fetch('https://api.github.com/repos/CodeClosed/keepgate/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!res.ok) return;
      const data = await res.json();
      const tag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : '';
      if (!tag) return;

      const heroVer = document.getElementById('heroVersion');
      const releaseVer = document.getElementById('releaseVersionText');
      if (heroVer) heroVer.textContent = tag;
      if (releaseVer) releaseVer.textContent = tag;

      const assets = Array.isArray(data.assets) ? data.assets : [];
      const setup = assets.find((a) => a?.name === 'KeepGate-Setup.exe');
      const portable = assets.find((a) => a?.name === 'KeepGate-Portable.exe');

      if (setup?.browser_download_url) {
        ['btnDownloadInstaller', 'dlRowInstaller'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.href = setup.browser_download_url;
        });
      }
      if (portable?.browser_download_url) {
        ['btnDownloadPortable', 'dlRowPortable'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.href = portable.browser_download_url;
        });
      }
      if (typeof data?.html_url === 'string' && data.html_url.startsWith('https://github.com/CodeClosed/keepgate/')) {
        const notes = document.getElementById('dlRowReleaseNotes');
        if (notes) notes.href = data.html_url;
      }
    } catch {
      // Static links already point to /releases/latest/download/...
    }
  }

  hydrateLatestRelease();
})();
