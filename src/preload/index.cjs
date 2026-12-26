const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('keepgate', {
  getState: () => ipcRenderer.invoke('state:get'),
  onStateUpdated: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('state:updated', handler);
    return () => ipcRenderer.removeListener('state:updated', handler);
  },
  onNavigateDeletions: (callback) => {
    const handler = (_event, pairId) => callback(pairId);
    ipcRenderer.on('ui:navigateDeletions', handler);
    return () => ipcRenderer.removeListener('ui:navigateDeletions', handler);
  },
  onNavigateConflicts: (callback) => {
    const handler = (_event, pairId) => callback(pairId);
    ipcRenderer.on('ui:navigateConflicts', handler);
    return () => ipcRenderer.removeListener('ui:navigateConflicts', handler);
  },
  pickFolder: (title) => ipcRenderer.invoke('dialog:pickFolder', title),
  createPair: (payload) => ipcRenderer.invoke('pair:create', payload),
  togglePause: (pairId) => ipcRenderer.invoke('pair:togglePause', pairId),
  scanNow: (pairId) => ipcRenderer.invoke('pair:scanNow', pairId),
  removePair: (pairId) => ipcRenderer.invoke('pair:remove', pairId),
  openFolder: (folderPath) => ipcRenderer.invoke('pair:openFolder', folderPath),
  keepDeletions: (ids) => ipcRenderer.invoke('deletion:keep', ids),
  recycleDeletions: (ids) => ipcRenderer.invoke('deletion:recycle', ids),
  keepAll: (pairIdOrAll) => ipcRenderer.invoke('deletion:keepAll', pairIdOrAll),
  recycleAll: (pairIdOrAll) => ipcRenderer.invoke('deletion:recycleAll', pairIdOrAll),
  resolveConflict: (conflictId, resolution) => ipcRenderer.invoke('conflict:resolve', { conflictId, resolution }),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  windowControl: (action) => ipcRenderer.invoke('window:control', action),
  openDeletions: (pairId) => ipcRenderer.invoke('window:openDeletions', pairId),
  openConflicts: (pairId) => ipcRenderer.invoke('window:openConflicts', pairId),
  getUpdaterStatus: () => ipcRenderer.invoke('updater:getStatus'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  onUpdaterStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('updater:status', handler);
    return () => ipcRenderer.removeListener('updater:status', handler);
  },
  onNavigateSettings: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('ui:navigateSettings', handler);
    return () => ipcRenderer.removeListener('ui:navigateSettings', handler);
  }
});
