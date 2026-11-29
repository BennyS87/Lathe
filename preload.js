// Lathe - preload bridge (a small, safe API for the renderer)
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('latheNative', {
  platform: process.platform,
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts || {}),
  readPath: (p) => ipcRenderer.invoke('read-path', p),
  exists: (p) => ipcRenderer.invoke('exists', p),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  writePath: (opts) => ipcRenderer.invoke('write-path', opts),
  chooseFolder: (opts) => ipcRenderer.invoke('choose-folder', opts || {}),
  writeInFolder: (opts) => ipcRenderer.invoke('write-in-folder', opts),
  confirm: (opts) => ipcRenderer.invoke('confirm', opts),
  askMic: () => ipcRenderer.invoke('ask-mic'),
  openMicSettings: () => ipcRenderer.send('open-mic-settings'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch (e) { return ''; } },
  setDirty: (d) => ipcRenderer.send('set-dirty', d),
  setTitle: (title, file) => ipcRenderer.send('set-title', { title, file }),
  setSnap: (on) => ipcRenderer.send('set-snap', on),
  textEdit: (what) => ipcRenderer.send('text-edit', what),
  closeNow: () => ipcRenderer.send('close-now'),
  reveal: (p) => ipcRenderer.send('reveal', p),
  ready: () => ipcRenderer.send('renderer-ready'),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd, arg) => cb(cmd, arg)),
  onOpenFiles: (cb) => ipcRenderer.on('open-files', (_e, files) => cb(files))
});
