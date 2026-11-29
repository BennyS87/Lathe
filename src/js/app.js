// Lathe - the application: tabs of audio files and montages, commands (menus and keys), editing and
// processing, markers, analysis, error correction, rendering, files, and the tool windows.
(function () {
  const SP = window.Lathe, el = SP.el, D = () => SP.DSP, J = (op, args, prog, lane) => SP.Jobs.run(op, args, prog, lane);
  const N = window.latheNative || null;
  const $ = (s) => document.querySelector(s);

  const app = {
    docs: [], montages: [], tabs: [], active: null, snap: true, clipboard: null, tool: 'select',
    engine: new SP.Engine(), master: SP.Master.load(), errors: [], toolTab: { audio: 'markers', montage: 'clip' }
  };
  SP.app = app;
  // the effect cards fall back to these when no hooks are given
  app.commit = (label) => app.masterChanged(label || 'Effect');
  app.touch = () => app.masterChanged(null);

  // ---------------- lookups ----------------
  app.docById = (id) => app.docs.find(d => d.id === id) || null;
  app.monById = (id) => app.montages.find(m => m.id === id) || null;
  app.activeDoc = () => app.active && app.active.kind === 'audio' ? app.docById(app.active.id) : null;
  app.activeMon = () => app.active && app.active.kind === 'montage' ? app.monById(app.active.id) : null;
  app.activeItem = () => app.activeDoc() || app.activeMon();
  app.activeKey = () => { const it = app.activeItem(); return it ? it.id + ':' + it.v : null; };
  const isDirty = (it) => it.kind === 'montage' ? it.v !== it.savedV && (it.clips.length || it.path) : it.dirty;

  // ---------------- status / busy ----------------
  let statusT = null;
  app.status = (msg) => { const s = $('#statusMsg'); s.textContent = msg || ''; s.classList.add('flash'); clearTimeout(statusT); statusT = setTimeout(() => s.classList.remove('flash'), 600); };
  app.busy = (msg, progress) => {
    const b = $('#busy');
    if (msg == null) { b.classList.remove('on'); return; }
    b.classList.add('on'); b.querySelector('.bl').textContent = msg;
    b.querySelector('.bp i').style.width = progress == null ? '100%' : Math.round(progress * 100) + '%';
    b.querySelector('.bp').classList.toggle('indef', progress == null);
  };
  async function withBusy(msg, fn) {
    app.busy(msg, 0);
    try { return await fn((p) => app.busy(msg, p)); }
    catch (e) { if (e.message !== 'Cancelled') { console.error(e); SP.Dialogs.alert('Something went wrong', SP.escape(e.message || String(e))); } return null; }
    finally { app.busy(null); }
  }
  app.withBusy = withBusy;

  // ---------------- tabs ----------------
  app.addDoc = (doc, opt) => {
    app.docs.push(doc);
    if (!doc.hidden) { app.tabs.push({ kind: 'audio', id: doc.id }); if (!opt || opt.activate !== false) app.activate({ kind: 'audio', id: doc.id }); }
    app.renderTabs(); app.updateDirty();
    return doc;
  };
  app.addMontage = (m) => { app.montages.push(m); app.tabs.push({ kind: 'montage', id: m.id }); app.activate({ kind: 'montage', id: m.id }); return m; };
  app.openDocTab = (id) => {
    const d = app.docById(id); if (!d) return;
    if (d.hidden) { d.hidden = false; app.tabs.push({ kind: 'audio', id }); }
    app.activate({ kind: 'audio', id });
  };
  app.activate = (t) => {
    app.active = t ? { kind: t.kind, id: t.id } : null;
    const doc = app.activeDoc(), mon = app.activeMon();
    $('#welcome').style.display = doc || mon ? 'none' : '';
    $('#waveHost').style.display = doc ? '' : 'none';
    $('#monHost').style.display = mon ? '' : 'none';
    document.body.classList.toggle('mode-audio', !!doc); document.body.classList.toggle('mode-montage', !!mon);
    if (doc) { app.waveView.tool = app.tool; app.waveView.setDoc(doc); }
    if (mon) app.montageView.setMon(mon);
    app.renderTabs(); app.refreshToolWin(); app.updateTitle(); app.updateTopbar();
  };
  app.renderTabs = () => {
    const bar = $('#tabs'); bar.innerHTML = '';
    for (const t of app.tabs) {
      const it = t.kind === 'audio' ? app.docById(t.id) : app.monById(t.id); if (!it) continue;
      const b = el('div', 'tab' + (app.active && app.active.id === t.id ? ' on' : '') + (t.kind === 'montage' ? ' mon' : ''));
      b.innerHTML = `<i class="ic">${t.kind === 'montage' ? '▤' : '∿'}</i><span>${SP.escape(it.name)}</span>${isDirty(it) ? '<em>•</em>' : ''}<button class="ghost x" title="Close">✕</button>`;
      b.onclick = (e) => { if (e.target.classList.contains('x')) return; app.activate(t); };
      b.querySelector('.x').onclick = () => app.closeTab(t);
      bar.appendChild(b);
    }
    const plus = el('button', 'ghost tab-plus', '+'); plus.title = 'Open files (⌘O)'; plus.onclick = () => app.command('open'); bar.appendChild(plus);
  };
  app.closeTab = async (t) => {
    t = t || app.active; if (!t) return;
    const it = t.kind === 'audio' ? app.docById(t.id) : app.monById(t.id);
    if (it && isDirty(it)) {
      const r = await SP.Dialogs.modal({ title: 'Close “' + it.name + '”?', body: 'It has unsaved changes.', buttons: [{ label: "Don't save", value: 'discard' }, { label: 'Cancel', value: null }, { label: 'Save', value: 'save', accent: true }] });
      if (!r) return; if (r === 'save') { const ok = await app.save(it); if (!ok) return; }
    }
    if (app.engine.playing && (app.engine.doc === it || app.engine.mon === it)) app.engine.stop();
    const i = app.tabs.findIndex(x => x.id === t.id); app.tabs.splice(i, 1);
    if (t.kind === 'audio') {
      const used = app.montages.some(m => m.clips.some(c => c.src === t.id));
      if (used) it.hidden = true; else app.docs = app.docs.filter(d => d.id !== t.id);
    } else app.montages = app.montages.filter(m => m.id !== t.id);
    const next = app.tabs[Math.min(i, app.tabs.length - 1)] || null;
    app.activate(next); app.updateDirty();
  };
  app.updateTitle = () => {
    const it = app.activeItem();
    const t = it ? (it.name + (isDirty(it) ? ' — Edited' : '') + ' — Lathe') : 'Lathe';
    document.title = t; if (N) N.setTitle(t, it && it.path ? it.path : '');
  };
  app.updateDirty = () => { if (N) N.setDirty([...app.docs, ...app.montages].some(it => !it.hidden && isDirty(it))); app.updateTitle(); };

  // ---------------- change notifications ----------------
  app.docChanged = (doc, markersOnly) => {
    if (app.activeDoc() === doc) { app.waveView.draw(); app.refreshToolWin(); }
    for (const m of app.montages) if (m.clips.some(c => c.src === doc.id)) { if (app.activeMon() === m) app.montageView.draw(); }
    if (!markersOnly && app.engine.playing && app.engine.doc === doc) app.restartPlayback();
    app.renderTabs(); app.updateDirty(); app.updateTopbar();
  };
  app.montageChanged = (m) => {
    if (app.activeMon() === m) { app.montageView.renderHeads(); app.montageView.draw(); app.refreshToolWin(); }
    if (app.engine.playing && app.engine.mon === m) app.restartPlayback();
    app.renderTabs(); app.updateDirty(); app.updateTopbar();
  };
  app.montageTouched = SP.debounce((m) => { if (app.engine.playing && app.engine.mon === m) app.restartPlayback(); }, 150);
  app.restartPlayback = SP.debounce(() => { const e = app.engine; if (!e.playing) return; const p = e.position(); if (e.mode === 'doc') e.playDoc(e.doc, p, e.loopRange && !(e.loopRange[0] === 0 && e.loopRange[1] === e.doc.duration) ? e.loopRange[1] : null); else e.playMontage(e.mon, p); }, 60);
  app.masterChanged = (label) => {
    app.engine.applyMaster(app.master);
    if (label) { app.master.preset = app.master.preset && label !== 'Preset' ? (SP.Master.FACTORY[app.master.preset] ? app.master.preset + ' (edited)' : app.master.preset) : app.master.preset; SP.Master.save(app.master); SP.Master.refreshHead(); }
    if (app.engine.playing && label && /Add effect|Remove effect|Reorder|Effect on|Effect off|Preset|Bypass/.test(label)) { /* chain rebuilt in place */ }
  };
  app.selectionChanged = () => { app.updateTopbar(); if (app.toolTab.audio === 'info') app.refreshToolWin(); };
  app.cursorMoved = () => {
    app.updateTopbar();
    const e = app.engine, it = app.activeItem();
    if (e.playing && it && (e.doc === it || e.mon === it)) app.play(false);
  };
  app.focusArea = () => { if (document.activeElement && document.activeElement.blur && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) document.activeElement.blur(); };
  app.playPos = () => app.engine.playing ? app.engine.position() : null;

  // ---------------- transport ----------------
  app.play = async (selection) => {
    const doc = app.activeDoc(), mon = app.activeMon(), e = app.engine;
    if (doc) {
      const v = doc.view, sel = v.sel;
      if (selection && sel) await e.playDoc(doc, sel.a / doc.sr, sel.b / doc.sr);
      else { const from = v.cursor / doc.sr; if (from === 0) SP.Meters.reset(); await e.playDoc(doc, from >= doc.duration - 0.01 ? 0 : from, null); }
    } else if (mon) { const from = mon.view.cursor; if (from === 0) SP.Meters.reset(); await e.playMontage(mon, from >= SP.montageEnd(mon) - 0.01 ? 0 : from); }
    app.updateTopbar();
  };
  app.togglePlay = () => { if (app.engine.playing) { app.engine.stop(); } else app.play(false); };

  // ---------------- top bar ----------------
  app.updateTopbar = () => {
    const doc = app.activeDoc(), mon = app.activeMon(), e = app.engine;
    $('#btnPlay').classList.toggle('on', e.playing); $('#btnPlay').innerHTML = e.playing ? '■' : '▶';
    $('#btnLoop').classList.toggle('on', e.loop);
    $('#btnSmart').classList.toggle('on', !!app.master.smart);
    $('#btnRef').classList.toggle('on', !!e.refOn); $('#btnRef').disabled = !e.ref;
    $('#refName').textContent = e.ref ? e.ref.name + (e.refOn ? ' · ' + SP.fmtDb(e.refMatchDb) + ' dB' : '') : 'No reference';
    let sel = '';
    if (doc && doc.view.sel) sel = 'Sel ' + SP.fmtClock((doc.view.sel.b - doc.view.sel.a) / doc.sr);
    else if (mon) { const c = app.montageView.selectedClip(); if (c) sel = SP.escape(c.name); }
    $('#selTime').textContent = sel;
    for (const b of document.querySelectorAll('[data-view]')) b.classList.toggle('on', !!doc && doc.view.mode === b.dataset.view);
    for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', app.tool === b.dataset.tool);
    $('#specBar').style.display = doc && doc.view.spec ? '' : 'none';
    if (!e.playing) $('#clock').textContent = SP.fmtClock(doc ? doc.view.cursor / doc.sr : mon ? mon.view.cursor : 0);
    const u = app.undoLabel(); $('#undoInfo').textContent = u ? 'Undo: ' + u : '';
    $('#snapInfo').classList.toggle('on', app.snap);
    $('#rateInfo').textContent = doc ? (doc.sr / 1000).toFixed(1) + ' kHz' : mon ? (mon.sr / 1000).toFixed(1) + ' kHz' : '';
  };
  app.undoLabel = () => { const it = app.activeItem(); if (!it) return ''; const s = it.undoStack; return s.length ? s[s.length - 1].label : ''; };
  app.meterTick = () => {
    SP.Master.tick();
    const e = app.engine; if (!e.playing) return;
    const p = e.position(); $('#clock').textContent = SP.fmtClock(p || 0);
    const doc = app.activeDoc();
    if (doc && e.doc === doc) {
      const s = p * doc.sr, v = doc.view, w = app.waveView.dataW();
      if (s > v.start + w * v.spp * 0.98 || s < v.start) { v.start = s - w * v.spp * 0.02; app.waveView.clampView(); app.waveView.draw(); }
      app.waveView.drawOverlay(p);
    }
    if (app.activeMon() && e.mon === app.activeMon()) app.montageView.drawOverlay();
  };
  app.engine.on(() => { app.updateTopbar(); const d = app.activeDoc(); if (d) app.waveView.drawOverlay(app.playPos()); if (app.activeMon()) app.montageView.drawOverlay(); });

  // ---------------- tool windows ----------------
  app.refreshToolWin = () => {
    const host = $('#toolBody'), tabs = $('#toolTabs'), doc = app.activeDoc(), mon = app.activeMon();
    tabs.innerHTML = ''; host.innerHTML = '';
    const list = doc ? [['markers', 'Markers'], ['errors', 'Error Correction'], ['info', 'File']] : mon ? [['clip', 'Clip'], ['cd', 'CD Tracks']] : [];
    const cur = doc ? app.toolTab.audio : app.toolTab.montage;
    for (const [k, l] of list) { const b = el('button', 'ttab' + (k === cur ? ' on' : ''), l); b.onclick = () => { app.toolTab[doc ? 'audio' : 'montage'] = k; app.refreshToolWin(); }; tabs.appendChild(b); }
    if (!doc && !mon) { host.appendChild(el('div', 'empty', 'Open an audio file or a montage.')); return; }
    if (doc) { if (cur === 'markers') markersPane(host, doc); else if (cur === 'errors') errorsPane(host, doc); else infoPane(host, doc); }
    else if (cur === 'clip') SP.MontagePanes.clipPane(host, mon, app.montageView.selectedClip());
    else SP.MontagePanes.cdPane(host, mon);
  };
  app.clipSelected = (clip, scroll) => {
    const m = app.activeMon(); if (!m) return;
    if (clip && app.toolTab.montage !== 'cd') app.toolTab.montage = 'clip';
    if (clip && scroll) { const v = m.view, w = app.montageView.W; if (clip.pos < v.start || clip.pos > v.start + w / v.pps) { v.start = Math.max(0, clip.pos - 2); app.montageView.draw(); } }
    app.refreshToolWin(); app.updateTopbar();
  };

  function markersPane(host, doc) {
    const bar = el('div', 'tw-bar');
    bar.innerHTML = '<button class="small" data-c="marker:generic">+ Marker</button><button class="small" data-c="marker:cdstart">+ CD track</button><button class="small" data-c="marker:region">+ Region</button><button class="small" data-c="marker:loop">+ Loop</button><button class="small" data-c="marker:auto">CD markers from silence…</button><span class="grow"></span><button class="small ghost" data-c="marker:clear">Delete all</button>';
    bar.querySelectorAll('button').forEach(b => b.onclick = () => app.command(b.dataset.c));
    host.appendChild(bar);
    const ms = doc.markers.slice().sort((a, b) => a.pos - b.pos);
    if (!ms.length) { host.appendChild(el('div', 'empty', 'No markers. Press M to add one at the cursor, Shift-M for a CD track start, ⌘M to make the selection a region. Drag markers along the ruler; double-click the ruler to add one.')); return; }
    const t = el('table', 'mk-table'); t.innerHTML = '<thead><tr><th></th><th>Name</th><th>Type</th><th>Position</th><th>End / length</th><th></th></tr></thead>';
    const tb = el('tbody'); t.appendChild(tb);
    let cdn = 0;
    for (const m of ms) {
      const T = SP.MARKER_TYPES[m.type] || SP.MARKER_TYPES.marker; if (m.type === 'cd') cdn++;
      const tr = el('tr');
      tr.innerHTML = `<td><i class="dot" style="background:${T.color}"></i>${m.type === 'cd' ? '<b class="mono">' + String(cdn).padStart(2, '0') + '</b>' : ''}</td><td><input class="nm" value="${SP.escape(m.name)}" placeholder="${T.label}"></td>
        <td><select class="ty">${Object.entries(SP.MARKER_TYPES).map(([k, v]) => `<option value="${k}" ${k === m.type ? 'selected' : ''}>${v.label}</option>`).join('')}</select></td>
        <td class="mono"><button class="small ghost go">${SP.fmtClock(m.pos / doc.sr)}</button></td><td class="mono">${m.end != null ? SP.fmtClock(m.end / doc.sr) + ' · ' + SP.fmtClock((m.end - m.pos) / doc.sr) : ''}</td>
        <td>${m.end != null ? '<button class="small ghost sel" title="Select the region">Select</button>' : ''}<button class="small ghost del" title="Delete">✕</button></td>`;
      const upd = (label, fn) => { const next = SP.deepCopy(doc.markers); fn(next.find(x => x.id === m.id), next); doc.setMarkers(label, next.filter(Boolean)); };
      tr.querySelector('.nm').onchange = (e) => upd('Rename marker', x => { x.name = e.target.value; });
      tr.querySelector('.ty').onchange = (e) => upd('Marker type', x => { x.type = e.target.value; if ((x.type === 'region' || x.type === 'loop') && x.end == null) x.end = Math.min(doc.length, x.pos + doc.sr); if (!(x.type === 'region' || x.type === 'loop')) x.end = null; });
      tr.querySelector('.go').onclick = () => { doc.view.cursor = m.pos; doc.view.sel = null; app.waveView.ensureVisible(m.pos); app.waveView.draw(); app.cursorMoved(); };
      if (tr.querySelector('.sel')) tr.querySelector('.sel').onclick = () => { doc.view.sel = { a: m.pos, b: m.end, ch: null }; doc.view.cursor = m.pos; app.waveView.zoomTo(m.pos, m.end); app.selectionChanged(); };
      tr.querySelector('.del').onclick = () => doc.setMarkers('Delete marker', doc.markers.filter(x => x.id !== m.id));
      tb.appendChild(tr);
    }
    host.appendChild(t);
  }
  function errorsPane(host, doc) {
    const bar = el('div', 'tw-bar');
    bar.innerHTML = `<label>Sensitivity <input type="range" class="sens" min="0" max="100" value="${app.errSens || 55}"></label><label class="chk"><input type="checkbox" class="ck" checked> Clicks</label><label class="chk"><input type="checkbox" class="cl" checked> Clipping</label>
      <button class="small accent det">Detect${doc.view.sel ? ' in selection' : ''}</button><span class="grow"></span><button class="small rsel" ${app.errors.length ? '' : 'disabled'}>Repair selected</button><button class="small rall" ${app.errors.length ? '' : 'disabled'}>Repair all (${app.errors.length})</button>`;
    host.appendChild(bar);
    const q = (s) => bar.querySelector(s);
    q('.sens').onchange = () => { app.errSens = parseInt(q('.sens').value, 10); };
    q('.det').onclick = () => app.detectErrors(doc, { clicks: q('.ck').checked, clips: q('.cl').checked });
    q('.rall').onclick = () => app.repairErrors(doc, app.errors);
    q('.rsel').onclick = () => app.repairErrors(doc, app.errors.filter(e => e.picked));
    if (app.errorsDoc !== doc || !app.errors.length) { host.appendChild(el('div', 'empty', app.errorsDoc === doc ? 'No clicks or clipping found.' : 'Finds clicks, pops and clipped runs and repairs them by predicting the missing audio from both sides. Pick the events to repair, or repair them all (one undo step).')); return; }
    const t = el('table', 'mk-table'); t.innerHTML = '<thead><tr><th></th><th>Type</th><th>Channel</th><th>Position</th><th>Length</th><th>Strength</th></tr></thead>';
    const tb = el('tbody'); t.appendChild(tb);
    app.errors.slice(0, 400).forEach((ev) => {
      const tr = el('tr', ev.picked ? 'sel' : '');
      tr.innerHTML = `<td><input type="checkbox" ${ev.picked ? 'checked' : ''}></td><td>${ev.type === 'clip' ? 'Clipping' : 'Click'}</td><td>${doc.channels === 1 ? 'Mono' : ev.ch ? 'Right' : 'Left'}</td><td class="mono"><button class="small ghost go">${SP.fmtClock(ev.a / doc.sr)}</button></td><td class="mono">${ev.b - ev.a} smp</td><td class="mono">${ev.type === 'clip' ? ev.strength + ' smp' : ev.strength.toFixed(1) + 'σ'}</td>`;
      tr.querySelector('input').onchange = (e) => { ev.picked = e.target.checked; tr.classList.toggle('sel', ev.picked); };
      tr.querySelector('.go').onclick = () => { const pad = Math.round(doc.sr * 0.004); doc.view.sel = { a: ev.a, b: ev.b, ch: doc.channels > 1 ? ev.ch : null }; doc.view.cursor = ev.a; app.waveView.zoomTo(ev.a - pad, ev.b + pad); app.selectionChanged(); };
      tb.appendChild(tr);
    });
    host.appendChild(t);
  }
  function infoPane(host, doc) {
    const f = SP.AudioFile.FORMATS[doc.format.key];
    const w = el('div', 'info-pane');
    w.innerHTML = `<table class="kv"><tr><th>Name</th><td>${SP.escape(doc.name)}</td></tr><tr><th>File</th><td class="mono">${SP.escape(doc.path || 'not saved yet')}</td></tr>
      <tr><th>Format</th><td>${doc.format.compressed ? SP.escape(doc.format.container.toUpperCase()) + ' (decoded; Save As to keep edits)' : f ? f.label : ''}</td></tr><tr><th>Sample rate</th><td>${doc.sr} Hz</td></tr>
      <tr><th>Channels</th><td>${doc.channels === 1 ? 'Mono' : 'Stereo'}</td></tr><tr><th>Length</th><td class="mono">${SP.fmtClock(doc.duration)} · ${doc.length} samples</td></tr>
      <tr><th>Markers</th><td>${doc.markers.length}</td></tr><tr><th>Undo steps</th><td>${doc.undoStack.length}</td></tr></table>
      <div class="row"><button class="small an">Global Analysis…</button><button class="small lr">Loudness report…</button></div>`;
    w.querySelector('.an').onclick = () => app.command('analysis'); w.querySelector('.lr').onclick = () => app.command('loudness-report');
    host.appendChild(w);
  }

  // ---------------- files ----------------
  const ext = (n) => (n.split('.').pop() || '').toLowerCase();
  const dirname = (p) => p.replace(/[\\/][^\\/]*$/, '');
  const sepOf = (p) => p.includes('\\') && !p.includes('/') ? '\\' : '/';
  function relPath(from, to) { // from = folder, to = file
    const s = sepOf(to), a = from.split(/[\\/]/), b = to.split(/[\\/]/);
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (i === 0) return null;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join(s);
  }
  function joinPath(dir, rel) { const s = sepOf(dir); const parts = dir.split(/[\\/]/); for (const p of rel.split(/[\\/]/)) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); } return parts.join(s); }

  app.decodeToDoc = async (name, data, path, opt) => {
    const r = await SP.AudioFile.decodeFile(name, data);
    const compressed = !!r.compressed;
    const key = compressed ? 'wav24' : SP.AudioFile.formatFor(r.container, r.bits);
    return new SP.AudioDoc({ name, path, sr: r.sr, ch: r.ch, markers: r.markers || [], format: { key, srcBits: compressed ? null : r.bits, container: r.container, compressed }, unsaved: compressed, hidden: opt && opt.hidden });
  };
  app.openFiles = async (files) => {
    let last = null;
    for (const f of files) {
      try {
        if (f.kind === 'montage' || ext(f.name) === 'lathemon') { await app.loadMontage(typeof f.data === 'string' ? f.data : new TextDecoder().decode(f.data), f.path, f.name); continue; }
        const open = f.path && app.docs.find(d => d.path === f.path);
        if (open) { app.openDocTab(open.id); continue; }
        app.busy('Opening ' + f.name + '…');
        const doc = await app.decodeToDoc(f.name, f.data, f.path || null);
        last = app.addDoc(doc, { activate: false });
      } catch (e) { SP.Dialogs.alert('Could not open ' + SP.escape(f.name), SP.escape(e.message || String(e))); }
      finally { app.busy(null); }
    }
    if (last) app.activate({ kind: 'audio', id: last.id });
  };
  app.openDialog = async () => {
    if (!N) { const inp = el('input'); inp.type = 'file'; inp.multiple = true; inp.accept = 'audio/*,.lathemon'; inp.onchange = async () => app.openFiles(await Promise.all([...inp.files].map(async f => ({ name: f.name, data: f.name.endsWith('.lathemon') ? await f.text() : new Uint8Array(await f.arrayBuffer()), kind: f.name.endsWith('.lathemon') ? 'montage' : 'audio' })))); inp.click(); return; }
    const files = await N.openDialog({});
    if (files.length) app.openFiles(files);
  };
  async function writeFile(path, data, text) { if (N) return N.writePath({ path, data, text }); download(path.split(/[\\/]/).pop(), data, text); return path; }
  function download(name, data, text) { const blob = new Blob([text != null ? text : data]); const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
  async function saveTarget(defaultName, filters, title) {
    if (N) return N.saveDialog({ defaultPath: defaultName, filters, title });
    return defaultName; // browser: downloads
  }
  app.save = async (it, as) => {
    it = it || app.activeItem(); if (!it) return false;
    if (it.kind === 'montage') return app.saveMontage(it, as);
    const doc = it;
    const canSaveInPlace = doc.path && !doc.format.compressed && /\.(wav|wave|bwf|aif|aiff|aifc)$/i.test(doc.path);
    let key = doc.format.key, path = doc.path, dither = false;
    if (as || !canSaveInPlace) {
      const v = await SP.Dialogs.form('Save As', [
        { key: 'fmt', label: 'Format', type: 'select', value: key, options: Object.entries(SP.AudioFile.FORMATS).map(([k, f]) => [k, f.label]) },
        { key: 'dither', label: 'Dither when reducing the bit depth (' + app.master.dither + ')', type: 'check', value: false, show: (x) => SP.AudioFile.FORMATS[x.fmt].bits < 32 },
        { key: 'note', type: 'note', html: 'Markers are kept in WAV files (cue points with names). MP3 is for listening copies; keep a WAV of your master.' }
      ], { ok: 'Choose location…' });
      if (!v) return false;
      key = v.fmt; dither = v.dither;
      const F = SP.AudioFile.FORMATS[key], base = doc.name.replace(/\.[^.]+$/, '');
      path = await saveTarget((doc.path ? dirname(doc.path) + sepOf(doc.path) : '') + base + '.' + F.ext, [{ name: F.label, extensions: [F.ext] }], 'Save audio file');
      if (!path) return false;
    }
    const F = SP.AudioFile.FORMATS[key];
    const ok = await withBusy('Saving…', async (prog) => {
      let snd = doc.snd();
      if (dither && F.bits < 32) snd = await J('dither', { snd, bits: F.bits, type: app.master.dither });
      const bytes = await SP.AudioFile.encode(snd, key, doc.markers, prog);
      const p = await writeFile(path, bytes);
      if (F.ext !== 'mp3') { doc.path = p; doc.name = p.split(/[\\/]/).pop(); doc.format = { key, srcBits: F.bits, container: F.ext === 'aif' ? 'aiff' : 'wav', compressed: false }; doc.markSaved(); }
      return true;
    });
    if (ok) { app.status('Saved ' + path.split(/[\\/]/).pop()); for (const m of app.montages) for (const c of m.clips) if (c.src === doc.id) { c.srcPath = doc.path; c.srcName = doc.name; } }
    app.renderTabs(); app.updateDirty(); app.waveView.draw();
    return !!ok;
  };
  app.saveAll = async () => { for (const it of [...app.docs.filter(d => !d.hidden), ...app.montages]) if (isDirty(it)) { const ok = await app.save(it); if (!ok) return false; } return true; };

  // montage files: settings, clips, and links to the source files (relative and absolute); unsaved sources are embedded
  app.saveMontage = async (m, as) => {
    let path = m.path;
    if (as || !path) { path = await saveTarget((m.name.replace(/\.lathemon$/, '') || 'Montage') + '.lathemon', [{ name: 'Lathe montage', extensions: ['lathemon'] }], 'Save montage'); if (!path) return false; }
    const dir = dirname(path), embedded = {}, sources = {};
    for (const c of m.clips) {
      const d = app.docById(c.src); if (!d || sources[d.id]) continue;
      if (d.path && !d.dirty && !d.format.compressed || d.path && d.format.compressed && !d.dirty) sources[d.id] = { name: d.name, abs: d.path, rel: relPath(dir, d.path) };
      else { sources[d.id] = { name: d.name, embedded: true }; embedded[d.id] = SP.bytesToBase64(SP.AudioFile.encodeWav(d.snd(), 32)); }
    }
    const json = JSON.stringify({ format: 'lathe-montage', version: 1, name: m.name, sr: m.sr, tracks: m.tracks, clips: m.clips, album: m.album, sources, embedded, master: app.master, view: { pps: m.view.pps, start: m.view.start } });
    const p = await writeFile(path, null, json);
    m.path = p; m.name = p.split(/[\\/]/).pop(); m.savedV = m.v; app.renderTabs(); app.updateDirty(); app.status('Saved ' + m.name);
    return true;
  };
  app.loadMontage = async (text, path, name) => {
    const j = JSON.parse(text); if (j.format !== 'lathe-montage') throw new Error('Not a Lathe montage');
    const m = SP.Montage.create(j.sr); m.name = name || j.name; m.path = path || null;
    m.tracks = j.tracks; m.clips = j.clips; m.album = j.album || m.album; if (j.view) Object.assign(m.view, j.view);
    const map = {};
    await withBusy('Opening montage…', async () => {
      for (const [id, s] of Object.entries(j.sources || {})) {
        let doc = null;
        if (s.embedded && j.embedded && j.embedded[id]) doc = await app.decodeToDoc(s.name, SP.base64ToBytes(j.embedded[id]), null, { hidden: true });
        else {
          const tryPaths = [path && s.rel ? joinPath(dirname(path), s.rel) : null, s.abs].filter(Boolean);
          for (const p of tryPaths) { const open = app.docs.find(d => d.path === p); if (open) { doc = open; break; } if (N) { const f = await N.readPath(p); if (f) { doc = await app.decodeToDoc(f.name, f.data, f.path, { hidden: true }); break; } } }
          if (!doc && N) {
            const r = await SP.Dialogs.modal({ title: 'Missing source file', body: `<p>${SP.escape(s.name)} could not be found at</p><p class="mono">${SP.escape(s.abs || '')}</p>`, buttons: [{ label: 'Skip', value: false }, { label: 'Locate…', value: true, accent: true }] });
            if (r) { const f = (await N.openDialog({ kind: 'audio', multi: false, title: 'Locate ' + s.name }))[0]; if (f) doc = await app.decodeToDoc(f.name, f.data, f.path, { hidden: true }); }
          }
        }
        if (doc) { if (!app.docs.includes(doc)) app.docs.push(doc); map[id] = doc.id; }
      }
    });
    for (const c of m.clips) { if (map[c.src]) { const d = app.docById(map[c.src]); c.src = d.id; c.srcPath = d.path; } }
    if (j.master && Array.isArray(j.master.fx)) {
      const use = await SP.Dialogs.confirm('Master Section', 'This montage was saved with a Master Section chain (' + (j.master.fx.map(f => SP.FX.TYPES[f.type] ? SP.FX.TYPES[f.type].name : f.type).join(' → ') || 'empty') + '). Load it?', 'Load chain');
      if (use) { app.master = Object.assign(SP.Master.defaultState(), j.master, { smart: false }); SP.Master.build($('#masterPanel')); app.masterChanged('Load'); }
    }
    m._last = SP.Montage.snap(m); m.v = 1; m.savedV = 1;
    app.addMontage(m);
  };

  app.addFilesToMontage = async (m, trackId, gap) => {
    let files = [];
    if (N) files = await N.openDialog({ kind: 'audio', title: 'Add audio files to the montage' });
    else return app.status('Drop files onto the montage');
    const docs = [];
    await withBusy('Adding files…', async () => { for (const f of files) { const ex = app.docs.find(d => d.path === f.path); docs.push(ex || await addPoolDoc(f.name, f.data, f.path)); } });
    if (!docs.length) return;
    if (!m.clips.length) m.sr = docs[0].sr;
    SP.Montage.addSequence(m, docs, trackId || m.view.track || m.tracks[0].id, gap);
    SP.Montage.commit(m, 'Add files'); app.montageView.zoomFit();
  };
  async function addPoolDoc(name, data, path) { const d = await app.decodeToDoc(name, data, path, { hidden: true }); app.docs.push(d); return d; }
  app.addOpenDocsToMontage = (m, gap) => {
    const docs = app.docs.filter(d => !d.hidden && app.tabs.some(t => t.id === d.id));
    if (!docs.length) { app.status('No audio files are open'); return; }
    if (!m.clips.length) m.sr = docs[0].sr;
    SP.Montage.addSequence(m, docs, m.view.track || m.tracks[0].id, gap); SP.Montage.commit(m, 'Add files'); app.montageView.zoomFit();
  };
  app.dropFilesOnMontage = async (m, files, trackId, t) => {
    const docs = [];
    await withBusy('Adding files…', async () => { for (const f of files) { if (!/\.(wav|wave|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i.test(f.name)) continue; const p = N ? N.pathForFile(f) : ''; const ex = p && app.docs.find(d => d.path === p); docs.push(ex || await addPoolDoc(f.name, new Uint8Array(await f.arrayBuffer()), p || null)); } });
    if (!docs.length) return;
    if (!m.clips.length) m.sr = docs[0].sr;
    let pos = t;
    for (const d of docs) { const c = SP.Montage.clip(d, trackId, pos); c.color = m.clips.length % 8; m.clips.push(c); if (m.autoXfade) SP.Montage.autoCrossfade(m, c); pos += d.duration; }
    SP.Montage.commit(m, 'Add files');
  };
  app.levelClips = async (m, clips) => {
    if (!clips.length) return;
    const target = SP.Meters.TARGETS[SP.Meters.target];
    await withBusy('Measuring loudness…', async (prog) => {
      let i = 0;
      for (const c of clips) {
        const d = app.docById(c.src); if (!d) continue;
        const a = Math.round(c.srcOffset * d.sr), b = Math.round((c.srcOffset + c.len) * d.sr);
        const L = await J('loudness', { snd: d.segment(a, b) });
        if (isFinite(L.integrated)) c.gain = Math.round((target - L.integrated) * 10) / 10;
        prog(++i / clips.length);
      }
    });
    SP.Montage.commit(m, 'Level to target'); app.status('Clip gains set so each measures ' + target + ' LUFS before the Master Section.');
  };

  // material for loudness matching (smart bypass, reference): ~sec seconds around the cursor
  app.materialForMeasure = async (sec) => {
    const doc = app.activeDoc(), mon = app.activeMon();
    if (doc) {
      const n = Math.round(sec * doc.sr), v = doc.view;
      let a, b;
      if (v.sel && v.sel.b - v.sel.a > doc.sr * 3) { a = v.sel.a; b = Math.min(v.sel.b, v.sel.a + n); }
      else { a = Math.max(0, Math.min(v.cursor, doc.length - n)); b = Math.min(doc.length, a + n); }
      return doc.segment(a, b);
    }
    if (mon && mon.clips.length) { const e = SP.montageEnd(mon), a = Math.max(0, Math.min(mon.view.cursor, e - sec)); return app.engine.renderMontageRaw(mon, a, Math.min(e, a + sec)); }
    return null;
  };

  // ---------------- editing ----------------
  const needDoc = () => { const d = app.activeDoc(); if (!d) app.status('Open an audio file first'); return d; };
  const range = (doc) => { const s = doc.view.sel; return s ? { a: s.a, b: s.b, ch: s.ch, sel: true } : { a: 0, b: doc.length, ch: null, sel: false }; };
  const chansOf = (doc, r) => r.ch == null ? doc.ch.map((_, i) => i) : [r.ch];
  /** process the selection (or the whole file) with a worker op; length may change unless one channel is selected */
  app.process = async (label, op, args, opt) => {
    const doc = needDoc(); if (!doc) return;
    const o = opt || {}, r = o.whole ? { a: 0, b: doc.length, ch: null } : range(doc);
    if (r.b - r.a < 1) return;
    const chans = chansOf(doc, r);
    const res = await withBusy(label + '…', (prog) => o.run ? o.run(doc.segment(r.a, r.b, chans), prog) : J(op, Object.assign({ snd: doc.segment(r.a, r.b, chans) }, args || {}), prog));
    if (!res) return;
    if (res.ch.length !== chans.length && !(r.a === 0 && r.b === doc.length && r.ch == null)) { SP.Dialogs.alert(label, 'Select the whole file (or nothing) to change the number of channels.'); return; }
    let ins;
    if (r.ch == null) ins = res.ch;
    else {
      if (res.ch[0].length !== r.b - r.a) { SP.Dialogs.alert(label, 'This changes the length, so it needs both channels. Select across both channels and try again.'); return; }
      ins = doc.ch.map((c, i) => i === r.ch ? res.ch[0] : c.slice(r.a, r.b));
    }
    doc.replace(r.a, r.b - r.a, ins, label, { sr: res.sr !== doc.sr ? res.sr : undefined });
    if (r.sel || o.select) { doc.view.sel = { a: r.a, b: r.a + ins[0].length, ch: r.ch }; }
    app.waveView.clampView(); app.waveView.draw(); app.status(label + ' done');
  };
  function clipboardFor(doc) {
    const c = app.clipboard; if (!c) return null;
    let ch = c.ch;
    if (c.sr !== doc.sr) ch = ch.map(x => D().resample(x, c.sr, doc.sr));
    if (ch.length === 1 && doc.channels === 2) ch = [ch[0], ch[0].slice()];
    if (ch.length === 2 && doc.channels === 1) { const m = new Float32Array(ch[0].length); for (let i = 0; i < m.length; i++) m[i] = (ch[0][i] + ch[1][i]) / 2; ch = [m]; }
    return ch;
  }
  const edit = {
    copy(doc) { const r = range(doc); if (!r.sel) { app.status('Select something to copy'); return; } const seg = doc.segment(r.a, r.b, chansOf(doc, r)); app.clipboard = seg; app.status('Copied ' + SP.fmtClock((r.b - r.a) / doc.sr)); },
    cut(doc) { if (!doc.view.sel) return; edit.copy(doc); edit.del(doc, 'Cut'); },
    del(doc, label) {
      const s = doc.view.sel; if (!s) return;
      if (s.ch != null && doc.channels > 1) { doc.replace(s.a, s.b - s.a, doc.ch.map((c, i) => i === s.ch ? new Float32Array(s.b - s.a) : c.slice(s.a, s.b)), (label || 'Delete') + ' (one channel → silence)'); return; }
      doc.replace(s.a, s.b - s.a, doc.ch.map(() => new Float32Array(0)), label || 'Delete');
      doc.view.sel = null; doc.view.cursor = s.a; app.waveView.clampView(); app.waveView.draw();
    },
    paste(doc) {
      const ch = clipboardFor(doc); if (!ch) { app.status('The clipboard is empty'); return; }
      const s = doc.view.sel, a = s ? s.a : doc.view.cursor, n = s ? s.b - s.a : 0;
      doc.replace(a, n, ch, 'Paste');
      doc.view.sel = { a, b: a + ch[0].length, ch: null }; doc.view.cursor = a; app.waveView.clampView(); app.waveView.draw(); app.selectionChanged();
    },
    pasteMix(doc) {
      const ch = clipboardFor(doc); if (!ch) { app.status('The clipboard is empty'); return; }
      const a = doc.view.sel ? doc.view.sel.a : doc.view.cursor, n = Math.min(ch[0].length, doc.length - a); if (n <= 0) return;
      doc.replace(a, n, doc.ch.map((c, i) => { const x = c.slice(a, a + n); for (let k = 0; k < n; k++) x[k] += ch[i][k]; return x; }), 'Paste mix');
    },
    crop(doc) { const s = doc.view.sel; if (!s) { app.status('Select the part to keep'); return; } doc.replace(0, doc.length, doc.ch.map(c => c.slice(s.a, s.b)), 'Crop'); doc.view.sel = null; doc.view.cursor = 0; app.waveView.zoomFit(); },
    silence(doc) { const s = doc.view.sel; if (!s) { app.status('Select the part to silence'); return; } doc.replace(s.a, s.b - s.a, doc.ch.map((c, i) => s.ch == null || s.ch === i ? new Float32Array(s.b - s.a) : c.slice(s.a, s.b)), 'Silence'); },
    async insertSilence(doc) {
      const v = await SP.Dialogs.form('Insert Silence', [{ key: 'sec', label: 'Length', type: 'number', value: 1, min: 0.001, step: 0.1, unit: 's' }]); if (!v) return;
      const n = Math.round(v.sec * doc.sr), a = doc.view.cursor; doc.replace(a, 0, doc.ch.map(() => new Float32Array(n)), 'Insert silence');
      doc.view.sel = { a, b: a + n, ch: null }; app.waveView.clampView(); app.waveView.draw();
    },
    async selectionToNew(doc) { const r = range(doc); const seg = doc.segment(r.a, r.b); const d = new SP.AudioDoc({ name: doc.name.replace(/\.[^.]+$/, '') + (r.sel ? ' (selection)' : ' copy') + '.wav', sr: doc.sr, ch: seg.ch, unsaved: true, markers: doc.markers.filter(m => m.pos >= r.a && m.pos <= r.b).map(m => Object.assign({}, m, { pos: m.pos - r.a, end: m.end != null ? Math.min(m.end, r.b) - r.a : null })) }); app.addDoc(d); }
  };

  // ---------------- markers ----------------
  app.addMarker = (type, pos) => {
    const doc = needDoc(); if (!doc) return;
    const s = doc.view.sel;
    let m;
    if (type === 'region' || type === 'loop') { if (!s) { app.status('Select a range first'); return; } m = { id: SP.uid('mk'), type, pos: s.a, end: s.b, name: '' }; }
    else m = { id: SP.uid('mk'), type, pos: pos != null ? SP.clamp(pos, 0, doc.length) : doc.view.cursor, end: null, name: '' };
    doc.setMarkers('Add ' + (SP.MARKER_TYPES[type] || {}).label, [...doc.markers, m]);
    app.toolTab.audio = 'markers'; app.refreshToolWin();
  };
  app.editMarker = async (m) => {
    const doc = app.activeDoc(); if (!doc) return;
    const v = await SP.Dialogs.form('Marker', [{ key: 'name', label: 'Name', type: 'text', value: m.name }, { key: 'type', label: 'Type', type: 'select', value: m.type, options: Object.entries(SP.MARKER_TYPES).map(([k, t]) => [k, t.label]) }, { key: 'pos', label: 'Position', type: 'number', value: (m.pos / doc.sr).toFixed(6), step: 0.001, unit: 's' }], { ok: 'OK' });
    if (!v) return;
    const next = SP.deepCopy(doc.markers), x = next.find(q => q.id === m.id);
    x.name = v.name; x.type = v.type; x.pos = SP.clamp(Math.round(v.pos * doc.sr), 0, doc.length);
    if ((x.type === 'region' || x.type === 'loop') && x.end == null) x.end = Math.min(doc.length, x.pos + doc.sr); if (!(x.type === 'region' || x.type === 'loop')) x.end = null;
    doc.setMarkers('Edit marker', next);
  };
  app.markerMenu = (e, m) => {
    const doc = app.activeDoc();
    SP.Dialogs.menu(e, [
      { label: 'Edit…', action: () => app.editMarker(m) },
      { label: 'Move cursor here', action: () => { doc.view.cursor = m.pos; app.waveView.draw(); app.cursorMoved(); } },
      ...(m.end != null ? [{ label: 'Select region', action: () => { doc.view.sel = { a: m.pos, b: m.end, ch: null }; app.waveView.draw(); app.selectionChanged(); } }] : []),
      { sep: true }, { label: 'Delete marker', action: () => doc.setMarkers('Delete marker', doc.markers.filter(x => x.id !== m.id)) }
    ]);
  };
  function jumpMarker(dir) {
    const doc = needDoc(); if (!doc) return;
    const pts = [...new Set([0, doc.length, ...doc.markers.flatMap(m => m.end != null ? [m.pos, m.end] : [m.pos])])].sort((a, b) => a - b);
    const c = doc.view.cursor, t = dir > 0 ? pts.find(p => p > c + 1) : pts.reverse().find(p => p < c - 1);
    if (t == null) return; doc.view.cursor = t; doc.view.sel = null; app.waveView.ensureVisible(t); app.waveView.draw(); app.cursorMoved();
  }
  async function autoCdMarkers(doc) {
    const v = await SP.Dialogs.form('CD Markers from Silence', [
      { key: 'thr', label: 'Silence is below', type: 'number', value: -55, step: 1, unit: 'dBFS' },
      { key: 'min', label: 'Shortest gap', type: 'number', value: 1.2, step: 0.1, min: 0.1, unit: 's' },
      { key: 'pre', label: 'Place the track start before the sound by', type: 'number', value: 0.15, step: 0.05, min: 0, unit: 's' },
      { key: 'keep', label: 'Keep existing markers', type: 'check', value: false }
    ], { ok: 'Add markers' });
    if (!v) return;
    const gaps = await withBusy('Finding silence…', () => J('silences', { snd: doc.snd(), thr: v.thr, min: v.min }));
    if (!gaps) return;
    const pre = Math.round(v.pre * doc.sr), ms = v.keep ? doc.markers.filter(m => m.type !== 'cd' && m.type !== 'cdend') : [];
    const first = gaps.length && gaps[0].a === 0 ? Math.max(0, gaps[0].b - pre) : 0;
    ms.push({ id: SP.uid('mk'), type: 'cd', pos: first, end: null, name: '' });
    for (const g of gaps) { if (g.a === 0 || g.b >= doc.length) continue; ms.push({ id: SP.uid('mk'), type: 'cd', pos: Math.max(g.a, g.b - pre), end: null, name: '' }); }
    const last = gaps.length && gaps[gaps.length - 1].b >= doc.length ? gaps[gaps.length - 1].a : doc.length;
    ms.push({ id: SP.uid('mk'), type: 'cdend', pos: Math.min(doc.length, last + Math.round(doc.sr * 0.5)), end: null, name: '' });
    doc.setMarkers('CD markers from silence', ms);
    app.status(ms.filter(m => m.type === 'cd').length + ' CD tracks marked'); app.toolTab.audio = 'markers'; app.refreshToolWin();
  }

  // ---------------- processes (dialogs) ----------------
  const P = {
    async gain() { const v = await SP.Dialogs.form('Gain', [{ key: 'db', label: 'Gain', type: 'number', value: 3, step: 0.1, min: -96, max: 48, unit: 'dB' }]); if (v) app.process('Gain ' + SP.fmtDb(v.db) + ' dB', 'gain', { db: v.db }); },
    async normalize() {
      const v = await SP.Dialogs.form('Normalize Level', [
        { key: 'mode', label: 'Measure', type: 'select', value: 'peak', options: [['peak', 'Sample peak'], ['truepeak', 'True peak'], ['rms', 'RMS']] },
        { key: 'target', label: 'Target', type: 'number', value: -1, step: 0.1, max: 0, unit: 'dB' },
        { key: 'linked', label: 'Same gain for both channels (keeps the balance)', type: 'check', value: true }]);
      if (v) app.process('Normalize', 'normalize', { opt: { mode: v.mode, target: v.target, linked: v.linked } });
    },
    async loudness() {
      const v = await SP.Dialogs.form('Loudness Normalize', [
        { key: 'target', label: 'Integrated loudness', type: 'number', value: SP.Meters.TARGETS[SP.Meters.target], step: 0.5, min: -40, max: 0, unit: 'LUFS' },
        { key: 'cap', label: 'Keep true peaks under a ceiling (lowers the gain if needed; use a limiter for more)', type: 'check', value: true },
        { key: 'ceiling', label: 'Ceiling', type: 'number', value: -1, step: 0.1, max: 0, unit: 'dBTP', show: (x) => x.cap }]);
      if (v) app.process('Loudness normalize', 'normalize', { opt: { mode: 'loudness', target: v.target, ceiling: v.cap ? v.ceiling : null } });
    },
    async fade(dir) {
      const doc = needDoc(); if (!doc) return; if (!doc.view.sel) { app.status('Select the range to fade'); return; }
      const v = await SP.Dialogs.form(dir === 'in' ? 'Fade In' : 'Fade Out', [{ key: 'curve', label: 'Curve', type: 'select', value: app.lastCurve || 'Equal power', options: D().FADES }]);
      if (!v) return; app.lastCurve = v.curve; app.process(dir === 'in' ? 'Fade in' : 'Fade out', 'fade', { dir, curve: v.curve });
    },
    async envelope() {
      const v = await SP.Dialogs.form('Level Envelope', [
        { key: 'start', label: 'Level at start', type: 'number', value: 0, step: 0.5, unit: 'dB' }, { key: 'mid', label: 'Level in the middle', type: 'number', value: -6, step: 0.5, unit: 'dB' }, { key: 'end', label: 'Level at end', type: 'number', value: 0, step: 0.5, unit: 'dB' }],
        { ok: 'Apply' });
      if (v) app.process('Level envelope', 'envelope', { points: [[0, v.start], [0.5, v.mid], [1, v.end]] });
    },
    async channels() { const v = await SP.Dialogs.form('Convert Channels', [{ key: 'mode', label: 'Convert to', type: 'select', value: 'Mono (mix L+R)', options: D().CHANNEL_MODES }]); if (v) app.process(v.mode, 'channels', { mode: v.mode }, { whole: /^Mono|dual/.test(v.mode) }); },
    async stretch() {
      const doc = needDoc(); if (!doc) return; const r = range(doc), dur = (r.b - r.a) / doc.sr;
      const v = await SP.Dialogs.form('Time Stretch', [
        { key: 'by', label: 'Set', type: 'select', value: 'factor', options: [['factor', 'Stretch factor'], ['length', 'Target length'], ['tempo', 'Tempo change']] },
        { key: 'factor', label: 'Factor', type: 'number', value: 1.1, step: 0.01, min: 0.25, max: 4, unit: '×', show: (x) => x.by === 'factor' },
        { key: 'length', label: 'New length', type: 'number', value: +dur.toFixed(3), step: 0.01, min: 0.01, unit: 's', show: (x) => x.by === 'length' },
        { key: 'bpm0', label: 'From', type: 'number', value: 120, step: 0.1, unit: 'BPM', show: (x) => x.by === 'tempo' }, { key: 'bpm1', label: 'To', type: 'number', value: 124, step: 0.1, unit: 'BPM', show: (x) => x.by === 'tempo' },
        { key: 'mode', label: 'Method', type: 'select', value: 'Keep pitch', options: ['Keep pitch', 'Tape (pitch follows)'] }]);
      if (!v) return;
      const f = v.by === 'factor' ? v.factor : v.by === 'length' ? v.length / dur : v.bpm0 / v.bpm1;
      if (!(f > 0.05 && f < 20)) return;
      app.process('Time stretch ×' + f.toFixed(3), 'stretch', { factor: f, mode: v.mode });
    },
    async pitch() {
      const v = await SP.Dialogs.form('Pitch Shift', [{ key: 'semis', label: 'Semitones', type: 'number', value: 0, step: 1, min: -24, max: 24 }, { key: 'cents', label: 'Cents', type: 'number', value: 0, step: 1, min: -100, max: 100 }, { key: 'keep', label: 'Keep the length (otherwise like tape)', type: 'check', value: true }]);
      if (v) app.process('Pitch shift', 'pitch', { semis: v.semis + v.cents / 100, keepLength: v.keep });
    },
    async resample() {
      const doc = needDoc(); if (!doc) return;
      const v = await SP.Dialogs.form('Resample', [{ key: 'to', label: 'New sample rate', type: 'select', value: doc.sr === 44100 ? 48000 : 44100, options: [22050, 32000, 44100, 48000, 88200, 96000, 176400, 192000].map(r => [r, r + ' Hz']) }, { key: 'note', type: 'note', html: 'High-quality windowed-sinc conversion of the whole file. Markers move with the audio.' }]);
      if (v && +v.to !== doc.sr) app.process('Resample to ' + v.to + ' Hz', 'resample', { to: +v.to }, { whole: true });
    },
    async repair() { app.toolTab.audio = 'errors'; app.refreshToolWin(); const d = app.activeDoc(); if (d) app.detectErrors(d, {}); },
    async denoise() {
      const doc = needDoc(); if (!doc) return;
      const has = !!doc.noiseProfile;
      const v = await SP.Dialogs.form('Noise Reduction', [
        { key: 'note', type: 'note', html: has ? 'Using the noise print learned from ' + SP.escape(doc.noiseProfileFrom) + '.' : 'Tip: select a stretch of noise only and press <b>Learn noise from selection</b> for the best result; otherwise the noise floor is estimated from the audio.' },
        { key: 'learn', label: 'Learn noise from the current selection now', type: 'check', value: !has && !!doc.view.sel },
        { key: 'reduction', label: 'Reduction', type: 'range', value: 12, min: 3, max: 40, step: 1, fmt: v => v + ' dB' },
        { key: 'sensitivity', label: 'Sensitivity', type: 'range', value: 2, min: 1, max: 4, step: 0.1, fmt: v => v.toFixed(1) + '×' },
        { key: 'smoothing', label: 'Smoothing', type: 'range', value: 0.6, min: 0, max: 0.9, step: 0.05, fmt: v => Math.round(v * 100) + '%' },
        { key: 'whole', label: 'Process the whole file (not just the selection)', type: 'check', value: true }]);
      if (!v) return;
      if (v.learn && doc.view.sel) { doc.noiseProfile = await J('profile', { snd: doc.snd(), a: doc.view.sel.a, b: doc.view.sel.b }); doc.noiseProfileFrom = SP.fmtClock(doc.view.sel.a / doc.sr) + '–' + SP.fmtClock(doc.view.sel.b / doc.sr); }
      app.process('Noise reduction', 'denoise', { opt: { profile: doc.noiseProfile || null, reduction: v.reduction, sensitivity: v.sensitivity, smoothing: v.smoothing } }, { whole: v.whole });
    },
    async hum() {
      const v = await SP.Dialogs.form('Hum Removal', [{ key: 'freq', label: 'Mains frequency', type: 'select', value: 50, options: [[50, '50 Hz (UK, Europe)'], [60, '60 Hz (US)']] }, { key: 'harmonics', label: 'Harmonics', type: 'number', value: 6, min: 1, max: 20, step: 1 }, { key: 'q', label: 'Notch sharpness (Q)', type: 'number', value: 30, min: 5, max: 200, step: 1 }, { key: 'lowcut', label: 'Also cut rumble below 30 Hz', type: 'check', value: false }]);
      if (v) app.process('Hum removal', 'dehum', { opt: { freq: +v.freq, harmonics: v.harmonics, q: v.q, lowcut: v.lowcut ? 30 : 0 } });
    },
    async trim() {
      const doc = needDoc(); if (!doc) return;
      const v = await SP.Dialogs.form('Trim Silence', [{ key: 'thr', label: 'Silence is below', type: 'number', value: -60, step: 1, unit: 'dBFS' }, { key: 'pad', label: 'Leave', type: 'number', value: 0.05, step: 0.01, min: 0, unit: 's' }]);
      if (!v) return;
      const r = await J('audible', { snd: doc.snd(), thr: v.thr }); if (!r) { app.status('The whole file is below the threshold'); return; }
      const pad = Math.round(v.pad * doc.sr), a = Math.max(0, r.a - pad), b = Math.min(doc.length, r.b + pad);
      doc.replace(0, doc.length, doc.ch.map(c => c.slice(a, b)), 'Trim silence'); app.waveView.zoomFit();
    },
    async master() {
      const doc = needDoc(); if (!doc) return;
      if (!app.master.fx.some(f => f.on) && !app.master.gain) { app.status('The Master Section is empty'); return; }
      app.process('Master Section', null, null, { run: (snd) => app.engine.renderChain(snd, { fx: app.master.bypass ? [] : app.master.fx, gain: app.master.gain, keepMono: snd.ch.length === 1 }) });
    }
  };
  const spectral = async (mode, db) => {
    const doc = needDoc(); if (!doc || !doc.view.spec) return;
    const s = doc.view.spec, pad = 8192, a = Math.max(0, Math.floor(s.a) - pad), b = Math.min(doc.length, Math.ceil(s.b) + pad);
    const res = await withBusy('Spectral ' + mode + '…', (prog) => J('spectral', { snd: doc.segment(a, b), r: { a: s.a - a, b: s.b - a, f0: s.f0, f1: s.f1, mode, db } }, prog));
    if (!res) return;
    doc.replace(a, b - a, res.ch, 'Spectral ' + mode + (db ? ' ' + SP.fmtDb(db) + ' dB' : ''));
  };
  app.detectErrors = async (doc, opts) => {
    const r = range(doc);
    const ev = await withBusy('Looking for clicks and clipping…', (prog) => J('detect', { snd: doc.segment(r.a, r.b), sens: app.errSens || 55, opts }, prog));
    if (!ev) return;
    app.errors = ev.map(e => Object.assign(e, { a: e.a + r.a, b: e.b + r.a, picked: false })); app.errorsDoc = doc;
    app.toolTab.audio = 'errors'; app.refreshToolWin();
    app.status(ev.length ? ev.length + ' event' + (ev.length === 1 ? '' : 's') + ' found' : 'No clicks or clipping found');
  };
  app.repairErrors = async (doc, events) => {
    if (!events.length) { app.status('Tick the events to repair'); return; }
    const a = Math.max(0, Math.min(...events.map(e => e.a)) - 8192), b = Math.min(doc.length, Math.max(...events.map(e => e.b)) + 8192);
    const res = await withBusy('Repairing…', () => J('repair', { snd: doc.segment(a, b), events: events.map(e => ({ type: e.type, ch: e.ch, a: e.a - a, b: e.b - a })) }));
    if (!res) return;
    doc.replace(a, b - a, res.ch, 'Repair ' + events.length + ' error' + (events.length === 1 ? '' : 's'));
    app.errors = app.errors.filter(e => !events.includes(e)); app.refreshToolWin();
  };

  // ---------------- analysis ----------------
  async function analysis() {
    const doc = app.activeDoc(), mon = app.activeMon();
    let snd, a = 0, label;
    if (doc) { const r = range(doc); snd = doc.segment(r.a, r.b); a = r.a; label = doc.name + (r.sel ? ' (selection)' : ''); }
    else if (mon && mon.clips.length) { snd = await withBusy('Mixing the montage…', () => app.engine.renderMontageRaw(mon)); label = mon.name + ' (before the Master Section)'; }
    else return app.status('Open a file first');
    if (!snd) return;
    const res = await withBusy('Analysing…', (prog) => J('analyze', { snd }, prog)); if (!res) return;
    res.b = doc ? res.b + a : res.b; res.a = a;
    SP.Dialogs.modal({ title: 'Global Analysis — ' + label, wide: true, body: SP.Dialogs.analysisBody(res, doc || { length: res.length }, (at) => { if (!doc) return; const s = a + at; doc.view.cursor = s; doc.view.sel = null; app.waveView.zoomTo(s - doc.sr * 0.01, s + doc.sr * 0.01); app.cursorMoved(); }), buttons: [{ label: 'Close', value: true, accent: true }] });
  }
  async function loudnessReport() {
    const doc = app.activeDoc(), mon = app.activeMon();
    let snd;
    if (doc) snd = doc.snd(); else if (mon && mon.clips.length) snd = await withBusy('Mixing the montage…', () => app.engine.renderMontageRaw(mon)); else return app.status('Open a file first');
    const out = await withBusy('Measuring before and after the Master Section…', async (prog) => {
      const before = await J('analyze', { snd }, p => prog(p * 0.4));
      const fx = app.master.bypass ? [] : app.master.fx;
      const wet = await app.engine.renderChain(snd, { fx, gain: app.master.gain }); prog(0.7);
      const after = await J('analyze', { snd: wet }, p => prog(0.7 + p * 0.3));
      return { before, after };
    });
    if (!out) return;
    const { before: B, after: A } = out, f = (v) => isFinite(v) ? v.toFixed(1) : '−∞';
    const plat = [['Spotify / YouTube / Tidal', -14], ['Apple Music', -16], ['Amazon Music', -14], ['Deezer', -15], ['EBU R128 broadcast', -23]];
    const body = `<table class="an-table cmp"><thead><tr><th></th><th>Source</th><th>After Master Section</th></tr></thead><tbody>
      <tr><th>Integrated loudness</th><td class="mono">${f(B.integrated)} LUFS</td><td class="mono"><b>${f(A.integrated)} LUFS</b></td></tr>
      <tr><th>True peak</th><td class="mono">${f(B.truePeakDb)} dBTP</td><td class="mono ${A.truePeakDb > -1 ? 'hot' : ''}"><b>${f(A.truePeakDb)} dBTP</b></td></tr>
      <tr><th>Loudness range</th><td class="mono">${B.lra.toFixed(1)} LU</td><td class="mono">${A.lra.toFixed(1)} LU</td></tr>
      <tr><th>Max short-term</th><td class="mono">${f(B.maxShortTerm)} LUFS</td><td class="mono">${f(A.maxShortTerm)} LUFS</td></tr>
      <tr><th>Peak to loudness (PLR)</th><td class="mono">${f(-B.plr)} LU</td><td class="mono">${f(-A.plr)} LU</td></tr>
      <tr><th>Clipped samples</th><td class="mono">${B.channels.reduce((s, c) => s + c.clipped, 0)}</td><td class="mono">${A.channels.reduce((s, c) => s + c.clipped, 0)}</td></tr></tbody></table>
      <h4>What streaming services will do with the processed version</h4><table class="an-table"><tbody>${plat.map(([n, t]) => { const d = t - A.integrated; return `<tr><th>${n} (${t} LUFS)</th><td class="mono">${isFinite(d) ? (d < 0 ? 'turned down ' + (-d).toFixed(1) + ' dB' : d > 0.05 ? 'turned up ' + d.toFixed(1) + ' dB' + (A.truePeakDb + d > -1 ? ' (or limited: peaks would pass −1 dBTP)' : '') : 'played as is') : '—'}</td></tr>`; }).join('')}</tbody></table>
      <p class="hint">Normalization on most services is based on integrated loudness. Louder than the target does not sound louder there; it only loses dynamics.</p>`;
    SP.Dialogs.modal({ title: 'Loudness Report', wide: true, body, buttons: [{ label: 'Close', value: true, accent: true }] });
  }

  // ---------------- rendering ----------------
  async function render() {
    const doc = app.activeDoc(), mon = app.activeMon();
    if (!doc && !mon) return app.status('Open a file or montage first');
    const it = doc || mon;
    const srcOpts = doc ? [['whole', 'Whole file'], ...(doc.view.sel ? [['sel', 'Selection']] : []), ...(doc.markers.some(m => m.type === 'region') ? [['regions', 'Each region (one file each)']] : []), ...(doc.markers.some(m => m.type === 'cd') ? [['cd', 'Each CD track (one file each)']] : [])]
      : [['whole', 'Whole montage'], ['album', 'Album: one file + cue sheet'], ['cd', 'Each CD track (one file each)']];
    const v = await SP.Dialogs.form('Render — ' + it.name, [
      { key: 'src', label: 'Render', type: 'select', value: 'whole', options: srcOpts },
      { key: 'master', label: 'Through the Master Section' + (app.master.fx.some(f => f.on) ? ' (' + app.master.fx.filter(f => f.on).map(f => SP.FX.TYPES[f.type].short || SP.FX.TYPES[f.type].name).join(' → ') + ')' : ' (empty)'), type: 'check', value: true },
      { key: 'fmt', label: 'Format', type: 'select', value: app.lastRenderFmt || 'wav24', options: Object.entries(SP.AudioFile.FORMATS).map(([k, f]) => [k, f.label]) },
      { key: 'sr', label: 'Sample rate', type: 'select', value: 'keep', options: [['keep', 'Same as the source (' + it.sr + ' Hz)'], ['44100', '44 100 Hz'], ['48000', '48 000 Hz'], ['88200', '88 200 Hz'], ['96000', '96 000 Hz']] },
      { key: 'dither', label: 'Dither (' + app.master.dither + ')', type: 'check', value: app.master.dither !== 'Off', show: (x) => SP.AudioFile.FORMATS[x.fmt].bits < 32 },
      { key: 'norm', label: 'Loudness normalize after processing', type: 'check', value: false },
      { key: 'lufs', label: 'Target', type: 'number', value: SP.Meters.TARGETS[SP.Meters.target], step: 0.5, unit: 'LUFS', show: (x) => x.norm },
      { key: 'tail', label: 'Tail (for reverbs and echoes)', type: 'number', value: 0, min: 0, max: 30, step: 0.5, unit: 's' },
      { key: 'out', label: 'Result', type: 'select', value: N ? 'file' : 'tab', options: [['file', 'Save to file' + (N ? '…' : ' (download)')], ['tab', 'Open in a new tab']], show: (x) => x.src === 'whole' || x.src === 'sel' }
    ], { ok: 'Render' });
    if (!v) return;
    app.lastRenderFmt = v.fmt;
    const F = SP.AudioFile.FORMATS[v.fmt], outSr = v.sr === 'keep' ? it.sr : +v.sr;
    const finish = async (snd, prog) => {
      if (v.master && (app.master.fx.some(f => f.on) || app.master.gain)) snd = await app.engine.renderChain(snd, { fx: app.master.bypass ? [] : app.master.fx, gain: app.master.gain, tail: v.tail, keepMono: snd.ch.length === 1 });
      prog && prog(0.5);
      if (v.norm) snd = await J('normalize', { snd, opt: { mode: 'loudness', target: v.lufs, ceiling: -1 } });
      if (outSr !== snd.sr) snd = await J('resample', { snd, to: outSr });
      return snd;
    };
    const quantize = async (snd) => v.dither && F.bits < 32 ? J('dither', { snd, bits: F.bits, type: app.master.dither }) : snd;
    const base = it.name.replace(/\.(wav|wave|aif|aiff|mp3|flac|ogg|m4a|lathemon)$/i, '');
    await withBusy('Rendering…', async (prog) => {
      if (v.src === 'whole' || v.src === 'sel') {
        let snd, markers = [];
        if (doc) { const r = v.src === 'sel' && doc.view.sel ? doc.view.sel : { a: 0, b: doc.length }; snd = doc.segment(r.a, r.b); markers = doc.markers.filter(m => m.pos >= r.a && m.pos <= r.b).map(m => Object.assign({}, m, { pos: m.pos - r.a, end: m.end != null ? Math.min(m.end, r.b) - r.a : null })); }
        else { snd = await app.engine.renderMontageRaw(mon); markers = SP.Montage.cdTracks(mon).map((c, i) => ({ type: 'cd', pos: Math.round(c.pos * mon.sr), name: c.title || c.name || 'Track ' + (i + 1) })); }
        const k = outSr / snd.sr; snd = await finish(snd, prog); markers = markers.map(m => Object.assign({}, m, { pos: Math.round(m.pos * k), end: m.end != null ? Math.round(m.end * k) : null }));
        if (v.out === 'tab') { const d = new SP.AudioDoc({ name: base + ' (rendered).wav', sr: snd.sr, ch: snd.ch, markers, unsaved: true, format: { key: v.fmt.startsWith('mp3') ? 'wav24' : v.fmt } }); app.addDoc(d); return; }
        const bytes = await SP.AudioFile.encode(await quantize(snd), v.fmt, markers, (p) => prog(0.6 + p * 0.4));
        const path = await saveTarget(base + (v.src === 'sel' ? ' (selection)' : '') + ' master.' + F.ext, [{ name: F.label, extensions: [F.ext] }], 'Render to');
        if (!path) return;
        const p = await writeFile(path, bytes); app.lastRendered = p; app.status('Rendered ' + p.split(/[\\/]/).pop());
        if (N) SP.Dialogs.modal({ title: 'Render finished', body: `<p class="mono">${SP.escape(p)}</p>`, buttons: [{ label: 'Show in Finder', value: 'show' }, { label: 'Open in Lathe', value: 'open' }, { label: 'Done', value: true, accent: true }] }).then(async r => { if (r === 'show') N.reveal(p); if (r === 'open') { const f = await N.readPath(p); if (f) app.openFiles([f]); } });
        return;
      }
      // several files
      let snd, cuts = [], names = [], cueTracks = [];
      if (doc) {
        snd = doc.snd();
        if (v.src === 'regions') { for (const m of doc.markers.filter(m => m.type === 'region').sort((a, b) => a.pos - b.pos)) { cuts.push([m.pos / doc.sr, m.end / doc.sr]); names.push(m.name || 'Region ' + cuts.length); } }
        else { const cds = doc.markers.filter(m => m.type === 'cd').sort((a, b) => a.pos - b.pos), end = (doc.markers.find(m => m.type === 'cdend') || { pos: doc.length }).pos; cds.forEach((m, i) => { cuts.push([m.pos / doc.sr, (i + 1 < cds.length ? cds[i + 1].pos : end) / doc.sr]); names.push(m.name || 'Track ' + (i + 1)); }); }
      } else {
        snd = await app.engine.renderMontageRaw(mon);
        const cds = SP.Montage.cdTracks(mon), end = SP.montageEnd(mon);
        cds.forEach((c, i) => { cuts.push([c.pos, i + 1 < cds.length ? cds[i + 1].pos : Math.max(end, c.pos + c.len)]); names.push(c.title || c.name || 'Track ' + (i + 1)); cueTracks.push({ title: c.title || c.name, isrc: c.isrc, performer: c.performer, start: c.pos, pregap: i ? Math.max(0, c.pos - (cds[i - 1].pos + cds[i - 1].len)) : 0 }); });
      }
      if (!cuts.length) { SP.Dialogs.alert('Render', 'There is nothing to split by.'); return; }
      const proc = await finish(snd, prog), k = proc.sr / snd.sr; // the whole programme is processed once, then cut, so the dynamics run on continuously
      let folder = null, cuePath = null;
      if (v.src === 'album') {
        const path = await saveTarget(base + '.' + F.ext, [{ name: F.label, extensions: [F.ext] }], 'Render album to'); if (!path) return;
        const markers = cueTracks.map((t, i) => ({ type: 'cd', pos: Math.round(t.start * proc.sr), name: t.title || 'Track ' + (i + 1) }));
        const p = await writeFile(path, await SP.AudioFile.encode(await quantize(proc), v.fmt, markers, (q) => prog(0.6 + q * 0.4)));
        cuePath = p.replace(/\.[^.]+$/, '.cue');
        await writeFile(cuePath, null, SP.AudioFile.cueSheet({ title: mon.album.title || base, performer: mon.album.performer, file: p.split(/[\\/]/).pop(), tracks: cueTracks }));
        app.status('Rendered album and cue sheet'); if (N) N.reveal(p); return;
      }
      if (N) { folder = await N.chooseFolder({ title: 'Choose a folder for the ' + cuts.length + ' files' }); if (!folder) return; }
      let i = 0;
      for (const [t0, t1] of cuts) {
        const a = Math.round(t0 * k * snd.sr), b = Math.min(proc.ch[0].length, Math.round(t1 * k * snd.sr));
        const part = { sr: proc.sr, ch: proc.ch.map(c => c.slice(a, b)) };
        const name = String(i + 1).padStart(2, '0') + ' ' + names[i].replace(/[\\/:*?"<>|]+/g, '-') + '.' + F.ext;
        const bytes = await SP.AudioFile.encode(await quantize(part), v.fmt, []);
        if (N) await N.writeInFolder({ folder, name, data: bytes }); else download(name, bytes);
        i++; prog(0.6 + 0.4 * i / cuts.length);
      }
      app.status('Rendered ' + cuts.length + ' files'); if (N && folder) N.reveal(folder);
    });
  }
  async function exportCue() {
    const mon = app.activeMon(), doc = app.activeDoc();
    let tracks, title, performer;
    if (mon) { const cds = SP.Montage.cdTracks(mon); tracks = cds.map((c, i) => ({ title: c.title || c.name, isrc: c.isrc, performer: c.performer, start: c.pos, pregap: i ? Math.max(0, c.pos - (cds[i - 1].pos + cds[i - 1].len)) : 0 })); title = mon.album.title; performer = mon.album.performer; }
    else if (doc) { tracks = doc.markers.filter(m => m.type === 'cd').sort((a, b) => a.pos - b.pos).map(m => ({ title: m.name, start: m.pos / doc.sr })); title = doc.name; }
    if (!tracks || !tracks.length) return app.status('No CD tracks to export');
    const base = (mon || doc).name.replace(/\.[^.]+$/, '');
    const path = await saveTarget(base + '.cue', [{ name: 'Cue sheet', extensions: ['cue'] }], 'Export cue sheet'); if (!path) return;
    await writeFile(path, null, SP.AudioFile.cueSheet({ title: title || base, performer, file: base + '.wav', tracks }));
    app.status('Cue sheet saved');
  }

  // ---------------- reference track ----------------
  async function loadReference(files) {
    let f = files && files[0];
    if (!f) { if (!N) return; f = (await N.openDialog({ kind: 'audio', multi: false, title: 'Choose a reference track', recent: false }))[0]; if (!f) return; }
    const d = await withBusy('Loading reference…', () => app.decodeToDoc(f.name, f.data, f.path, { hidden: true }));
    if (!d) return;
    d.refLufs = SP.DSP.loudness(d.snd()).integrated;
    app.engine.ref = d; app.engine.refMatchDb = 0; app.refMatchedFor = null;
    app.status('Reference: ' + d.name + ' (' + (isFinite(d.refLufs) ? d.refLufs.toFixed(1) : '—') + ' LUFS). Press R to switch between your master and the reference.');
    if (app.engine.playing) app.restartPlayback();
    app.updateTopbar();
  }
  async function toggleReference() {
    const e = app.engine; if (!e.ref) { loadReference(); return; }
    if (!e.refOn && app.refMatchedFor !== app.activeKey() + JSON.stringify(app.master.fx) + app.master.gain) {
      const snd = await app.materialForMeasure(30);
      if (snd) {
        const L = await withBusy('Matching the reference loudness…', async () => { const wet = app.master.bypass ? snd : await e.renderChain(snd, { fx: app.master.fx, gain: app.master.gain }); return SP.DSP.loudness(wet).integrated; });
        if (isFinite(L) && isFinite(e.ref.refLufs)) e.refMatchDb = L - e.ref.refLufs;
        app.refMatchedFor = app.activeKey() + JSON.stringify(app.master.fx) + app.master.gain;
      }
    }
    e.refOn = !e.refOn; e.applyRef(); app.updateTopbar();
    app.status(e.refOn ? 'Listening to the reference (level matched ' + SP.fmtDb(e.refMatchDb) + ' dB)' : 'Listening to your master');
  }

  // ---------------- new file ----------------
  async function newAudio() {
    const v = await SP.Dialogs.form('New Audio File', [
      { key: 'kind', label: 'Content', type: 'select', value: 'silence', options: [['silence', 'Silence'], ['sine', 'Sine tone'], ['noise', 'White noise'], ['demo', 'Demo groove (with two clicks to repair)']] },
      { key: 'sr', label: 'Sample rate', type: 'select', value: 48000, options: [44100, 48000, 88200, 96000].map(r => [r, r + ' Hz']) },
      { key: 'mono', label: 'Channels', type: 'select', value: 'stereo', options: [['stereo', 'Stereo'], ['mono', 'Mono']], show: (x) => x.kind !== 'demo' },
      { key: 'sec', label: 'Length', type: 'number', value: 10, min: 0.1, max: 3600, step: 1, unit: 's' },
      { key: 'freq', label: 'Frequency', type: 'number', value: 1000, min: 10, max: 22000, step: 1, unit: 'Hz', show: (x) => x.kind === 'sine' },
      { key: 'db', label: 'Level', type: 'number', value: -18, min: -96, max: 0, step: 1, unit: 'dBFS', show: (x) => x.kind === 'sine' || x.kind === 'noise' }
    ], { ok: 'Create' });
    if (!v) return;
    const snd = await J('generate', { kind: v.kind, sr: +v.sr, sec: v.sec, opt: { mono: v.mono === 'mono', freq: v.freq, db: v.db } });
    app.addDoc(new SP.AudioDoc({ name: (v.kind === 'demo' ? 'Demo groove' : v.kind === 'sine' ? 'Sine ' + v.freq + ' Hz' : v.kind === 'noise' ? 'Noise' : 'Untitled') + '.wav', sr: snd.sr, ch: snd.ch, unsaved: true }));
  }
  app.openDemo = async () => { const snd = await J('generate', { kind: 'demo', sr: 48000, sec: 34 }); return app.addDoc(new SP.AudioDoc({ name: 'Demo groove.wav', sr: snd.sr, ch: snd.ch, unsaved: true, markers: [{ type: 'cd', pos: 0, name: 'Intro' }, { type: 'marker', pos: Math.round(48000 * 17.1), name: 'Section B' }] })); };

  // ---------------- menus ----------------
  app.editorMenu = (e) => {
    const doc = app.activeDoc(); if (!doc) return; const has = !!doc.view.sel;
    SP.Dialogs.menu(e, [
      { label: 'Play selection', action: () => app.play(true), disabled: !has },
      { label: 'Cut', action: () => edit.cut(doc), disabled: !has }, { label: 'Copy', action: () => edit.copy(doc), disabled: !has }, { label: 'Paste', action: () => edit.paste(doc), disabled: !app.clipboard },
      { label: 'Delete', action: () => edit.del(doc), disabled: !has }, { label: 'Crop to selection', action: () => edit.crop(doc), disabled: !has }, { label: 'Silence', action: () => edit.silence(doc), disabled: !has },
      { sep: true }, { label: 'Fade in', action: () => P.fade('in'), disabled: !has }, { label: 'Fade out', action: () => P.fade('out'), disabled: !has }, { label: 'Gain…', action: P.gain }, { label: 'Normalize…', action: P.normalize },
      { sep: true }, { label: 'Add marker here', action: () => app.addMarker('marker') }, { label: 'Make region from selection', action: () => app.addMarker('region'), disabled: !has },
      { label: 'New file from selection', action: () => edit.selectionToNew(doc), disabled: !has }, { label: 'Zoom to selection', action: () => has && app.waveView.zoomTo(doc.view.sel.a, doc.view.sel.b), disabled: !has }
    ]);
  };
  app.clipMenu = (e, m, clip, t) => {
    SP.Dialogs.menu(e, [
      { label: 'Open source file', action: () => app.openDocTab(clip.src) },
      { label: 'Split at cursor', action: () => { if (SP.Montage.split(m, clip, m.view.cursor)) SP.Montage.commit(m, 'Split clip'); else app.status('Put the cursor inside the clip'); } },
      { label: 'Split here', action: () => { if (SP.Montage.split(m, clip, t)) SP.Montage.commit(m, 'Split clip'); } },
      { label: 'Duplicate', action: () => { const c = SP.deepCopy(clip); c.id = SP.uid('clip'); c.pos = clip.pos + clip.len; m.clips.push(c); SP.Montage.commit(m, 'Duplicate clip'); } },
      { label: clip.mute ? 'Unmute' : 'Mute', action: () => { clip.mute = !clip.mute; SP.Montage.commit(m, 'Mute clip'); } },
      { label: 'Gain to target loudness', action: () => app.levelClips(m, [clip]) },
      { sep: true }, { label: 'Delete clip', action: () => { m.clips.splice(m.clips.indexOf(clip), 1); m.view.sel = null; SP.Montage.commit(m, 'Delete clip'); app.clipSelected(null); } }
    ]);
  };
  function help() {
    const k = (a, b) => `<tr><td class="mono">${a}</td><td>${b}</td></tr>`;
    SP.Dialogs.modal({ title: 'Keyboard and mouse', wide: true, body: `<div class="help"><table>${[
      k('Space', 'Play / stop from the cursor'), k('Shift Space', 'Play the selection'), k('L', 'Loop on / off'), k('Home / End', 'Cursor to start / end'), k('B', 'Smart bypass (loudness-matched)'), k('R', 'Reference track A/B'),
      k('Drag', 'Select; drag near the top of the left channel or bottom of the right for one channel'), k('Shift-click', 'Extend the selection'), k('Double-click', 'Select between markers'),
      k('⌘ scroll / pinch', 'Zoom around the pointer'), k('Alt scroll', 'Taller waveform'), k('Scroll', 'Move along the file'), k('⌘0 / ⌘= / ⌘−', 'Fit / zoom in / out'), k('P', 'Pencil (redraw samples when zoomed right in)'),
      k('1 / 2 / 3', 'Waveform / spectrum / both. In the spectrum, drag a time × frequency box to attenuate, remove or heal'), k('M · Shift M · ⌘M', 'Marker · CD track start · region'), k('Alt ← / →', 'Previous / next marker'),
      k('⌘X ⌘C ⌘V', 'Cut / copy / paste'), k('⌘⇧V', 'Paste mixed into the file'), k('⌫', 'Delete the selection'), k('⌘T', 'Crop to the selection'), k('⌘G', 'Gain'), k('⌘R', 'Render'), k('⌘⇧G', 'Global analysis'),
      k('Montage', 'Drag clips to move, edges to trim, the white squares for fades; Alt-drag copies; overlaps crossfade; double-click opens the source')].join('')}</table></div>`, buttons: [{ label: 'Close', value: true, accent: true }] });
  }

  // ---------------- command dispatch ----------------
  app.command = async (cmd) => {
    const doc = app.activeDoc(), mon = app.activeMon();
    if (cmd.startsWith('proc:')) { const k = cmd.slice(5); if (!doc) return app.status('Open an audio file first'); const simple = { dc: ['Remove DC offset', 'dc'], invert: ['Invert phase', 'invert'], reverse: ['Reverse', 'reverse'], swap: ['Swap channels', 'swap'] }; if (simple[k]) return app.process(simple[k][0], simple[k][1], {}, { whole: k === 'swap' && !doc.view.sel }); if (k === 'fadein') return P.fade('in'); if (k === 'fadeout') return P.fade('out'); return P[k] && P[k](); }
    if (cmd.startsWith('marker:')) {
      const k = cmd.slice(7); if (!doc) return;
      if (k === 'generic') return app.addMarker('marker'); if (k === 'cdstart') return app.addMarker('cd'); if (k === 'region') return app.addMarker('region'); if (k === 'loop') return app.addMarker('loop');
      if (k === 'prev') return jumpMarker(-1); if (k === 'next') return jumpMarker(1); if (k === 'auto') return autoCdMarkers(doc);
      if (k === 'clear') { if (doc.markers.length && await SP.Dialogs.confirm('Delete all markers?', 'You can undo this.', 'Delete')) doc.setMarkers('Delete all markers', []); return; }
    }
    if (cmd.startsWith('view:')) { if (!doc) return; doc.view.mode = cmd.slice(5); if (doc.view.mode !== 'wave' && app.tool === 'pencil') app.tool = 'select'; app.waveView.draw(); app.updateTopbar(); return; }
    if (cmd.startsWith('spec:')) { const [, mode, db] = cmd.split(':'); return spectral(mode, db ? parseFloat(db) : 0); }
    switch (cmd) {
      case 'open': return app.openDialog();
      case 'new-audio': return newAudio();
      case 'new-montage': { const m = SP.Montage.create(doc ? doc.sr : 44100); m.name = 'Untitled Montage ' + (app.montages.length + 1); app.addMontage(m); return; }
      case 'selection-to-new': return doc && edit.selectionToNew(doc);
      case 'record': return SP.Dialogs.record(app);
      case 'save': return app.save(null, false);
      case 'save-as': return app.save(null, true);
      case 'save-all': return app.saveAll();
      case 'save-all-then-close': { const ok = await app.saveAll(); if (ok && N) N.closeNow(); return; }
      case 'revert': {
        if (!doc || !doc.path || !N) return; if (!(await SP.Dialogs.confirm('Revert to saved?', 'Your changes to ' + SP.escape(doc.name) + ' will be lost.', 'Revert'))) return;
        const f = await N.readPath(doc.path); if (!f) return; const d = await app.decodeToDoc(f.name, f.data, f.path); doc.ch = d.ch; doc.sr = d.sr; doc.markers = d.markers; doc.undoStack = []; doc.redoStack = []; doc.changed(); doc.markSaved(); app.waveView.zoomFit(); app.renderTabs(); app.updateDirty(); return;
      }
      case 'render': return render();
      case 'batch': return SP.Dialogs.batch(app);
      case 'export-cue': return exportCue();
      case 'close-tab': return app.closeTab();
      case 'undo': case 'redo': {
        const it = app.activeItem(); if (!it) return;
        const label = it.kind === 'montage' ? (cmd === 'undo' ? SP.Montage.undo(it) : SP.Montage.redo(it)) : (cmd === 'undo' ? it.undo() : it.redo());
        app.status(label ? (cmd === 'undo' ? 'Undo ' : 'Redo ') + label : 'Nothing to ' + cmd); if (doc) { app.waveView.clampView(); app.waveView.draw(); } return;
      }
      case 'cut': if (doc) edit.cut(doc); else if (mon) { const c = app.montageView.selectedClip(); if (c) { app.clipClip = SP.deepCopy(c); mon.clips.splice(mon.clips.indexOf(c), 1); mon.view.sel = null; SP.Montage.commit(mon, 'Cut clip'); } } return;
      case 'copy': if (doc) edit.copy(doc); else if (mon) { const c = app.montageView.selectedClip(); if (c) { app.clipClip = SP.deepCopy(c); app.status('Clip copied'); } } return;
      case 'paste': if (doc) edit.paste(doc); else if (mon && app.clipClip) { const c = SP.deepCopy(app.clipClip); c.id = SP.uid('clip'); c.pos = mon.view.cursor; c.track = mon.view.track || mon.tracks[0].id; mon.clips.push(c); mon.view.sel = c.id; if (mon.autoXfade) SP.Montage.autoCrossfade(mon, c); SP.Montage.commit(mon, 'Paste clip'); } return;
      case 'paste-mix': return doc && edit.pasteMix(doc);
      case 'delete': if (doc) edit.del(doc); else if (mon) { const c = app.montageView.selectedClip(); if (c) { mon.clips.splice(mon.clips.indexOf(c), 1); mon.view.sel = null; SP.Montage.commit(mon, 'Delete clip'); app.clipSelected(null); } } return;
      case 'crop': return doc && edit.crop(doc);
      case 'silence': return doc && edit.silence(doc);
      case 'insert-silence': return doc && edit.insertSilence(doc);
      case 'select-all': if (doc) { doc.view.sel = { a: 0, b: doc.length, ch: null }; doc.view.spec = null; app.waveView.draw(); app.selectionChanged(); } return;
      case 'deselect': if (doc) { doc.view.sel = null; doc.view.spec = null; app.waveView.draw(); app.selectionChanged(); } else if (mon) { mon.view.sel = null; app.montageView.draw(); app.clipSelected(null); } return;
      case 'select-markers': if (doc) { const s = doc.view.cursor, pts = [0, doc.length, ...doc.markers.flatMap(m => m.end != null ? [m.pos, m.end] : [m.pos])].sort((a, b) => a - b); let a = 0, b = doc.length; for (const q of pts) { if (q <= s) a = q; if (q > s) { b = q; break; } } doc.view.sel = { a, b, ch: null }; app.waveView.draw(); app.selectionChanged(); } return;
      case 'toggle-snap': app.snap = !app.snap; if (N) N.setSnap(app.snap); app.updateTopbar(); app.status('Snap to zero crossings ' + (app.snap ? 'on' : 'off')); return;
      case 'analysis': return analysis();
      case 'detect-errors': if (doc) { app.toolTab.audio = 'errors'; app.refreshToolWin(); app.detectErrors(doc, {}); } return;
      case 'loudness-report': return loudnessReport();
      case 'toggle-play': return app.togglePlay();
      case 'play-selection': return app.play(true);
      case 'toggle-loop': app.engine.loop = !app.engine.loop; if (app.engine.playing && app.engine.mode === 'doc') app.restartPlayback(); app.updateTopbar(); return;
      case 'home': if (doc) { doc.view.cursor = 0; app.waveView.ensureVisible(0); app.waveView.draw(); } else if (mon) { mon.view.cursor = 0; mon.view.start = 0; app.montageView.draw(); } app.cursorMoved(); return;
      case 'end': if (doc) { doc.view.cursor = doc.length; app.waveView.ensureVisible(doc.length); app.waveView.draw(); } else if (mon) { mon.view.cursor = SP.montageEnd(mon); app.montageView.draw(); } app.cursorMoved(); return;
      case 'smart-bypass': return SP.Master.toggleSmart();
      case 'reference-ab': return toggleReference();
      case 'reference-load': return loadReference();
      case 'zoom-in': if (doc) app.waveView.zoomAt(0.5); else if (mon) { mon.view.pps *= 2; app.montageView.clampView(); app.montageView.draw(); } return;
      case 'zoom-out': if (doc) app.waveView.zoomAt(2); else if (mon) { mon.view.pps /= 2; app.montageView.clampView(); app.montageView.draw(); } return;
      case 'zoom-fit': if (doc) app.waveView.zoomFit(); else if (mon) app.montageView.zoomFit(); return;
      case 'zoom-sel': if (doc && doc.view.sel) app.waveView.zoomTo(doc.view.sel.a, doc.view.sel.b); return;
      case 'toggle-master': document.body.classList.toggle('no-master'); setTimeout(() => window.dispatchEvent(new Event('resize')), 0); return;
      case 'toggle-meters': document.body.classList.toggle('no-dock'); return;
      case 'toggle-markers': document.body.classList.toggle('no-toolwin'); return;
      case 'tool-pencil': app.tool = app.tool === 'pencil' ? 'select' : 'pencil'; app.waveView.tool = app.tool; if (doc && app.tool === 'pencil' && doc.view.mode !== 'wave') doc.view.mode = 'wave'; app.updateTopbar(); if (doc) app.waveView.draw(); if (app.tool === 'pencil') app.status('Pencil: zoom right in (⌘=) and draw over the waveform to fix single samples'); return;
      case 'tool-select': app.tool = 'select'; app.waveView.tool = 'select'; app.updateTopbar(); return;
      case 'help-keys': return help();
      case 'about': return SP.Dialogs.alert('Lathe', '<p><b>Lathe 1.0</b> — an audio editor and mastering suite for Mac and Windows, inspired by Steinberg WaveLab.</p><p>Sample-accurate editing, spectral editing, a Master Section with mastering effects, EBU R128 loudness metering, error correction, album montages and batch processing.</p>');
    }
  };

  // ---------------- keyboard ----------------
  const typing = (t) => t && (/INPUT|SELECT|TEXTAREA/.test(t.tagName) && t.type !== 'range' && t.type !== 'checkbox' || t.isContentEditable);
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.modal-back')) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key;
    if (typing(e.target)) {
      if (N && mod && ['x', 'c', 'v', 'a'].includes(k.toLowerCase())) { e.preventDefault(); N.textEdit({ x: 'cut', c: 'copy', v: 'paste', a: 'selectAll' }[k.toLowerCase()]); }
      return;
    }
    let cmd = null;
    if (!mod && !e.altKey) {
      if (k === ' ') cmd = e.shiftKey ? 'play-selection' : 'toggle-play';
      else if (k === 'Escape') cmd = 'deselect';
      else if (k === 'Home') cmd = 'home'; else if (k === 'End') cmd = 'end';
      else if (k === 'Backspace' || k === 'Delete') cmd = e.shiftKey ? 'silence' : 'delete';
      else if (k.toLowerCase() === 'l' && !e.shiftKey) cmd = 'toggle-loop';
      else if (k.toLowerCase() === 'b') cmd = 'smart-bypass';
      else if (k.toLowerCase() === 'r') cmd = 'reference-ab';
      else if (k.toLowerCase() === 'm') cmd = e.shiftKey ? 'marker:cdstart' : 'marker:generic';
      else if (k.toLowerCase() === 'p') cmd = 'tool-pencil';
      else if (k === '1') cmd = 'view:wave'; else if (k === '2') cmd = 'view:spec'; else if (k === '3') cmd = 'view:both';
      else if (k === 'ArrowLeft' || k === 'ArrowRight') { const d = app.activeDoc(); if (d) { const step = Math.max(1, Math.round(d.view.spp * (e.shiftKey ? 100 : 10))); d.view.cursor = SP.clamp(d.view.cursor + (k === 'ArrowLeft' ? -step : step), 0, d.length); app.waveView.ensureVisible(d.view.cursor); app.waveView.draw(); app.updateTopbar(); e.preventDefault(); } return; }
    } else if (e.altKey && !mod && (k === 'ArrowLeft' || k === 'ArrowRight')) cmd = k === 'ArrowLeft' ? 'marker:prev' : 'marker:next';
    else if (mod) {
      const kk = k.toLowerCase();
      // these always come from the page (the menu items do not register their keys)
      if (kk === 'x' && !e.shiftKey) cmd = 'cut'; else if (kk === 'c' && !e.shiftKey) cmd = 'copy'; else if (kk === 'v' && !e.shiftKey) cmd = 'paste'; else if (kk === 'a' && !e.shiftKey) cmd = 'select-all';
      else if (kk === '=' || kk === '+') cmd = 'zoom-in'; else if (kk === '-') cmd = 'zoom-out'; else if (kk === '0') cmd = 'zoom-fit';
      else if (!N) { // in a plain browser there is no menu bar, so handle the rest too
        const map = { z: e.shiftKey ? 'redo' : 'undo', s: e.shiftKey ? 'save-as' : 'save', o: 'open', r: 'render', t: 'crop', g: e.shiftKey ? 'analysis' : 'proc:gain', m: 'marker:region', e: e.shiftKey ? 'zoom-sel' : null, w: 'close-tab', n: e.shiftKey ? 'new-montage' : 'new-audio' };
        cmd = map[kk] || null; if (kk === 'v' && e.shiftKey) cmd = 'paste-mix';
      }
    }
    if (cmd) { e.preventDefault(); app.command(cmd); }
  });

  // ---------------- drag and drop ----------------
  document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  document.addEventListener('drop', async (e) => {
    e.preventDefault(); document.body.classList.remove('dropping');
    const files = [...e.dataTransfer.files]; if (!files.length) return;
    if (e.target.closest && e.target.closest('#btnRef, .refbox')) { const f = files[0]; return loadReference([{ name: f.name, data: new Uint8Array(await f.arrayBuffer()), path: N ? N.pathForFile(f) : null }]); }
    app.openFiles(await Promise.all(files.map(async f => ({ name: f.name, path: N ? N.pathForFile(f) || null : null, kind: /\.lathemon$/i.test(f.name) ? 'montage' : 'audio', data: /\.lathemon$/i.test(f.name) ? await f.text() : new Uint8Array(await f.arrayBuffer()) }))));
  });

  // ---------------- start ----------------
  function init() {
    app.waveView = new SP.WaveView($('#waveHost'));
    app.montageView = new SP.MontageView($('#monHost'));
    SP.Master.build($('#masterPanel'));
    SP.Meters.build($('#meters'));
    document.querySelectorAll('[data-cmd]').forEach(b => b.addEventListener('click', () => app.command(b.dataset.cmd)));
    document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => app.command('view:' + b.dataset.view)));
    document.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => app.command('tool-' + b.dataset.tool)));
    $('#btnPlay').onclick = () => app.togglePlay();
    const vol = $('#vol'); vol.oninput = () => app.engine.setVolume(Math.pow(parseFloat(vol.value), 2)); vol.ondblclick = () => { vol.value = 1; vol.oninput(); };
    $('#busy .cancel').onclick = () => { SP.Jobs.cancel(); app.busy(null); };
    $('#welcomeOpen').onclick = () => app.command('open');
    $('#welcomeMontage').onclick = () => app.command('new-montage');
    $('#welcomeRecord').onclick = () => app.command('record');
    $('#welcomeDemo').onclick = () => app.openDemo();
    $('#welcomeNew').onclick = () => app.command('new-audio');
    if (N) {
      N.onMenu((cmd) => { if (document.querySelector('.modal-back') && !['save-all-then-close'].includes(cmd)) return; if (['cut', 'copy', 'paste', 'select-all'].includes(cmd) && typing(document.activeElement)) { N.textEdit({ cut: 'cut', copy: 'copy', paste: 'paste', 'select-all': 'selectAll' }[cmd]); return; } if (cmd === 'undo' && typing(document.activeElement)) { N.textEdit('undo'); return; } app.command(cmd); });
      N.onOpenFiles((files) => app.openFiles(files));
      N.ready();
      document.body.classList.add('native', 'plat-' + N.platform);
    }
    app.activate(null); app.updateTopbar();
    window.addEventListener('beforeunload', () => SP.Master.save(app.master));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.__lathe = app;
})();
