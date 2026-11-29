// Lathe - dialogs: modal, prompt, forms, context menus, and the Global Analysis, Batch Processor and
// Record windows.
(function () {
  const SP = window.Lathe, el = SP.el;
  const root = () => document.getElementById('modalRoot');

  function modal(o) {
    return new Promise((resolve) => {
      const back = el('div', 'modal-back'), box = el('div', 'modal' + (o.wide ? ' wide' : ''));
      const head = el('div', 'modal-head', `<b>${SP.escape(o.title || '')}</b>`);
      const close = el('button', 'ghost x', '✕'); head.appendChild(close);
      const body = el('div', 'modal-body'); if (typeof o.body === 'string') body.innerHTML = o.body; else if (o.body) body.appendChild(o.body);
      const foot = el('div', 'modal-foot');
      if (o.left) foot.appendChild(o.left);
      foot.appendChild(el('span', 'grow'));
      let done = false;
      const finish = (v) => { if (done) return; done = true; back.remove(); document.removeEventListener('keydown', key, true); if (o.onClose) o.onClose(v); resolve(v); };
      for (const b of (o.buttons || [{ label: 'OK', value: true, accent: true }])) {
        const btn = el('button', b.accent ? 'accent' : '', b.label); btn.onclick = () => { if (b.check && !b.check()) return; finish(b.value); }; foot.appendChild(btn);
        if (b.accent) box._def = btn;
      }
      close.onclick = () => finish(null);
      const key = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
        else if (e.key === 'Enter' && box._def && !(e.target && e.target.tagName === 'TEXTAREA') && !(e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); e.stopPropagation(); box._def.click(); }
        else e.stopPropagation();
      };
      document.addEventListener('keydown', key, true);
      box.append(head, body, foot); back.appendChild(box); root().appendChild(back);
      back.addEventListener('pointerdown', (e) => { if (e.target === back && !o.sticky) finish(null); });
      box.finish = finish;
      if (o.onOpen) o.onOpen(body, box, finish);
      const first = body.querySelector('input,select'); if (first && o.focus !== false) setTimeout(() => { first.focus(); if (first.select) first.select(); }, 30);
    });
  }
  async function prompt(title, label, def) {
    const body = el('div', 'form'); body.innerHTML = `<label class="fld"><span>${SP.escape(label)}</span><input type="text" class="v" value="${SP.escape(def || '')}"></label>`;
    let val = null;
    const r = await modal({ title, body, buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, accent: true }], onClose: () => { val = body.querySelector('.v').value; } });
    return r ? val.trim() : null;
  }
  async function alert(title, html) { await modal({ title, body: html, buttons: [{ label: 'OK', value: true, accent: true }] }); }
  async function confirm(title, html, ok) { return !!(await modal({ title, body: html, buttons: [{ label: 'Cancel', value: false }, { label: ok || 'OK', value: true, accent: true }] })); }

  /** fields: [{key, label, type: number|select|check|text|range|note, value, min, max, step, options, unit, hint, show(values)}] */
  async function form(title, fields, opt) {
    const o = opt || {}, body = el('div', 'form'), inputs = {};
    const values = () => { const v = {}; for (const f of fields) { const i = inputs[f.key]; if (!i) continue; v[f.key] = f.type === 'check' ? i.checked : f.type === 'number' || f.type === 'range' ? parseFloat(i.value) : i.value; } return v; };
    const rows = [];
    for (const f of fields) {
      if (f.type === 'note') { const n = el('div', 'note', f.html || SP.escape(f.label)); body.appendChild(n); rows.push({ f, row: n }); continue; }
      const row = el('label', 'fld' + (f.type === 'check' ? ' chk' : ''));
      let inp;
      if (f.type === 'select') { inp = el('select'); for (const op of f.options) { const [v, l] = Array.isArray(op) ? op : [op, op]; const e = el('option', '', SP.escape(l)); e.value = v; if (String(v) === String(f.value)) e.selected = true; inp.appendChild(e); } }
      else if (f.type === 'check') { inp = el('input'); inp.type = 'checkbox'; inp.checked = !!f.value; }
      else if (f.type === 'range') { inp = el('input'); inp.type = 'range'; inp.min = f.min; inp.max = f.max; inp.step = f.step || 0.1; inp.value = f.value; }
      else { inp = el('input'); inp.type = f.type === 'number' ? 'number' : 'text'; inp.value = f.value; if (f.min != null) inp.min = f.min; if (f.max != null) inp.max = f.max; if (f.step != null) inp.step = f.step; }
      inputs[f.key] = inp;
      if (f.type === 'check') { row.append(inp, el('span', '', SP.escape(f.label))); }
      else {
        row.appendChild(el('span', '', SP.escape(f.label)));
        const wrap = el('div', 'iw'); wrap.appendChild(inp);
        if (f.type === 'range') { const out = el('b', 'mono rv', (f.fmt || String)(f.value)); inp.oninput = () => out.textContent = (f.fmt || String)(parseFloat(inp.value)); wrap.appendChild(out); }
        if (f.unit) wrap.appendChild(el('em', '', SP.escape(f.unit)));
        row.appendChild(wrap);
      }
      if (f.hint) row.appendChild(el('small', '', SP.escape(f.hint)));
      body.appendChild(row); rows.push({ f, row });
    }
    const vis = () => { const v = values(); for (const r of rows) if (r.f.show) r.row.style.display = r.f.show(v) ? '' : 'none'; };
    body.addEventListener('input', vis); body.addEventListener('change', vis); vis();
    if (o.extra) body.appendChild(o.extra);
    let out = null;
    const r = await modal({ title, body, wide: o.wide, buttons: [{ label: 'Cancel', value: false }, { label: o.ok || 'Apply', value: true, accent: true }], onClose: () => { out = values(); }, onOpen: o.onOpen ? (b, box, fin) => o.onOpen(b, inputs, values, fin) : null });
    return r ? out : null;
  }

  // context menu: items [{label, action, disabled, sep}]
  function menu(e, items) {
    document.querySelectorAll('.ctxmenu').forEach(m => m.remove());
    const m = el('div', 'ctxmenu');
    for (const it of items) {
      if (it.sep) { m.appendChild(el('div', 'sep')); continue; }
      const b = el('button', '', SP.escape(it.label)); b.disabled = !!it.disabled;
      b.onclick = () => { m.remove(); it.action(); };
      m.appendChild(b);
    }
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(e.clientX, innerWidth - r.width - 6) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - r.height - 6) + 'px';
    const off = (ev) => { if (!m.contains(ev.target)) { m.remove(); document.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  }

  // ---------- Global Analysis ----------
  function analysisBody(res, doc, jump) {
    const f = (v, u) => (isFinite(v) ? v.toFixed(1) : '−∞') + (u ? ' ' + u : '');
    const w = el('div', 'analysis');
    const chs = res.channels;
    const cell = (c, key, u, atKey) => `<td class="mono">${f(c[key], u)}${atKey != null ? ` <button class="small ghost jump" data-at="${c[atKey]}">→ ${SP.fmtClock(c[atKey] / res.sr)}</button>` : ''}</td>`;
    w.innerHTML = `<div class="an-top">
        <div class="lbox big"><label>Integrated</label><b>${f(res.integrated)}</b><span>LUFS</span></div>
        <div class="lbox big"><label>True peak</label><b class="${res.truePeakDb > -1 ? 'hot' : ''}">${f(res.truePeakDb)}</b><span>dBTP</span></div>
        <div class="lbox"><label>Loudness range</label><b>${res.lra.toFixed(1)}</b><span>LU</span></div>
        <div class="lbox"><label>Max short-term</label><b>${f(res.maxShortTerm)}</b><span>LUFS</span></div>
        <div class="lbox"><label>Max momentary</label><b>${f(res.maxMomentary)}</b><span>LUFS</span></div>
        <div class="lbox"><label>PLR</label><b>${isFinite(res.plr) ? (-res.plr).toFixed(1) : '—'}</b><span>LU</span></div>
      </div>
      <table class="an-table"><thead><tr><th></th>${chs.map((_, i) => `<th>${chs.length === 1 ? 'Mono' : i ? 'Right' : 'Left'}</th>`).join('')}</tr></thead><tbody>
        <tr><th>Sample peak</th>${chs.map(c => cell(c, 'peakDb', 'dBFS', 'peakAt')).join('')}</tr>
        <tr><th>True peak</th>${chs.map(c => cell(c, 'truePeakDb', 'dBTP', 'truePeakAt')).join('')}</tr>
        <tr><th>RMS (average)</th>${chs.map(c => cell(c, 'rmsDb', 'dBFS')).join('')}</tr>
        <tr><th>RMS (max, 300 ms)</th>${chs.map(c => cell(c, 'maxRmsDb', 'dBFS', 'maxRmsAt')).join('')}</tr>
        <tr><th>DC offset</th>${chs.map(c => `<td class="mono">${(c.dc * 100).toFixed(4)} %</td>`).join('')}</tr>
        <tr><th>Clipped samples</th>${chs.map(c => `<td class="mono ${c.clipped ? 'hot' : ''}">${c.clipped}${c.clipRuns.length ? ` <button class="small ghost jump" data-at="${c.clipRuns[0][0]}">→ first</button>` : ''}</td>`).join('')}</tr>
        <tr><th>Zero crossings / s</th>${chs.map(c => `<td class="mono">${Math.round(c.zeroCrossings / Math.max(0.001, res.duration))}</td>`).join('')}</tr>
      </tbody></table>
      <div class="an-foot mono">Length ${SP.fmtClock(res.duration)} · crest factor ${f(res.crestDb, 'dB')} · stereo correlation ${chs.length > 1 ? res.correlation.toFixed(2) : '—'}${res.a > 0 || res.b < doc.length ? ' · selection only' : ''}</div>
      <canvas class="an-graph"></canvas>`;
    w.querySelectorAll('.jump').forEach(b => b.onclick = () => jump(parseInt(b.dataset.at, 10)));
    setTimeout(() => {
      const c = w.querySelector('.an-graph'); if (!c) return;
      const dpr = devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight; c.width = W * dpr; c.height = H * dpr;
      const g = c.getContext('2d'); g.scale(dpr, dpr); g.fillStyle = '#0a0c11'; g.fillRect(0, 0, W, H);
      const st = res.shortTerm.filter(isFinite); if (!st.length) return;
      const yv = (v) => H - (Math.max(-50, Math.min(0, v)) + 50) / 50 * H;
      g.fillStyle = 'rgba(232,165,75,.6)'; g.fillRect(0, yv(res.integrated), W, 1);
      g.strokeStyle = '#6ee7ff'; g.beginPath(); res.shortTerm.forEach((v, i) => { const x = i / Math.max(1, res.shortTerm.length - 1) * W, y = yv(isFinite(v) ? v : -50); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
      g.fillStyle = '#69738b'; g.font = '9px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.fillText('short-term loudness over time (LUFS); line = integrated', 6, 11);
    }, 30);
    return w;
  }

  // ---------- Batch Processor ----------
  async function batch(app) {
    const files = [];
    const body = el('div', 'batch');
    body.innerHTML = `<div class="b-files"><div class="b-bar"><b>Files</b><button class="small addf">+ Add files…</button><button class="small addo">+ Open files</button><button class="small clr ghost">Clear</button></div><ul class="flist"></ul></div>
      <div class="b-chain"><b>Processing, in order</b>
        <label class="chk"><input type="checkbox" class="dc"> Remove DC offset</label>
        <label class="chk"><input type="checkbox" class="trim"> Trim silence below <input type="number" class="trimdb" value="-60" step="1"> dBFS</label>
        <label class="chk"><input type="checkbox" class="conv"> Convert channels to <select class="convm">${SP.DSP.CHANNEL_MODES.map(m => `<option>${m}</option>`).join('')}</select></label>
        <label class="chk"><input type="checkbox" class="ms" checked> Master Section (the current chain${app.master.fx.length ? ': ' + app.master.fx.filter(f => f.on).map(f => SP.FX.TYPES[f.type].short || SP.FX.TYPES[f.type].name).join(' → ') : ', empty'})</label>
        <label class="chk"><input type="checkbox" class="norm"> Normalize <select class="normm"><option value="loudness">loudness to</option><option value="peak">peak to</option><option value="truepeak">true peak to</option></select> <input type="number" class="normv" value="-14" step="0.5"> <span class="normu">LUFS</span> · ceiling <input type="number" class="ceil" value="-1" step="0.1"> dBTP</label>
        <label class="chk"><input type="checkbox" class="fin"> Fade in <input type="number" class="finv" value="0.01" step="0.01"> s</label>
        <label class="chk"><input type="checkbox" class="fout"> Fade out <input type="number" class="foutv" value="0.5" step="0.1"> s</label>
        <label class="chk"><input type="checkbox" class="rs"> Resample to <select class="rsv"><option>44100</option><option>48000</option><option>88200</option><option>96000</option></select> Hz</label>
        <b>Output</b>
        <div class="row"><select class="fmt">${Object.entries(SP.AudioFile.FORMATS).map(([k, f]) => `<option value="${k}" ${k === 'wav24' ? 'selected' : ''}>${f.label}</option>`).join('')}</select>
        <label>Name <input class="pat" value="{name} master"></label></div>
        <div class="row"><button class="small fold">Choose folder…</button><span class="fpath mono">No folder chosen</span></div>
        <div class="b-log mono"></div>
      </div>`;
    const q = (s) => body.querySelector(s);
    let folder = null;
    const list = () => { const ul = q('.flist'); ul.innerHTML = files.length ? '' : '<li class="empty">Add the files to process.</li>'; files.forEach((f, i) => { const li = el('li', '', `<span>${SP.escape(f.name)}</span><em class="st">${f.state || ''}</em><button class="small ghost">✕</button>`); li.querySelector('button').onclick = () => { files.splice(i, 1); list(); }; ul.appendChild(li); }); };
    list();
    q('.addf').onclick = async () => { const got = await window.latheNative.openDialog({ kind: 'audio', title: 'Add files to the batch', recent: false }); for (const g of got) files.push({ name: g.name, path: g.path, data: g.data }); list(); };
    q('.addo').onclick = () => { for (const d of app.docs.filter(d => !d.hidden)) files.push({ name: d.name, doc: d }); list(); };
    q('.clr').onclick = () => { files.length = 0; list(); };
    q('.fold').onclick = async () => { const f = await window.latheNative.chooseFolder({ title: 'Where should the processed files go?' }); if (f) { folder = f; q('.fpath').textContent = f; } };
    q('.normm').onchange = () => { q('.normu').textContent = q('.normm').value === 'loudness' ? 'LUFS' : 'dBFS'; q('.normv').value = q('.normm').value === 'loudness' ? -14 : -1; };
    const log = (s) => { const L = q('.b-log'); L.textContent += s + '\n'; L.scrollTop = 1e9; };
    let running = false;
    const run = async () => {
      if (running) return false; if (!files.length) { log('Add some files first.'); return false; }
      if (!folder) { folder = await window.latheNative.chooseFolder({ title: 'Where should the processed files go?' }); if (!folder) return false; q('.fpath').textContent = folder; }
      running = true; const fmt = q('.fmt').value, F = SP.AudioFile.FORMATS[fmt];
      let ok = 0;
      for (const f of files) {
        f.state = 'working…'; list();
        try {
          let snd;
          if (f.doc) snd = { sr: f.doc.sr, ch: f.doc.ch.map(c => c.slice()) };
          else { const r = await SP.AudioFile.decodeFile(f.name, f.data); snd = { sr: r.sr, ch: r.ch }; }
          const J = SP.Jobs.run;
          if (q('.dc').checked) snd = await J('dc', { snd });
          if (q('.trim').checked) { const r = await J('audible', { snd, thr: parseFloat(q('.trimdb').value) }); if (r) snd = { sr: snd.sr, ch: snd.ch.map(c => c.slice(r.a, r.b)) }; }
          if (q('.conv').checked) snd = await J('channels', { snd, mode: q('.convm').value });
          if (q('.ms').checked && app.master.fx.some(x => x.on)) snd = await app.engine.renderChain(snd, { fx: app.master.fx, gain: app.master.gain, keepMono: snd.ch.length === 1 });
          else if (q('.ms').checked && app.master.gain) snd = await J('gain', { snd, db: app.master.gain });
          if (q('.norm').checked) snd = await J('normalize', { snd, opt: { mode: q('.normm').value, target: parseFloat(q('.normv').value), ceiling: q('.normm').value === 'loudness' ? parseFloat(q('.ceil').value) : null } });
          if (q('.fin').checked) { const n = Math.min(snd.ch[0].length, Math.round(parseFloat(q('.finv').value) * snd.sr)); const seg = await J('fade', { snd: { sr: snd.sr, ch: snd.ch.map(c => c.slice(0, n)) }, dir: 'in', curve: 'Equal power' }); snd.ch.forEach((c, i) => c.set(seg.ch[i], 0)); }
          if (q('.fout').checked) { const L = snd.ch[0].length, n = Math.min(L, Math.round(parseFloat(q('.foutv').value) * snd.sr)); const seg = await J('fade', { snd: { sr: snd.sr, ch: snd.ch.map(c => c.slice(L - n)) }, dir: 'out', curve: 'Equal power' }); snd.ch.forEach((c, i) => c.set(seg.ch[i], L - n)); }
          if (q('.rs').checked && parseInt(q('.rsv').value, 10) !== snd.sr) snd = await J('resample', { snd, to: parseInt(q('.rsv').value, 10) });
          if (F.bits < 32) snd = await J('dither', { snd, bits: F.bits, type: app.master.dither });
          const bytes = await SP.AudioFile.encode(snd, fmt, []);
          const base = f.name.replace(/\.[^.]+$/, ''), name = q('.pat').value.replace('{name}', base).replace(/[\\/:*?"<>|]+/g, '-') + '.' + F.ext;
          const out = await window.latheNative.writeInFolder({ folder, name, data: bytes });
          f.state = 'done'; ok++; log('✓ ' + f.name + ' → ' + out.split(/[\\/]/).pop());
        } catch (e) { f.state = 'failed'; log('✕ ' + f.name + ': ' + e.message); }
        list();
      }
      running = false; log(`Finished: ${ok} of ${files.length} file${files.length === 1 ? '' : 's'}.`);
      return false;
    };
    await modal({ title: 'Batch Processor', body, wide: true, sticky: true, buttons: [{ label: 'Close', value: true }, { label: 'Process all', value: 'run', accent: true, check: () => { run(); return false; } }] });
  }

  // ---------- Record ----------
  async function record(app) {
    const body = el('div', 'record');
    body.innerHTML = `<div class="row"><label>Input <select class="dev"><option value="">Default input</option></select></label><label>Channels <select class="nch"><option value="2">Stereo</option><option value="1">Mono</option></select></label><label class="chk"><input type="checkbox" class="mon"> Monitor</label></div>
      <div class="rec-meter"><i></i></div><div class="rec-time mono">0:00.000</div><div class="rec-msg"></div>`;
    const q = (s) => body.querySelector(s);
    let stream = null, ctx = null, node = null, chunks = [], recording = false, startT = 0, raf = 0, lvl = 0, monitor = null, srcNode = null;
    const msg = (s) => q('.rec-msg').innerHTML = s;
    async function open() {
      close();
      if (window.latheNative && window.latheNative.askMic) { const ok = await window.latheNative.askMic(); if (!ok) { msg('Lathe is not allowed to use the microphone. <button class="small settings">Open privacy settings</button>'); q('.settings').onclick = () => window.latheNative.openMicSettings(); return; } }
      try {
        const id = q('.dev').value;
        stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: id ? { exact: id } : undefined, channelCount: parseInt(q('.nch').value, 10), echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        ctx = new AudioContext({ latencyHint: 'interactive' });
        await SP.Worklets.ensure(ctx);
        srcNode = ctx.createMediaStreamSource(stream);
        node = new AudioWorkletNode(ctx, 'lathe-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: parseInt(q('.nch').value, 10), channelCountMode: 'explicit' });
        srcNode.connect(node); const sink = ctx.createGain(); sink.gain.value = 0; node.connect(sink).connect(ctx.destination);
        monitor = ctx.createGain(); monitor.gain.value = q('.mon').checked ? 1 : 0; srcNode.connect(monitor).connect(ctx.destination);
        node.port.onmessage = (e) => { const d = e.data; if (d.level != null) lvl = Math.max(d.level, lvl * 0.8); if (d.chunk) chunks.push(d.chunk); if (d.stopped) finishRec(); };
        msg(`Ready · ${ctx.sampleRate / 1000} kHz`);
        const devs = await navigator.mediaDevices.enumerateDevices(), sel = q('.dev'), cur = sel.value;
        sel.innerHTML = '<option value="">Default input</option>' + devs.filter(d => d.kind === 'audioinput').map(d => `<option value="${d.deviceId}">${SP.escape(d.label || 'Input')}</option>`).join(''); sel.value = cur;
      } catch (e) { msg('Could not open the input: ' + SP.escape(e.message)); }
    }
    function close() { if (stream) stream.getTracks().forEach(t => t.stop()); if (ctx) ctx.close(); stream = null; ctx = null; node = null; }
    let resolveDone = null;
    function finishRec() {
      if (!chunks.length) { msg('Nothing was recorded.'); return; }
      const nc = chunks[0].length, n = chunks.reduce((s, c) => s + c[0].length, 0), ch = [];
      for (let c = 0; c < nc; c++) { const a = new Float32Array(n); let o = 0; for (const k of chunks) { a.set(k[c], o); o += k[c].length; } ch.push(a); }
      const sr = ctx.sampleRate; chunks = [];
      app.addDoc(new SP.AudioDoc({ name: 'Recording ' + new Date().toLocaleTimeString().replace(/:/g, '.') + '.wav', sr, ch, unsaved: true }));
      if (resolveDone) resolveDone();
    }
    function tick() { raf = requestAnimationFrame(tick); const db = lvl > 0 ? 20 * Math.log10(lvl) : -90; q('.rec-meter i').style.width = SP.clamp((db + 60) / 60 * 100, 0, 100) + '%'; q('.rec-meter i').className = db > -1 ? 'hot' : ''; if (recording && ctx) q('.rec-time').textContent = SP.fmtClock(ctx.currentTime - startT); lvl *= 0.95; }
    q('.dev').onchange = open; q('.nch').onchange = open; q('.mon').onchange = () => { if (monitor) monitor.gain.value = q('.mon').checked ? 1 : 0; };
    const left = el('button', 'rec', '● Record');
    left.onclick = () => {
      if (!node) return;
      if (!recording) { chunks = []; node.port.postMessage('start'); recording = true; startT = ctx.currentTime; left.textContent = '■ Stop'; left.classList.add('on'); msg('Recording…'); }
      else { node.port.postMessage('stop'); recording = false; left.textContent = '● Record'; left.classList.remove('on'); msg('Saved to a new tab. Record again, or close.'); }
    };
    tick();
    await modal({ title: 'Record', body, left, sticky: true, buttons: [{ label: 'Close', value: true }], onOpen: () => open(), onClose: () => { if (recording && node) node.port.postMessage('stop'); setTimeout(() => { cancelAnimationFrame(raf); close(); }, 300); } });
  }

  SP.Dialogs = { modal, prompt, alert, confirm, form, menu, analysisBody, batch, record };
})();
