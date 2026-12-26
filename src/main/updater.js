const DEFAULT_OWNER = 'CodeClosed';
const DEFAULT_REPO = 'keepgate';
const INITIAL_CHECK_DELAY_MS = 15 * 1000;
const RECURRING_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const ALLOWED_EXTERNAL_PREFIXES = [
  'https://github.com/CodeClosed/keepgate',
  'https://codeclosed.github.io/keepgate'
];

function parseSemverParts(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const [coreRaw, preRaw] = cleaned.split('-', 2);
  const core = coreRaw
    .split('.')
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
  while (core.length < 3) core.push(0);
  const pre = preRaw ? preRaw.split('.').filter(Boolean) : [];
  return { core, pre };
}

export function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);

  const maxCore = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < maxCore; i++) {
    const va = pa.core[i] ?? 0;
    const vb = pb.core[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }

  const aPre = pa.pre;
  const bPre = pb.pre;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const maxPre = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxPre; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const sa = aPre[i];
    const sb = bPre[i];
    const aNum = /^\d+$/.test(sa);
    const bNum = /^\d+$/.test(sb);
    if (aNum && bNum) {
      const na = Number(sa);
      const nb = Number(sb);
      if (na > nb) return 1;
      if (na < nb) return -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (sa !== sb) {
      return sa > sb ? 1 : -1;
    }
  }
  return 0;
}

export function detectInstallMode({ isPackaged, env = process.env } = {}) {
  if (!isPackaged) return 'dev';
  if (env && env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  return 'nsis';
}

export function parseGitHubRelease(data, fallbackRepoUrl = `https://github.com/${DEFAULT_OWNER}/${DEFAULT_REPO}/releases/latest`) {
  if (!data || typeof data !== 'object') return null;
  const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
  const version = tagName.replace(/^v/i, '');
  const releaseUrl = (typeof data.html_url === 'string' && data.html_url.trim())
    ? data.html_url.trim()
    : fallbackRepoUrl;
  const assets = Array.isArray(data.assets) ? data.assets : [];

  let installerUrl = null;
  let portableUrl = null;
  for (const asset of assets) {
    const name = typeof asset?.name === 'string' ? asset.name : '';
    const url = typeof asset?.browser_download_url === 'string' ? asset.browser_download_url.trim() : '';
    if (!url) continue;
    if (name === 'KeepGate-Setup.exe' || (!installerUrl && /setup.*\.exe$/i.test(name))) {
      installerUrl = url;
    } else if (name === 'KeepGate-Portable.exe' || (!portableUrl && /portable.*\.exe$/i.test(name))) {
      portableUrl = url;
    }
  }

  return {
    version,
    tagName,
    releaseUrl,
    installerUrl,
    portableUrl,
    publishedAt: typeof data.published_at === 'string' ? data.published_at : null
  };
}

export function isAllowedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const normalized = parsed.href;
  return ALLOWED_EXTERNAL_PREFIXES.some((prefix) => (
    normalized === prefix ||
    normalized.startsWith(`${prefix}/`) ||
    normalized.startsWith(`${prefix}?`) ||
    normalized.startsWith(`${prefix}#`)
  ));
}

function summarizeError(err) {
  const raw = err?.message ? String(err.message) : String(err || 'Update check failed');
  if (/404|not found/i.test(raw)) return 'No published release found yet.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch/i.test(raw)) {
    return 'Could not reach GitHub Releases right now.';
  }
  return raw.length > 140 ? `${raw.slice(0, 137)}...` : raw;
}

export function createUpdaterController({
  app,
  updater = null,
  fetchFn = globalThis.fetch,
  openExternalFn = async () => {},
  onStatusChange = () => {},
  onBeforeQuitForUpdate = () => {},
  repoOwner = DEFAULT_OWNER,
  repoName = DEFAULT_REPO,
  env = process.env
}) {
  const currentVersion = app.getVersion();
  const installMode = detectInstallMode({ isPackaged: app.isPackaged, env });
  const defaultReleaseUrl = `https://github.com/${repoOwner}/${repoName}/releases/latest`;
  const apiLatestUrl = `https://api.github.com/repos/${repoOwner}/${repoName}/releases/latest`;

  let status = {
    state: 'idle',
    currentVersion,
    installMode,
    latestVersion: null,
    progress: null,
    downloadUrl: null,
    releaseUrl: defaultReleaseUrl,
    message: '',
    checkedAt: null
  };

  let inFlight = false;
  let silentCheck = false;
  let initialTimer = null;
  let recurringTimer = null;
  let nsisBound = false;

  function emit(patch) {
    status = { ...status, ...patch };
    onStatusChange({ ...status });
    return { ...status };
  }

  function bindNsisUpdater() {
    if (nsisBound || !updater) return;
    nsisBound = true;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;

    updater.on('checking-for-update', () => {
      emit({
        state: 'checking',
        progress: null,
        message: 'Checking GitHub Releases...'
      });
    });

    updater.on('update-available', (info) => {
      const nextVersion = info?.version ? String(info.version).replace(/^v/i, '') : null;
      emit({
        state: 'downloading',
        latestVersion: nextVersion,
        progress: 0,
        downloadUrl: null,
        message: nextVersion
          ? `Downloading KeepGate v${nextVersion}...`
          : 'Downloading update...',
        checkedAt: new Date().toISOString()
      });
    });

    updater.on('update-not-available', (info) => {
      const checkedVersion = info?.version ? String(info.version).replace(/^v/i, '') : currentVersion;
      emit({
        state: 'up-to-date',
        latestVersion: checkedVersion,
        progress: null,
        message: "You're up to date",
        checkedAt: new Date().toISOString()
      });
    });

    updater.on('download-progress', (progress) => {
      const pct = Number.isFinite(progress?.percent)
        ? Math.max(0, Math.min(100, Math.round(progress.percent)))
        : null;
      emit({
        state: 'downloading',
        progress: pct,
        message: status.latestVersion
          ? `Downloading KeepGate v${status.latestVersion}${pct !== null ? ` (${pct}%)` : '...'}`
          : `Downloading update${pct !== null ? ` (${pct}%)` : '...'}`
      });
    });

    updater.on('update-downloaded', (info) => {
      const nextVersion = info?.version ? String(info.version).replace(/^v/i, '') : status.latestVersion;
      emit({
        state: 'downloaded',
        latestVersion: nextVersion,
        progress: 100,
        message: nextVersion
          ? `KeepGate v${nextVersion} is ready to install`
          : 'Update is ready to install',
        checkedAt: new Date().toISOString()
      });
    });

    updater.on('error', (err) => {
      if (silentCheck) {
        emit({
          state: 'idle',
          progress: null,
          message: '',
          checkedAt: new Date().toISOString()
        });
        return;
      }
      emit({
        state: 'error',
        progress: null,
        message: summarizeError(err),
        checkedAt: new Date().toISOString()
      });
    });
  }

  async function checkViaGitHubApi({ silent }) {
    emit({
      state: 'checking',
      progress: null,
      message: 'Checking GitHub Releases...'
    });

    try {
      const res = await fetchFn(apiLatestUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `KeepGate/${currentVersion}`
        }
      });

      if (res.status === 404) {
        if (silent) {
          return emit({
            state: 'idle',
            message: '',
            checkedAt: new Date().toISOString()
          });
        }
        return emit({
          state: 'error',
          message: 'No published release found yet.',
          checkedAt: new Date().toISOString()
        });
      }

      if (!res.ok) {
        throw new Error(`GitHub returned HTTP ${res.status}`);
      }

      const json = await res.json();
      const rel = parseGitHubRelease(json, defaultReleaseUrl);
      if (!rel || !rel.version) {
        throw new Error('Could not parse latest release version.');
      }

      if (compareSemver(rel.version, currentVersion) > 0) {
        const chosenUrl = installMode === 'portable'
          ? (rel.portableUrl || rel.releaseUrl)
          : (rel.installerUrl || rel.releaseUrl);
        return emit({
          state: 'available',
          latestVersion: rel.version,
          downloadUrl: chosenUrl,
          releaseUrl: rel.releaseUrl,
          progress: null,
          message: `KeepGate v${rel.version} is available`,
          checkedAt: new Date().toISOString()
        });
      }

      return emit({
        state: 'up-to-date',
        latestVersion: rel.version,
        downloadUrl: null,
        releaseUrl: rel.releaseUrl,
        progress: null,
        message: "You're up to date",
        checkedAt: new Date().toISOString()
      });
    } catch (err) {
      if (silent) {
        return emit({
          state: 'idle',
          progress: null,
          message: '',
          checkedAt: new Date().toISOString()
        });
      }
      return emit({
        state: 'error',
        progress: null,
        message: summarizeError(err),
        checkedAt: new Date().toISOString()
      });
    }
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (inFlight || status.state === 'downloading') {
      return { ...status };
    }
    inFlight = true;
    silentCheck = Boolean(silent);

    try {
      if (installMode === 'nsis' && updater) {
        bindNsisUpdater();
        emit({
          state: 'checking',
          progress: null,
          message: 'Checking GitHub Releases...'
        });
        try {
          await updater.checkForUpdates();
        } catch (err) {
          if (silent) {
            emit({
              state: 'idle',
              progress: null,
              message: '',
              checkedAt: new Date().toISOString()
            });
          } else {
            emit({
              state: 'error',
              progress: null,
              message: summarizeError(err),
              checkedAt: new Date().toISOString()
            });
          }
        }
        return { ...status };
      }

      return await checkViaGitHubApi({ silent: Boolean(silent) });
    } finally {
      inFlight = false;
      silentCheck = false;
    }
  }

  async function installOrDownload() {
    if (installMode === 'nsis' && updater && status.state === 'downloaded') {
      onBeforeQuitForUpdate();
      updater.quitAndInstall(false, true);
      return { ok: true, action: 'install' };
    }
    const targetUrl = status.downloadUrl || status.releaseUrl || defaultReleaseUrl;
    if (isAllowedExternalUrl(targetUrl)) {
      await openExternalFn(targetUrl);
      return { ok: true, action: 'open-url', url: targetUrl };
    }
    return { ok: false, error: 'Refused to open untrusted update URL.' };
  }

  function startSchedule() {
    if (!app.isPackaged) return;
    stop();
    initialTimer = setTimeout(() => {
      initialTimer = null;
      checkForUpdates({ silent: true }).catch(() => {});
    }, INITIAL_CHECK_DELAY_MS);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();

    recurringTimer = setInterval(() => {
      checkForUpdates({ silent: true }).catch(() => {});
    }, RECURRING_CHECK_INTERVAL_MS);
    if (typeof recurringTimer.unref === 'function') recurringTimer.unref();
  }

  function stop() {
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (recurringTimer) {
      clearInterval(recurringTimer);
      recurringTimer = null;
    }
  }

  if (installMode === 'nsis' && updater) {
    bindNsisUpdater();
  }

  return {
    getStatus: () => ({ ...status }),
    checkForUpdates,
    installOrDownload,
    startSchedule,
    stop
  };
}
