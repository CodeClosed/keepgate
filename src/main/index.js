import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  dialog,
  shell,
  screen,
  Notification,
  nativeImage
} from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import updaterPkg from 'electron-updater';
import { StateStore } from './store.js';
import { SyncEngine } from './sync-engine.js';
import { createSafeTrashFn } from './recycle.js';
import { validatePairPaths, folderBasename, resolveLoginExecutablePath } from './path-utils.js';
import { createUpdaterController, isAllowedExternalUrl } from './updater.js';

const { autoUpdater } = updaterPkg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');
const ASSETS_DIR = path.join(APP_ROOT, 'assets');
const PRELOAD_PATH = path.join(APP_ROOT, 'src', 'preload', 'index.cjs');
const MAIN_HTML = path.join(APP_ROOT, 'src', 'renderer', 'index.html');
const TRAY_HTML = path.join(APP_ROOT, 'src', 'renderer', 'tray.html');

const APP_ICON_ICO = path.join(ASSETS_DIR, 'icon.ico');
const TRAY_OK_PNG = path.join(ASSETS_DIR, 'tray-ok.png');
const TRAY_PENDING_PNG = path.join(ASSETS_DIR, 'tray-pending.png');

app.setAppUserModelId('com.keepgate.app');

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
}

let store = null;
let engine = null;
let updaterController = null;
let mainWindow = null;
let trayWindow = null;
let tray = null;
let trayOkImage = null;
let trayPendingImage = null;
let isQuitting = false;
let currentTrayHasPending = null;
let lastNotificationTarget = { kind: 'deletion', pairId: 'all' };

function getThemeBg() {
  return store?.getSettings().theme === 'light' ? '#f3f3f3' : '#202020';
}

function sendStateToWindows(snapshot) {
  const state = snapshot || store.getPublicState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', state);
  }
  if (trayWindow && !trayWindow.isDestroyed()) {
    trayWindow.webContents.send('state:updated', state);
  }
  updateTrayPresentation(state);
}

function updateTrayPresentation(state) {
  if (!tray) return;
  const pendingCount = state.pendingDeletions.length;
  const conflictCount = (state.pendingConflicts || []).length;
  const activeCount = state.pairs.filter((p) => p.status === 'active' || p.status === 'syncing').length;
  const offlineCount = state.pairs.filter((p) => p.status === 'offline' || p.status === 'backup-offline').length;

  const hasPending = pendingCount > 0 || conflictCount > 0;
  if (hasPending !== currentTrayHasPending) {
    currentTrayHasPending = hasPending;
    const img = hasPending ? trayPendingImage : trayOkImage;
    if (img && !img.isEmpty()) {
      tray.setImage(img);
    }
  }

  const parts = [`${activeCount} pair${activeCount === 1 ? '' : 's'} syncing`];
  if (offlineCount > 0) parts.push(`${offlineCount} offline`);
  if (conflictCount > 0) {
    parts.push(`${conflictCount} conflict${conflictCount === 1 ? '' : 's'}`);
  }
  if (pendingCount > 0) {
    parts.push(`${pendingCount} deletion${pendingCount === 1 ? '' : 's'} waiting`);
  }
  tray.setToolTip(`KeepGate — ${parts.join(' · ')}`);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 860,
    height: 680,
    minWidth: 640,
    minHeight: 520,
    frame: false,
    backgroundColor: getThemeBg(),
    icon: APP_ICON_ICO,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(MAIN_HTML);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showMainWindow({ navigateDeletionsPairId = null, navigateConflictsPairId = null, navigateSettings = false } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();

  if (navigateDeletionsPairId !== null) {
    const sendNav = () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ui:navigateDeletions', navigateDeletionsPairId);
      }
    };
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', sendNav);
    } else {
      sendNav();
    }
  } else if (navigateConflictsPairId !== null) {
    const sendNav = () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ui:navigateConflicts', navigateConflictsPairId);
      }
    };
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', sendNav);
    } else {
      sendNav();
    }
  } else if (navigateSettings) {
    const sendNav = () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ui:navigateSettings');
      }
    };
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', sendNav);
    } else {
      sendNav();
    }
  }
}

function createTrayWindow() {
  trayWindow = new BrowserWindow({
    width: 372,
    height: 470,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: getThemeBg(),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  trayWindow.loadFile(TRAY_HTML);

  trayWindow.on('blur', () => {
    if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) {
      trayWindow.hide();
    }
  });

  trayWindow.on('closed', () => {
    trayWindow = null;
  });
}

function toggleTrayPopover() {
  if (!trayWindow || trayWindow.isDestroyed()) {
    createTrayWindow();
  }
  if (trayWindow.isVisible()) {
    trayWindow.hide();
    return;
  }

  const winBounds = trayWindow.getBounds();
  const trayBounds = tray ? tray.getBounds() : { x: 0, y: 0, width: 0, height: 0 };
  const anchorPoint = (trayBounds.width > 0 && trayBounds.height > 0)
    ? { x: trayBounds.x + Math.round(trayBounds.width / 2), y: trayBounds.y + Math.round(trayBounds.height / 2) }
    : screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(anchorPoint);
  const work = display.workArea;

  let x = Math.round(anchorPoint.x - winBounds.width / 2);
  let y = Math.round(trayBounds.y - winBounds.height - 8);

  // If taskbar is on top, place popover below tray icon
  if (trayBounds.y < work.y) {
    y = work.y + 8;
  } else if (y + winBounds.height > work.y + work.height) {
    y = work.y + work.height - winBounds.height - 8;
  }
  if (y < work.y + 8) {
    y = work.y + 8;
  }

  x = Math.max(work.x + 8, Math.min(x, work.x + work.width - winBounds.width - 8));

  trayWindow.setPosition(x, y, false);
  trayWindow.webContents.send('state:updated', store.getPublicState());
  trayWindow.show();
  trayWindow.focus();
}

function buildTrayContextMenu() {
  const settings = store.getSettings();
  return Menu.buildFromTemplate([
    {
      label: 'Open KeepGate',
      click: () => showMainWindow()
    },
    {
      label: 'Scan All Pairs Now',
      click: () => {
        engine.scanAll().catch((err) => console.error('Manual scan failed:', err));
      }
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: Boolean(settings.openAtLogin),
      click: (menuItem) => {
        const openAtLogin = Boolean(menuItem.checked);
        store.updateSettings({ openAtLogin });
        applyLoginItemSetting(openAtLogin);
      }
    },
    {
      label: 'Check for Updates',
      click: () => {
        showMainWindow({ navigateSettings: true });
        updaterController?.checkForUpdates({ silent: false }).catch(() => {});
      }
    },
    { type: 'separator' },
    {
      label: 'Quit KeepGate',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
}

function createTray() {
  trayOkImage = nativeImage.createFromPath(TRAY_OK_PNG);
  trayPendingImage = nativeImage.createFromPath(TRAY_PENDING_PNG);

  tray = new Tray(trayOkImage);
  tray.setToolTip('KeepGate — Starting...');

  tray.on('click', () => {
    toggleTrayPopover();
  });

  tray.on('double-click', () => {
    if (trayWindow && !trayWindow.isDestroyed()) trayWindow.hide();
    showMainWindow();
  });

  tray.on('right-click', () => {
    if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) {
      trayWindow.hide();
    }
    tray.popUpContextMenu(buildTrayContextMenu());
  });

  tray.on('balloon-click', () => {
    if (lastNotificationTarget.kind === 'conflict') {
      showMainWindow({ navigateConflictsPairId: lastNotificationTarget.pairId || 'all' });
    } else {
      showMainWindow({ navigateDeletionsPairId: lastNotificationTarget.pairId || 'all' });
    }
  });
}

function ensureStartMenuShortcut() {
  try {
    if (!app.isPackaged) return;
    const exePath = resolveLoginExecutablePath(process.env, process.execPath);
    const shortcutPath = path.join(
      app.getPath('appData'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'KeepGate.lnk'
    );
    shell.writeShortcutLink(shortcutPath, 'replace', {
      target: exePath,
      cwd: path.dirname(exePath),
      appUserModelId: 'com.keepgate.app',
      description: 'KeepGate — Guarded Folder Sync',
      icon: exePath,
      iconIndex: 0
    });
  } catch (err) {
    console.error('Failed to write Start Menu shortcut:', err);
  }
}

function showTrayBalloonFallback(title, body) {
  if (!tray || tray.isDestroyed()) return;
  try {
    tray.displayBalloon({
      icon: trayPendingImage || APP_ICON_ICO,
      title,
      content: body,
      noSound: false,
      respectQuietTime: false
    });
  } catch (err) {
    console.error('Tray balloon fallback failed:', err);
  }
}

function applyLoginItemSetting(openAtLogin) {
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: Boolean(openAtLogin),
        path: resolveLoginExecutablePath(process.env, process.execPath)
      });
    }
  } catch (err) {
    console.error('Failed to update login item setting:', err);
  }
}

function registerIpcHandlers() {
  ipcMain.handle('state:get', () => store.getPublicState());

  ipcMain.handle('dialog:pickFolder', async (event, title) => {
    const parent = BrowserWindow.fromWebContents(event.sender) || mainWindow || undefined;
    const result = await dialog.showOpenDialog(parent, {
      title: typeof title === 'string' && title ? title : 'Select folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths.length) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('pair:create', async (_event, payload) => {
    const { x, y, name } = payload || {};
    const validation = validatePairPaths(x, y);
    if (!validation.valid) {
      return { ok: false, error: validation.error };
    }
    const label = (typeof name === 'string' && name.trim())
      ? name.trim()
      : folderBasename(validation.x);

    const pair = await engine.addPair({
      name: label,
      x: validation.x,
      y: validation.y
    });
    return { ok: true, pair };
  });

  ipcMain.handle('pair:togglePause', async (_event, pairId) => {
    const pair = await engine.togglePause(pairId);
    return { ok: Boolean(pair), pair };
  });

  ipcMain.handle('pair:scanNow', async (_event, pairId) => {
    if (pairId === 'all' || !pairId) {
      await engine.scanAll();
    } else {
      await engine.scanPair(pairId);
    }
    return { ok: true };
  });

  ipcMain.handle('pair:remove', async (_event, pairId) => {
    const removed = await engine.removePair(pairId);
    return { ok: Boolean(removed) };
  });

  ipcMain.handle('pair:openFolder', async (_event, folderPath) => {
    if (typeof folderPath !== 'string' || !folderPath) return { ok: false };
    const err = await shell.openPath(folderPath);
    return { ok: !err, error: err || null };
  });

  ipcMain.handle('deletion:keep', async (_event, ids) => {
    const arr = Array.isArray(ids) ? ids : [ids];
    return engine.keepDeletionsByIds(arr);
  });

  ipcMain.handle('deletion:recycle', async (_event, ids) => {
    const arr = Array.isArray(ids) ? ids : [ids];
    return engine.approveDeletionsByIds(arr);
  });

  ipcMain.handle('deletion:keepAll', async (_event, pairIdOrAll) => {
    return engine.keepAll(pairIdOrAll || 'all');
  });

  ipcMain.handle('deletion:recycleAll', async (_event, pairIdOrAll) => {
    return engine.approveAll(pairIdOrAll || 'all');
  });

  ipcMain.handle('conflict:resolve', async (_event, { conflictId, resolution }) => {
    return engine.resolveConflict(conflictId, resolution);
  });

  ipcMain.handle('settings:update', async (_event, patch) => {
    const next = store.updateSettings(patch || {});
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'scanIntervalSec')) {
      engine.updateScanInterval();
    }
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'openAtLogin')) {
      applyLoginItemSetting(next.openAtLogin);
    }
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'theme')) {
      const bg = getThemeBg();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(bg);
      if (trayWindow && !trayWindow.isDestroyed()) trayWindow.setBackgroundColor(bg);
    }
    return next;
  });

  ipcMain.handle('window:control', (event, action) => {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    switch (action) {
      case 'minimize':
        senderWin?.minimize();
        break;
      case 'maximize':
        if (senderWin?.isMaximized()) senderWin.unmaximize();
        else senderWin?.maximize();
        break;
      case 'close':
        senderWin?.hide();
        break;
      case 'openMain':
        if (trayWindow && !trayWindow.isDestroyed()) trayWindow.hide();
        showMainWindow();
        break;
      case 'quit':
        isQuitting = true;
        app.quit();
        break;
      default:
        break;
    }
    return { ok: true };
  });

  ipcMain.handle('window:openDeletions', (_event, pairId) => {
    if (trayWindow && !trayWindow.isDestroyed()) trayWindow.hide();
    showMainWindow({ navigateDeletionsPairId: pairId || 'all' });
    return { ok: true };
  });

  ipcMain.handle('window:openConflicts', (_event, pairId) => {
    if (trayWindow && !trayWindow.isDestroyed()) trayWindow.hide();
    showMainWindow({ navigateConflictsPairId: pairId || 'all' });
    return { ok: true };
  });

  ipcMain.handle('updater:getStatus', () => updaterController.getStatus());

  ipcMain.handle('updater:check', async () => {
    return updaterController.checkForUpdates({ silent: false });
  });

  ipcMain.handle('updater:install', async () => {
    return updaterController.installOrDownload();
  });

  ipcMain.handle('shell:openExternal', async (_event, rawUrl) => {
    if (!isAllowedExternalUrl(rawUrl)) {
      return { ok: false, error: 'URL not allowed.' };
    }
    await shell.openExternal(rawUrl);
    return { ok: true };
  });
}

function sendWindowsNotification({ title, body, pairId, kind = 'deletion' }) {
  lastNotificationTarget = { kind, pairId: pairId || 'all' };

  if (kind === 'conflict' && mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.flashFrame(true);
    } catch {
      // ignore
    }
  }

  if (!Notification.isSupported()) {
    showTrayBalloonFallback(title, body);
    return;
  }

  const note = new Notification({
    title,
    body,
    icon: APP_ICON_ICO
  });
  note.on('click', () => {
    if (kind === 'conflict') {
      showMainWindow({ navigateConflictsPairId: pairId || 'all' });
    } else {
      showMainWindow({ navigateDeletionsPairId: pairId || 'all' });
    }
  });
  note.on('failed', () => {
    showTrayBalloonFallback(title, body);
  });
  try {
    note.show();
  } catch {
    showTrayBalloonFallback(title, body);
  }
}

app.on('second-instance', () => {
  showMainWindow();
});

app.on('before-quit', async () => {
  isQuitting = true;
  updaterController?.stop();
  engine?.stop();
  if (store) {
    await store.flush().catch(() => {});
  }
});

app.on('window-all-closed', () => {
  // Stay running in system tray on Windows
});

if (singleInstance) {
  app.whenReady().then(async () => {
    store = new StateStore(app.getPath('userData'));
    await store.load();

    engine = new SyncEngine(store, {
      trashFn: createSafeTrashFn({
        nativeTrashFn: async (targetPath) => {
          await shell.trashItem(path.resolve(targetPath));
        }
      }),
      notifyFn: sendWindowsNotification
    });

    updaterController = createUpdaterController({
      app,
      updater: autoUpdater,
      openExternalFn: (url) => shell.openExternal(url),
      onStatusChange: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater:status', status);
        }
      },
      onBeforeQuitForUpdate: () => {
        isQuitting = true;
      }
    });

    store.onChange((snapshot) => sendStateToWindows(snapshot));

    ensureStartMenuShortcut();
    registerIpcHandlers();
    createMainWindow();
    createTrayWindow();
    createTray();
    updateTrayPresentation(store.getPublicState());

    const settings = store.getSettings();
    applyLoginItemSetting(settings.openAtLogin);

    engine.start();
    updaterController.startSchedule();
  });
}
