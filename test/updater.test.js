import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  compareSemver,
  detectInstallMode,
  parseGitHubRelease,
  isAllowedExternalUrl,
  createUpdaterController
} from '../src/main/updater.js';

test('compareSemver orders versions numerically and handles prereleases', () => {
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(compareSemver('1.2.0', '1.10.0'), -1);
  assert.equal(compareSemver('v2.0.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0-beta.1'), 1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareSemver('v1.0.0', '1.0.0'), 0);
});

test('detectInstallMode distinguishes dev, portable, and nsis builds', () => {
  assert.equal(detectInstallMode({ isPackaged: false, env: {} }), 'dev');
  assert.equal(detectInstallMode({ isPackaged: false, env: { PORTABLE_EXECUTABLE_FILE: 'C:\\KeepGate.exe' } }), 'dev');
  assert.equal(detectInstallMode({ isPackaged: true, env: { PORTABLE_EXECUTABLE_FILE: 'C:\\KeepGate-Portable.exe' } }), 'portable');
  assert.equal(detectInstallMode({ isPackaged: true, env: {} }), 'nsis');
});

test('parseGitHubRelease extracts installer and portable URLs cleanly', () => {
  const parsed = parseGitHubRelease({
    tag_name: 'v1.2.0',
    html_url: 'https://github.com/CodeClosed/keepgate/releases/tag/v1.2.0',
    published_at: '2026-12-27T00:00:00Z',
    assets: [
      {
        name: 'KeepGate-Setup.exe',
        browser_download_url: 'https://github.com/CodeClosed/keepgate/releases/download/v1.2.0/KeepGate-Setup.exe'
      },
      {
        name: 'KeepGate-Portable.exe',
        browser_download_url: 'https://github.com/CodeClosed/keepgate/releases/download/v1.2.0/KeepGate-Portable.exe'
      }
    ]
  });

  assert.equal(parsed.version, '1.2.0');
  assert.equal(parsed.tagName, 'v1.2.0');
  assert.equal(parsed.installerUrl, 'https://github.com/CodeClosed/keepgate/releases/download/v1.2.0/KeepGate-Setup.exe');
  assert.equal(parsed.portableUrl, 'https://github.com/CodeClosed/keepgate/releases/download/v1.2.0/KeepGate-Portable.exe');

  const missingAssets = parseGitHubRelease({ tag_name: 'v1.0.1' }, 'https://github.com/CodeClosed/keepgate/releases/latest');
  assert.equal(missingAssets.version, '1.0.1');
  assert.equal(missingAssets.installerUrl, null);
  assert.equal(missingAssets.portableUrl, null);
  assert.equal(missingAssets.releaseUrl, 'https://github.com/CodeClosed/keepgate/releases/latest');
});

test('isAllowedExternalUrl allows only CodeClosed/keepgate HTTPS URLs', () => {
  assert.equal(isAllowedExternalUrl('https://github.com/CodeClosed/keepgate'), true);
  assert.equal(isAllowedExternalUrl('https://github.com/CodeClosed/keepgate/releases/latest/download/KeepGate-Setup.exe'), true);
  assert.equal(isAllowedExternalUrl('https://codeclosed.github.io/keepgate/'), true);
  assert.equal(isAllowedExternalUrl('https://codeclosed.github.io/keepgate/#smartscreen'), true);

  assert.equal(isAllowedExternalUrl('https://evil.example.com/CodeClosed/keepgate'), false);
  assert.equal(isAllowedExternalUrl('https://github.com/CodeClosed/keepgate-evil'), false);
  assert.equal(isAllowedExternalUrl('http://github.com/CodeClosed/keepgate'), false);
  assert.equal(isAllowedExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
});

test('portable updater detects newer release, up-to-date, and silent vs manual errors', async () => {
  const opened = [];
  const statuses = [];
  let mode = 'newer';

  const ctrl = createUpdaterController({
    app: { isPackaged: true, getVersion: () => '1.0.0' },
    env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\KeepGate-Portable.exe' },
    fetchFn: async () => {
      if (mode === 'error') throw new Error('network failed');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: mode === 'newer' ? 'v1.3.0' : 'v1.0.0',
          html_url: 'https://github.com/CodeClosed/keepgate/releases/tag/v1.3.0',
          assets: [
            {
              name: 'KeepGate-Setup.exe',
              browser_download_url: 'https://github.com/CodeClosed/keepgate/releases/download/v1.3.0/KeepGate-Setup.exe'
            },
            {
              name: 'KeepGate-Portable.exe',
              browser_download_url: 'https://github.com/CodeClosed/keepgate/releases/download/v1.3.0/KeepGate-Portable.exe'
            }
          ]
        })
      };
    },
    openExternalFn: async (url) => opened.push(url),
    onStatusChange: (s) => statuses.push(s)
  });

  const avail = await ctrl.checkForUpdates({ silent: false });
  assert.equal(avail.installMode, 'portable');
  assert.equal(avail.state, 'available');
  assert.equal(avail.latestVersion, '1.3.0');
  assert.equal(avail.downloadUrl, 'https://github.com/CodeClosed/keepgate/releases/download/v1.3.0/KeepGate-Portable.exe');

  const openRes = await ctrl.installOrDownload();
  assert.equal(openRes.ok, true);
  assert.deepEqual(opened, ['https://github.com/CodeClosed/keepgate/releases/download/v1.3.0/KeepGate-Portable.exe']);

  mode = 'same';
  const same = await ctrl.checkForUpdates({ silent: false });
  assert.equal(same.state, 'up-to-date');

  mode = 'error';
  const silentErr = await ctrl.checkForUpdates({ silent: true });
  assert.equal(silentErr.state, 'idle');
  assert.equal(silentErr.message, '');

  const manualErr = await ctrl.checkForUpdates({ silent: false });
  assert.equal(manualErr.state, 'error');
  assert.match(manualErr.message, /GitHub Releases/i);
  assert.ok(statuses.length >= 4);
});

test('nsis updater tracks lifecycle and sets quitting flag before quitAndInstall', async () => {
  class MockAutoUpdater extends EventEmitter {
    constructor() {
      super();
      this.autoDownload = false;
      this.autoInstallOnAppQuit = false;
      this.allowPrerelease = true;
      this.calls = [];
    }
    async checkForUpdates() {
      this.calls.push('checkForUpdates');
      this.emit('update-available', { version: '1.1.0' });
      this.emit('download-progress', { percent: 48.6 });
      this.emit('update-downloaded', { version: '1.1.0' });
    }
    quitAndInstall(isSilent, isForceRunAfter) {
      this.calls.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
    }
  }

  const fakeUpdater = new MockAutoUpdater();
  const seenStates = [];
  const callOrder = [];

  const ctrl = createUpdaterController({
    app: { isPackaged: true, getVersion: () => '1.0.0' },
    env: {},
    updater: fakeUpdater,
    onStatusChange: (s) => seenStates.push({ state: s.state, progress: s.progress }),
    onBeforeQuitForUpdate: () => callOrder.push('beforeQuit')
  });

  fakeUpdater.quitAndInstall = (isSilent, isForceRunAfter) => {
    callOrder.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
  };

  assert.equal(fakeUpdater.autoDownload, true);
  assert.equal(fakeUpdater.autoInstallOnAppQuit, true);
  assert.equal(fakeUpdater.allowPrerelease, false);

  const result = await ctrl.checkForUpdates({ silent: false });
  assert.equal(result.state, 'downloaded');
  assert.equal(result.latestVersion, '1.1.0');
  assert.equal(result.progress, 100);
  assert.ok(seenStates.some((s) => s.state === 'checking'));
  assert.ok(seenStates.some((s) => s.state === 'downloading' && s.progress === 49));
  assert.ok(seenStates.some((s) => s.state === 'downloaded'));

  const installRes = await ctrl.installOrDownload();
  assert.equal(installRes.ok, true);
  assert.deepEqual(callOrder, ['beforeQuit', 'quitAndInstall:false:true']);
});
