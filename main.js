// Lathe - Electron main process: window, menus, file dialogs and file access for the renderer.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
let isDirty = false;
let forceClose = false;
const pendingOpen = []; // files passed on launch / via Finder before the window is ready
let rendererReady = false;

const AUDIO_EXT = ['wav', 'wave', 'bwf', 'aif', 'aiff', 'aifc', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'opus'];
const MONTAGE_EXT = ['lathemon'];
const isMac = process.platform === 'darwin';

// ---------- recent files ----------
const recentPath = () => path.join(app.getPath('userData'), 'recent.json');
function loadRecent() { try { return JSON.parse(fs.readFileSync(recentPath(), 'utf8')).filter(p => typeof p === 'string'); } catch (e) { return []; } }
function addRecent(p) {
  const list = [p, ...loadRecent().filter(q => q !== p)].slice(0, 15);
  try { fs.mkdirSync(path.dirname(recentPath()), { recursive: true }); fs.writeFileSync(recentPath(), JSON.stringify(list)); } catch (e) { }
  if (isMac) app.addRecentDocument(p);
  buildMenu();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 980, minWidth: 1180, minHeight: 720,
    backgroundColor: '#090a0d', title: 'Lathe', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-start-loading', () => { rendererReady = false; });

  win.on('close', (e) => {
    if (!isDirty || forceClose) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Save All', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Some files have unsaved changes.', detail: 'Save them before quitting Lathe?'
    });
    if (choice === 2) { e.preventDefault(); return; }
    if (choice === 0) { e.preventDefault(); send('save-all-then-close'); }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  buildMenu();
}

function send(cmd, arg) { if (win) win.webContents.send('menu', cmd, arg); }
const item = (label, cmd, accelerator, extra) => Object.assign({ label, click: () => send(cmd) }, accelerator ? { accelerator } : {}, extra || {});
const noKey = { registerAccelerator: false }; // shown in the menu, handled by the page (so typing in fields still works)

function buildMenu() {
  const recent = loadRecent();
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        item('Open…', 'open', 'CmdOrCtrl+O'),
        { label: 'Open Recent', submenu: recent.length ? [...recent.map(p => ({ label: p, click: () => openPaths([p]) })), { type: 'separator' }, { label: 'Clear Menu', click: () => { try { fs.writeFileSync(recentPath(), '[]'); } catch (e) { } if (isMac) app.clearRecentDocuments(); buildMenu(); } }] : [{ label: 'No recent files', enabled: false }] },
        { type: 'separator' },
        item('New Audio File…', 'new-audio', 'CmdOrCtrl+N'),
        item('New Audio Montage', 'new-montage', 'CmdOrCtrl+Shift+N'),
        item('New File from Selection', 'selection-to-new', 'CmdOrCtrl+Alt+N'),
        item('Record…', 'record', 'CmdOrCtrl+Shift+R'),
        { type: 'separator' },
        item('Save', 'save', 'CmdOrCtrl+S'),
        item('Save As…', 'save-as', 'CmdOrCtrl+Shift+S'),
        item('Save All', 'save-all', 'CmdOrCtrl+Alt+S'),
        item('Revert to Saved', 'revert'),
        { type: 'separator' },
        item('Render…', 'render', 'CmdOrCtrl+R'),
        item('Batch Processor…', 'batch', 'CmdOrCtrl+Shift+B'),
        item('Export Cue Sheet…', 'export-cue'),
        { type: 'separator' },
        item('Close Tab', 'close-tab', 'CmdOrCtrl+W'),
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }])
      ]
    },
    {
      label: 'Edit',
      submenu: [
        item('Undo', 'undo', 'CmdOrCtrl+Z'),
        item('Redo', 'redo', 'CmdOrCtrl+Shift+Z'),
        { type: 'separator' },
        item('Cut', 'cut', 'CmdOrCtrl+X', noKey), item('Copy', 'copy', 'CmdOrCtrl+C', noKey), item('Paste', 'paste', 'CmdOrCtrl+V', noKey),
        item('Paste Mix (Overwrite + Blend)', 'paste-mix', 'CmdOrCtrl+Shift+V'),
        item('Delete', 'delete', 'Backspace', noKey),
        item('Crop to Selection', 'crop', 'CmdOrCtrl+T'),
        item('Silence Selection', 'silence', 'CmdOrCtrl+Shift+Backspace'),
        item('Insert Silence…', 'insert-silence'),
        { type: 'separator' },
        item('Select All', 'select-all', 'CmdOrCtrl+A', noKey),
        item('Deselect', 'deselect', 'Escape', noKey),
        item('Select Between Markers', 'select-markers', 'CmdOrCtrl+Shift+A'),
        item('Snap to Zero Crossings', 'toggle-snap', null, { type: 'checkbox', checked: true })
      ]
    },
    {
      label: 'Process',
      submenu: [
        item('Gain…', 'proc:gain', 'CmdOrCtrl+G'),
        item('Normalize Level…', 'proc:normalize', 'CmdOrCtrl+Shift+L'),
        item('Loudness Normalize…', 'proc:loudness'),
        item('Fade In', 'proc:fadein', 'CmdOrCtrl+Alt+I'),
        item('Fade Out', 'proc:fadeout', 'CmdOrCtrl+Alt+O'),
        item('Level Envelope…', 'proc:envelope'),
        { type: 'separator' },
        item('Remove DC Offset', 'proc:dc'),
        item('Invert Phase', 'proc:invert'),
        item('Reverse', 'proc:reverse'),
        item('Swap Channels', 'proc:swap'),
        item('Convert Channels…', 'proc:channels'),
        { type: 'separator' },
        item('Time Stretch…', 'proc:stretch'),
        item('Pitch Shift…', 'proc:pitch'),
        item('Resample…', 'proc:resample'),
        { type: 'separator' },
        item('Error Correction (De-click / De-clip)…', 'proc:repair'),
        item('Noise Reduction…', 'proc:denoise'),
        item('Hum Removal…', 'proc:hum'),
        item('Trim Silence…', 'proc:trim'),
        { type: 'separator' },
        item('Apply Master Section to File…', 'proc:master')
      ]
    },
    {
      label: 'Analysis',
      submenu: [
        item('Global Analysis…', 'analysis', 'CmdOrCtrl+Shift+G'),
        item('Detect Errors…', 'detect-errors'),
        item('Loudness Report', 'loudness-report')
      ]
    },
    {
      label: 'Markers',
      submenu: [
        item('Add Marker', 'marker:generic', 'M', noKey),
        item('Add CD Track Start', 'marker:cdstart', 'Shift+M', noKey),
        item('Add Region from Selection', 'marker:region', 'CmdOrCtrl+M'),
        item('Add Loop from Selection', 'marker:loop', 'CmdOrCtrl+L'),
        { type: 'separator' },
        item('Previous Marker', 'marker:prev', 'Alt+Left', noKey),
        item('Next Marker', 'marker:next', 'Alt+Right', noKey),
        item('Delete All Markers', 'marker:clear'),
        item('Generate CD Markers from Silence…', 'marker:auto')
      ]
    },
    {
      label: 'Transport',
      submenu: [
        item('Play / Stop', 'toggle-play', 'Space', noKey),
        item('Play Selection', 'play-selection', 'Shift+Space', noKey),
        item('Loop', 'toggle-loop', 'L', noKey),
        item('Go to Start', 'home', 'Home', noKey),
        item('Go to End', 'end', 'End', noKey),
        { type: 'separator' },
        item('Smart Bypass (loudness-matched)', 'smart-bypass', 'B', noKey),
        item('Reference Track A/B', 'reference-ab', 'R', noKey),
        item('Load Reference Track…', 'reference-load')
      ]
    },
    {
      label: 'View',
      submenu: [
        item('Waveform', 'view:wave', '1', noKey),
        item('Spectrum (spectral editing)', 'view:spec', '2', noKey),
        item('Waveform + Spectrum', 'view:both', '3', noKey),
        { type: 'separator' },
        item('Zoom In', 'zoom-in', 'CmdOrCtrl+=', noKey),
        item('Zoom Out', 'zoom-out', 'CmdOrCtrl+-', noKey),
        item('Zoom to Fit', 'zoom-fit', 'CmdOrCtrl+0', noKey),
        item('Zoom to Selection', 'zoom-sel', 'CmdOrCtrl+Shift+E'),
        { type: 'separator' },
        item('Show / Hide Master Section', 'toggle-master', 'F2'),
        item('Show / Hide Meters', 'toggle-meters', 'F3'),
        item('Show / Hide Markers List', 'toggle-markers', 'F4'),
        { type: 'separator' },
        { role: 'toggleDevTools' }, { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [item('Keyboard Shortcuts', 'help-keys'), item('About Lathe', 'about')] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- opening files ----------
function readForRenderer(p) {
  const ext = path.extname(p).slice(1).toLowerCase();
  const kind = MONTAGE_EXT.includes(ext) ? 'montage' : 'audio';
  const data = kind === 'montage' ? fs.readFileSync(p, 'utf8') : new Uint8Array(fs.readFileSync(p));
  return { path: p, name: path.basename(p), kind, data };
}
function openPaths(paths) {
  if (!win || !rendererReady) { pendingOpen.push(...paths); return; }
  const files = [];
  for (const p of paths) {
    try { files.push(readForRenderer(p)); addRecent(p); }
    catch (err) { dialog.showErrorBox('Could not open file', p + '\n' + String(err)); }
  }
  if (files.length) win.webContents.send('open-files', files);
}

ipcMain.on('renderer-ready', () => {
  rendererReady = true;
  if (pendingOpen.length) openPaths(pendingOpen.splice(0));
});

ipcMain.handle('open-dialog', async (_e, opts) => {
  const o = opts || {};
  const filters = o.kind === 'montage' ? [{ name: 'Lathe montage', extensions: MONTAGE_EXT }]
    : o.kind === 'audio' ? [{ name: 'Audio files', extensions: AUDIO_EXT }]
      : [{ name: 'Audio files and montages', extensions: [...AUDIO_EXT, ...MONTAGE_EXT] }, { name: 'All files', extensions: ['*'] }];
  const props = ['openFile']; if (o.multi !== false) props.push('multiSelections');
  if (o.folders) props.push('openDirectory');
  const res = await dialog.showOpenDialog(win, { title: o.title || 'Open', properties: props, filters });
  if (res.canceled) return [];
  const out = [];
  for (const p of res.filePaths) {
    try {
      if (fs.statSync(p).isDirectory()) {
        for (const f of fs.readdirSync(p).sort()) if (AUDIO_EXT.includes(path.extname(f).slice(1).toLowerCase())) out.push(readForRenderer(path.join(p, f)));
      } else { out.push(readForRenderer(p)); if (o.recent !== false) addRecent(p); }
    } catch (err) { dialog.showErrorBox('Could not open file', p + '\n' + String(err)); }
  }
  return out;
});

// read a file by path (montage relinking, batch lists); returns null if missing
ipcMain.handle('read-path', async (_e, p) => {
  try { if (!fs.existsSync(p)) return null; return readForRenderer(p); } catch (e) { return null; }
});
ipcMain.handle('exists', async (_e, p) => { try { return fs.existsSync(p); } catch (e) { return false; } });

ipcMain.handle('save-dialog', async (_e, { defaultPath, filters, title }) => {
  const res = await dialog.showSaveDialog(win, { title, defaultPath, filters });
  if (res.canceled || !res.filePath) return null;
  return res.filePath;
});
ipcMain.handle('write-path', async (_e, { path: target, data, text }) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text != null ? text : Buffer.from(data));
  addRecent(target);
  return target;
});
ipcMain.handle('choose-folder', async (_e, { title }) => {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});
ipcMain.handle('write-in-folder', async (_e, { folder, name, data, text, overwrite }) => {
  const safe = String(name).replace(/[\\/:*?"<>|]+/g, '-');
  let target = path.join(folder, safe);
  const ext = path.extname(safe), base = safe.slice(0, safe.length - ext.length);
  let n = 2;
  if (!overwrite) while (fs.existsSync(target)) target = path.join(folder, `${base} ${n++}${ext}`);
  fs.writeFileSync(target, text != null ? text : Buffer.from(data));
  return target;
});
ipcMain.handle('confirm', async (_e, { message, detail, buttons }) => {
  const b = buttons || ['OK', 'Cancel'];
  const r = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: b, defaultId: 0, cancelId: b.length - 1 });
  return r.response;
});
ipcMain.handle('ask-mic', async () => {
  if (isMac && systemPreferences.askForMediaAccess) { try { return await systemPreferences.askForMediaAccess('microphone'); } catch (e) { return false; } }
  return true;
});
ipcMain.on('open-mic-settings', () => {
  if (isMac) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  else shell.openExternal('ms-settings:privacy-microphone');
});
ipcMain.on('set-dirty', (_e, dirty) => { isDirty = !!dirty; if (win && isMac) win.setDocumentEdited(isDirty); });
ipcMain.on('set-title', (_e, { title, file }) => { if (!win) return; win.setTitle(title); if (isMac) win.setRepresentedFilename(file || ''); });
ipcMain.on('close-now', () => { forceClose = true; if (win) win.close(); });
// text fields: the Edit menu items are handled by the page, which asks for these when a text field has focus
ipcMain.on('text-edit', (_e, what) => { if (win && ['cut', 'copy', 'paste', 'selectAll', 'undo', 'redo'].includes(what)) win.webContents[what](); });
ipcMain.on('reveal', (_e, p) => { shell.showItemInFolder(p); });
ipcMain.on('set-snap', (_e, on) => { const m = Menu.getApplicationMenu(); const it = m && m.items.find(i => i.label === 'Edit'); if (it) { const s = it.submenu.items.find(i => i.label === 'Snap to Zero Crossings'); if (s) s.checked = !!on; } });

// ---------- lifecycle ----------
app.on('open-file', (e, p) => { e.preventDefault(); openPaths([p]); }); // macOS: Finder double-click / drop on Dock icon

const argFiles = process.argv.slice(1).filter(a => !a.startsWith('-') && /\.(wav|wave|bwf|aif|aiff|aifc|mp3|flac|ogg|m4a|lathemon)$/i.test(a));
if (argFiles.length) pendingOpen.push(...argFiles);

app.whenReady().then(() => {
  // only the microphone (for Record) is allowed
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { app.quit(); });
