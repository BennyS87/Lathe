// Lathe - the Audio Montage: tracks of clips for album assembly and stem work. Clips have gain, fades
// (crossfades where they overlap), their own effects, and CD track details. Snapshot undo.
(function () {
  const SP = window.Lathe, el = SP.el;
  const TH = 92, HEAD = 168, COLORS = ['#e8a54b', '#6ee7ff', '#3cf0b4', '#b48cff', '#ff7a8a', '#f2e35c', '#7aa2ff', '#ff9a4d'];

  // ---------------- model ----------------
  const Mon = {};
  Mon.create = (sr) => {
    const m = {
      id: SP.uid('mon'), kind: 'montage', name: 'Untitled Montage', path: null, sr: sr || 44100,
      tracks: [Mon.track(1)], clips: [], album: { title: '', performer: '' },
      view: { start: 0, pps: 24, cursor: 0, sel: null }, autoXfade: true, ripple: false, snap: true,
      undoStack: [], redoStack: [], v: 1, savedV: 0
    };
    m._last = Mon.snap(m);
    return m;
  };
  Mon.track = (n) => ({ id: SP.uid('tr'), name: 'Track ' + n, gain: 0, pan: 0, mute: false, solo: false });
  Mon.snap = (m) => JSON.stringify({ tracks: m.tracks, clips: m.clips, album: m.album, sr: m.sr });
  Mon.commit = (m, label) => {
    const now = Mon.snap(m); if (now === m._last) return;
    m.undoStack.push({ label, state: m._last }); if (m.undoStack.length > 200) m.undoStack.shift();
    m.redoStack = []; m._last = now; m.v++;
    SP.app.montageChanged(m);
  };
  Mon.restore = (m, state) => { const s = JSON.parse(state); m.tracks = s.tracks; m.clips = s.clips; m.album = s.album; m.sr = s.sr || m.sr; m._last = state; m.v++; };
  Mon.undo = (m) => { const u = m.undoStack.pop(); if (!u) return null; m.redoStack.push({ label: u.label, state: m._last }); Mon.restore(m, u.state); SP.app.montageChanged(m); return u.label; };
  Mon.redo = (m) => { const r = m.redoStack.pop(); if (!r) return null; m.undoStack.push({ label: r.label, state: m._last }); Mon.restore(m, r.state); SP.app.montageChanged(m); return r.label; };
  Mon.clip = (doc, track, pos) => ({
    id: SP.uid('clip'), track, src: doc.id, srcPath: doc.path || null, srcName: doc.name, pos, srcOffset: 0, len: doc.duration,
    gain: 0, fadeIn: { len: 0.005, curve: 'Equal power' }, fadeOut: { len: 0.005, curve: 'Equal power' }, fx: [],
    name: doc.name.replace(/\.[^.]+$/, ''), title: doc.name.replace(/\.[^.]+$/, ''), isrc: '', performer: '', mute: false, color: 0
  });
  Mon.end = (m) => m.clips.reduce((e, c) => Math.max(e, c.pos + c.len), 0);
  Mon.cdTracks = (m) => { const t0 = m.tracks[0] && m.tracks[0].id; return m.clips.filter(c => c.track === t0 && !c.mute).sort((a, b) => a.pos - b.pos); };
  /** add docs one after the other on a track, with a gap (or a crossfade when gap < 0) */
  Mon.addSequence = (m, docs, trackId, gap) => {
    const tr = trackId || m.tracks[0].id;
    let t = m.clips.filter(c => c.track === tr).reduce((e, c) => Math.max(e, c.pos + c.len), 0);
    const first = t === 0;
    docs.forEach((d, i) => {
      const c = Mon.clip(d, tr, first && i === 0 ? 0 : t + gap); c.color = m.clips.length % COLORS.length;
      if (gap < 0 && !(first && i === 0)) { const x = Math.min(-gap, c.len / 2); c.fadeIn = { len: x, curve: 'Equal power' }; const prev = m.clips[m.clips.length - 1]; if (prev && prev.track === tr) prev.fadeOut = { len: x, curve: 'Equal power' }; }
      m.clips.push(c); t = c.pos + c.len;
    });
  };
  Mon.autoCrossfade = (m, clip) => {
    for (const o of m.clips) {
      if (o === clip || o.track !== clip.track) continue;
      const a = Math.max(o.pos, clip.pos), b = Math.min(o.pos + o.len, clip.pos + clip.len);
      if (b - a > 0.001) {
        const ov = b - a, [first, second] = o.pos <= clip.pos ? [o, clip] : [clip, o];
        if (second.pos + second.len <= first.pos + first.len) continue; // fully inside: leave it
        first.fadeOut = { len: Math.min(ov, first.len), curve: first.fadeOut.curve || 'Equal power' };
        second.fadeIn = { len: Math.min(ov, second.len), curve: second.fadeIn.curve || 'Equal power' };
      }
    }
  };
  Mon.split = (m, clip, t) => {
    if (t <= clip.pos + 0.01 || t >= clip.pos + clip.len - 0.01) return null;
    const b = SP.deepCopy(clip); b.id = SP.uid('clip');
    const cut = t - clip.pos;
    b.pos = t; b.srcOffset = clip.srcOffset + cut; b.len = clip.len - cut; b.fadeIn = { len: 0.003, curve: 'Equal power' };
    clip.len = cut; clip.fadeOut = { len: 0.003, curve: 'Equal power' };
    m.clips.splice(m.clips.indexOf(clip) + 1, 0, b);
    return b;
  };

  // ---------------- view ----------------
  class MontageView {
    constructor(host) {
      this.root = el('div', 'montage');
      this.bar = el('div', 'mv-bar');
      this.bar.innerHTML = `<button class="small add" title="Add audio files to the selected track, one after the other">+ Add files…</button>
        <button class="small addopen" title="Add files that are open in tabs">+ From open files</button>
        <button class="small addtr">+ Track</button>
        <span class="sep"></span>
        <button class="small toggle xf" title="Overlapping clips on a track crossfade automatically">Auto crossfade</button>
        <button class="small toggle rip" title="Moving or trimming a clip moves the clips after it on the same track">Ripple</button>
        <button class="small toggle snp" title="Snap clip edges to other clips and the cursor">Snap</button>
        <span class="sep"></span>
        <label class="gaplab">Gap <input type="number" class="gap" value="2" step="0.5" min="-10" max="30"> s</label>
        <span class="mv-info"></span>`;
      this.body = el('div', 'mv-body');
      this.corner = el('div', 'mv-corner', '<span>Tracks</span>');
      this.ruler = el('canvas', 'mv-ruler');
      this.scroll = el('div', 'mv-scroll');
      this.heads = el('div', 'mv-heads');
      this.lanesWrap = el('div', 'mv-lanes');
      this.canvas = el('canvas', 'mv-canvas'); this.overlay = el('canvas', 'mv-overlay');
      this.lanesWrap.append(this.canvas, this.overlay);
      this.scroll.append(this.heads, this.lanesWrap);
      this.body.append(this.corner, this.ruler, this.scroll);
      this.root.append(this.bar, this.body);
      host.appendChild(this.root);
      this.mon = null; this.drag = null;
      this.bindBar(); this.bind();
      new ResizeObserver(() => this.layout()).observe(this.body);
    }
    setMon(m) { this.mon = m; this.renderHeads(); this.layout(); this.refreshBar(); }
    get W() { return this.lanesWrap.clientWidth; }
    xOf(t) { const v = this.mon.view; return (t - v.start) * v.pps; }
    tOf(x) { const v = this.mon.view; return v.start + x / v.pps; }
    layout() {
      if (!this.mon) return;
      const h = Math.max(this.mon.tracks.length * TH, this.scroll.clientHeight - 2);
      this.lanesWrap.style.height = h + 'px';
      const dpr = window.devicePixelRatio || 1;
      for (const c of [this.canvas, this.overlay, this.ruler]) { const w = c.clientWidth, hh = c.clientHeight; if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hh * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); } }
      this.draw();
    }
    zoomFit() { const m = this.mon, e = Math.max(10, Mon.end(m) * 1.04); m.view.pps = this.W / e; m.view.start = 0; this.draw(); }
    clampView() { const v = this.mon.view; v.pps = SP.clamp(v.pps, 0.5, 4000); v.start = Math.max(0, v.start); }
    refreshBar() {
      const m = this.mon; if (!m) return; const q = (s) => this.bar.querySelector(s);
      q('.xf').classList.toggle('on', m.autoXfade); q('.rip').classList.toggle('on', m.ripple); q('.snp').classList.toggle('on', m.snap);
      const cds = Mon.cdTracks(m);
      q('.mv-info').textContent = `${m.clips.length} clip${m.clips.length === 1 ? '' : 's'} · ${cds.length} CD track${cds.length === 1 ? '' : 's'} · ${SP.fmtClock(Mon.end(m))} · ${(m.sr / 1000).toFixed(1)} kHz`;
    }
    bindBar() {
      const q = (s) => this.bar.querySelector(s);
      const gap = () => parseFloat(q('.gap').value) || 0;
      q('.add').onclick = () => SP.app.addFilesToMontage(this.mon, null, gap());
      q('.addopen').onclick = () => SP.app.addOpenDocsToMontage(this.mon, gap());
      q('.addtr').onclick = () => { const m = this.mon; m.tracks.push(Mon.track(m.tracks.length + 1)); Mon.commit(m, 'Add track'); this.renderHeads(); this.layout(); };
      q('.xf').onclick = () => { this.mon.autoXfade = !this.mon.autoXfade; this.refreshBar(); };
      q('.rip').onclick = () => { this.mon.ripple = !this.mon.ripple; this.refreshBar(); };
      q('.snp').onclick = () => { this.mon.snap = !this.mon.snap; this.refreshBar(); };
    }
    renderHeads() {
      const m = this.mon; this.heads.innerHTML = '';
      m.tracks.forEach((t, i) => {
        const h = el('div', 'mv-head' + (m.view.track === t.id ? ' sel' : ''));
        h.style.height = TH + 'px';
        h.innerHTML = `<div class="row"><input class="tname" value="${SP.escape(t.name)}"><button class="small ms ${t.mute ? 'on' : ''}" title="Mute">M</button><button class="small ss ${t.solo ? 'on' : ''}" title="Solo">S</button></div>
          <div class="row"><label>Gain</label><input type="range" class="tg" min="-24" max="12" step="0.1" value="${t.gain}"><b class="mono">${SP.fmtDb(t.gain)}</b></div>
          <div class="row"><label>Pan</label><input type="range" class="tp" min="-1" max="1" step="0.01" value="${t.pan}"><b class="mono">${SP.fmt.pan(t.pan)}</b>${i ? '<button class="small ghost del" title="Delete track and its clips">✕</button>' : ''}</div>`;
        h.onpointerdown = (e) => { if (e.target.tagName !== 'INPUT') { m.view.track = t.id; this.heads.querySelectorAll('.mv-head').forEach(x => x.classList.remove('sel')); h.classList.add('sel'); } };
        const q = (s) => h.querySelector(s);
        q('.tname').onchange = () => { t.name = q('.tname').value; Mon.commit(m, 'Rename track'); };
        q('.ms').onclick = () => { t.mute = !t.mute; Mon.commit(m, 'Mute'); this.renderHeads(); this.draw(); };
        q('.ss').onclick = () => { t.solo = !t.solo; Mon.commit(m, 'Solo'); this.renderHeads(); this.draw(); };
        q('.tg').oninput = () => { t.gain = parseFloat(q('.tg').value); q('.tg').nextElementSibling.textContent = SP.fmtDb(t.gain); };
        q('.tg').onchange = () => Mon.commit(m, 'Track gain');
        q('.tg').ondblclick = () => { t.gain = 0; Mon.commit(m, 'Track gain'); this.renderHeads(); };
        q('.tp').oninput = () => { t.pan = parseFloat(q('.tp').value); q('.tp').nextElementSibling.textContent = SP.fmt.pan(t.pan); };
        q('.tp').onchange = () => Mon.commit(m, 'Track pan');
        q('.tp').ondblclick = () => { t.pan = 0; Mon.commit(m, 'Track pan'); this.renderHeads(); };
        if (q('.del')) q('.del').onclick = () => { m.clips = m.clips.filter(c => c.track !== t.id); m.tracks.splice(i, 1); Mon.commit(m, 'Delete track'); this.renderHeads(); this.layout(); };
        this.heads.appendChild(h);
      });
    }
    selectedClip() { const m = this.mon; return m && m.clips.find(c => c.id === m.view.sel) || null; }

    // ---------- drawing ----------
    draw() { if (!this.mon) return; this.drawRuler(); this.drawLanes(); this.drawOverlay(); this.refreshBar(); }
    drawRuler() {
      const m = this.mon, c = this.ruler, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight, v = m.view;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.fillStyle = '#0e1117'; g.fillRect(0, 0, W, H);
      const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600], step = steps.find(s => s * v.pps >= 90) || 600;
      g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.textBaseline = 'top'; g.strokeStyle = '#2f3850';
      for (let t = Math.floor(v.start / step) * step; this.xOf(t) < W; t += step) { const x = Math.round(this.xOf(t)) + 0.5; if (x < 0) continue; g.beginPath(); g.moveTo(x, H - 8); g.lineTo(x, H); g.stroke(); g.fillStyle = '#7f8aa3'; g.fillText(SP.fmtClock(t).replace(/\.000$/, ''), x + 3, 2); }
      Mon.cdTracks(m).forEach((c2, i) => {
        const x = Math.round(this.xOf(c2.pos)) + 0.5; if (x < -20 || x > W) return;
        g.fillStyle = '#3cf0b4'; g.beginPath(); g.moveTo(x, H); g.lineTo(x, 10); g.lineTo(x + 18, 10); g.lineTo(x + 18, 20); g.lineTo(x, 20); g.fill();
        g.fillStyle = '#062a1e'; g.font = 'bold 9px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.fillText(String(i + 1).padStart(2, '0'), x + 3, 11);
        g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono');
      });
    }
    drawLanes() {
      const m = this.mon, c = this.canvas, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      m.tracks.forEach((t, i) => { g.fillStyle = i % 2 ? '#0b0d12' : '#0d1016'; g.fillRect(0, i * TH, W, TH); g.fillStyle = '#161b25'; g.fillRect(0, (i + 1) * TH - 1, W, 1); });
      const soloed = m.tracks.some(t => t.solo);
      for (const clip of m.clips) {
        const ti = m.tracks.findIndex(t => t.id === clip.track); if (ti < 0) continue;
        const tr = m.tracks[ti], x0 = this.xOf(clip.pos), x1 = this.xOf(clip.pos + clip.len);
        if (x1 < 0 || x0 > W) continue;
        const y = ti * TH + 4, h = TH - 8, col = COLORS[clip.color % COLORS.length], sel = m.view.sel === clip.id;
        const dim = clip.mute || tr.mute || (soloed && !tr.solo);
        g.save(); g.globalAlpha = dim ? 0.35 : 1;
        g.fillStyle = col + '24'; g.strokeStyle = sel ? '#ffffff' : col + 'aa'; g.lineWidth = sel ? 2 : 1;
        roundRect(g, x0, y, x1 - x0, h, 5); g.fill(); g.stroke(); g.lineWidth = 1;
        g.beginPath(); g.rect(Math.max(0, x0), y, Math.min(W, x1) - Math.max(0, x0), h); g.clip();
        // waveform, scaled by the clip's gain envelope
        const doc = SP.app.docById(clip.src), mid = y + h / 2 + 6, amp = (h - 18) / 2;
        if (doc) {
          g.fillStyle = col + 'cc';
          const spp = doc.sr / m.view.pps;
          for (let px = Math.max(0, Math.floor(x0)); px < Math.min(W, x1); px++) {
            const tc = this.tOf(px) - clip.pos, s = (clip.srcOffset + tc) * doc.sr;
            let lo = 0, hi = 0; for (let ch = 0; ch < doc.channels; ch++) { const r = doc.range(ch, s, s + spp); if (r) { lo = Math.min(lo, r[0]); hi = Math.max(hi, r[1]); } }
            const gn = SP.clipGainAt(clip, tc);
            g.fillRect(px, mid - hi * amp * gn, 1, Math.max(1, (hi - lo) * amp * gn));
          }
        } else { g.fillStyle = '#ff3b4e'; g.fillText('Missing: ' + (clip.srcName || ''), x0 + 6, mid); }
        // envelope line and fade handles
        g.strokeStyle = 'rgba(255,255,255,.75)'; g.beginPath();
        const steps = Math.max(2, Math.min(400, Math.round((x1 - x0) / 3)));
        for (let k = 0; k <= steps; k++) { const tc = clip.len * k / steps, gn = SP.clipGainAt(clip, tc) / Math.pow(10, (clip.gain || 0) / 20), yy = y + 16 + (1 - gn) * (h - 18); const xx = x0 + (x1 - x0) * k / steps; if (k) g.lineTo(xx, yy); else g.moveTo(xx, yy); }
        g.stroke();
        g.fillStyle = '#fff';
        const hx1 = this.xOf(clip.pos + clip.fadeIn.len), hx2 = this.xOf(clip.pos + clip.len - clip.fadeOut.len);
        g.fillRect(hx1 - 3, y + 13, 6, 6); g.fillRect(hx2 - 3, y + 13, 6, 6);
        // label
        g.fillStyle = 'rgba(9,10,13,.6)'; g.fillRect(x0, y, x1 - x0, 14);
        g.fillStyle = '#e7ecf3'; g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--sans'); g.textBaseline = 'top';
        let label = clip.name || '';
        if (ti === 0 && !clip.mute) { const n = Mon.cdTracks(m).indexOf(clip); if (n >= 0) label = String(n + 1).padStart(2, '0') + '  ' + label; }
        if (clip.gain) label += '  ' + SP.fmtDb(clip.gain) + ' dB';
        if (clip.fx && clip.fx.some(f => f.on)) label += '  · FX';
        if (clip.mute) label += '  (muted)';
        g.fillText(label, Math.max(x0, 0) + 5, y + 2);
        g.restore();
      }
      // crossfade zones
      for (const a of m.clips) for (const b of m.clips) {
        if (a === b || a.track !== b.track || b.pos <= a.pos) continue;
        const s = b.pos, e = Math.min(a.pos + a.len, b.pos + b.len); if (e - s <= 0.001) continue;
        const ti = m.tracks.findIndex(t => t.id === a.track);
        g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(this.xOf(s), ti * TH + 4, this.xOf(e) - this.xOf(s), TH - 8);
      }
    }
    drawOverlay() {
      const m = this.mon; if (!m) return;
      const c = this.overlay, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      const cx = this.xOf(m.view.cursor); if (cx >= 0 && cx <= W) { g.fillStyle = '#e7ecf3'; g.fillRect(Math.round(cx), 0, 1, H); }
      const pp = SP.app.playPos(); if (pp != null && SP.app.engine.mon === m) { const px = this.xOf(pp); if (px >= 0 && px <= W) { g.fillStyle = '#e8a54b'; g.fillRect(Math.round(px) - 1, 0, 2, H); } if (px > W - 20) { m.view.start += (W * 0.8) / m.view.pps; this.draw(); } }
      if (this.snapX != null) { g.fillStyle = '#6ee7ff'; g.fillRect(Math.round(this.snapX), 0, 1, H); }
      if (this.tip) { g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono'); const w = g.measureText(this.tip.text).width + 10; g.fillStyle = 'rgba(14,17,23,.9)'; g.fillRect(this.tip.x + 10, this.tip.y - 8, w, 16); g.fillStyle = '#cfd6e4'; g.textBaseline = 'middle'; g.fillText(this.tip.text, this.tip.x + 15, this.tip.y); }
    }

    // ---------- interaction ----------
    hit(x, y) {
      const m = this.mon, ti = Math.floor(y / TH), tr = m.tracks[ti];
      if (!tr) return { ti: -1 };
      const cy = y - ti * TH;
      for (let i = m.clips.length - 1; i >= 0; i--) {
        const c = m.clips[i]; if (c.track !== tr.id) continue;
        const x0 = this.xOf(c.pos), x1 = this.xOf(c.pos + c.len); if (x < x0 - 3 || x > x1 + 3) continue;
        const hx1 = this.xOf(c.pos + c.fadeIn.len), hx2 = this.xOf(c.pos + c.len - c.fadeOut.len);
        if (cy < 26 && Math.abs(x - hx1) < 7) return { ti, clip: c, zone: 'fadein' };
        if (cy < 26 && Math.abs(x - hx2) < 7) return { ti, clip: c, zone: 'fadeout' };
        if (x - x0 < 6) return { ti, clip: c, zone: 'trimL' };
        if (x1 - x < 6) return { ti, clip: c, zone: 'trimR' };
        return { ti, clip: c, zone: 'move' };
      }
      return { ti, track: tr };
    }
    snapT(t, exclude, offs) {
      const m = this.mon; offs = offs || [0];
      if (!m.snap) { this.snapX = null; return t; }
      const cands = [0, m.view.cursor, ...m.clips.filter(c => c !== exclude).flatMap(c => [c.pos, c.pos + c.len])];
      let best = t, bd = 8 / m.view.pps, hitK = null;
      for (const k of cands) for (const off of offs) { const d = Math.abs(t + off - k); if (d < bd) { bd = d; best = k - off; hitK = k; } }
      this.snapX = hitK != null ? this.xOf(hitK) : null;
      return best;
    }
    bind() {
      const ov = this.overlay;
      const pos = (e, elm) => { const r = (elm || ov).getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      ov.addEventListener('pointerdown', (e) => {
        if (!this.mon || e.button === 2) return; ov.setPointerCapture(e.pointerId); SP.app.focusArea('editor');
        const m = this.mon, p = pos(e), h = this.hit(p.x, p.y);
        if (h.clip) {
          let clip = h.clip;
          let copied = false;
          if (e.altKey && h.zone === 'move') { clip = SP.deepCopy(clip); clip.id = SP.uid('clip'); m.clips.push(clip); copied = true; }
          m.view.sel = clip.id; m.view.track = clip.track;
          const after = m.clips.filter(c => c !== clip && c.track === clip.track && c.pos >= clip.pos + clip.len - 1e-6).map(c => ({ c, pos: c.pos }));
          this.drag = { zone: h.zone, clip, t0: this.tOf(p.x), y0: p.y, orig: SP.deepCopy(clip), after, moved: false, copied };
          SP.app.clipSelected(clip); this.draw(); return;
        }
        m.view.sel = null; if (h.track) m.view.track = h.track.id;
        m.view.cursor = Math.max(0, this.tOf(p.x)); SP.app.clipSelected(null); SP.app.cursorMoved(); this.renderHeads(); this.draw();
      });
      ov.addEventListener('pointermove', (e) => {
        if (!this.mon) return; const m = this.mon, p = pos(e), dr = this.drag;
        if (!dr) {
          const h = this.hit(p.x, p.y);
          ov.style.cursor = !h.clip ? 'default' : h.zone === 'move' ? 'grab' : h.zone === 'fadein' || h.zone === 'fadeout' ? 'nesw-resize' : 'ew-resize';
          return;
        }
        const c = dr.clip, o = dr.orig, dt = this.tOf(p.x) - dr.t0;
        if (!dr.moved && Math.abs(dt * m.view.pps) < 3 && Math.abs(p.y - dr.y0) < 4) return;
        dr.moved = true;
        const doc = SP.app.docById(c.src), srcDur = doc ? doc.duration : o.srcOffset + o.len;
        if (dr.zone === 'move') {
          let np = Math.max(0, o.pos + dt);
          np = this.snapT(np, c, [0, o.len]);
          c.pos = Math.max(0, np);
          const ti = SP.clamp(Math.floor(p.y / TH), 0, m.tracks.length - 1); c.track = m.tracks[ti].id;
          if (m.ripple) for (const a of dr.after) a.c.pos = Math.max(0, a.pos + (c.pos - o.pos));
          this.tip = { x: p.x, y: p.y, text: SP.fmtClock(c.pos) };
        } else if (dr.zone === 'trimL') {
          let d = SP.clamp(dt, -o.srcOffset, o.len - 0.02);
          const np = this.snapT(o.pos + d, c); d = SP.clamp(np - o.pos, -o.srcOffset, o.len - 0.02);
          c.pos = o.pos + d; c.srcOffset = o.srcOffset + d; c.len = o.len - d;
          c.fadeIn.len = Math.min(c.fadeIn.len, c.len - c.fadeOut.len);
          this.tip = { x: p.x, y: p.y, text: 'Start ' + SP.fmtClock(c.pos) };
        } else if (dr.zone === 'trimR') {
          let ne = this.snapT(o.pos + o.len + dt, c);
          c.len = SP.clamp(ne - o.pos, 0.02, srcDur - o.srcOffset);
          c.fadeOut.len = Math.min(c.fadeOut.len, c.len - c.fadeIn.len);
          if (m.ripple) for (const a of dr.after) a.c.pos = Math.max(0, a.pos + (c.len - o.len));
          this.tip = { x: p.x, y: p.y, text: 'Length ' + SP.fmtClock(c.len) };
        } else if (dr.zone === 'fadein') {
          c.fadeIn.len = SP.clamp(o.fadeIn.len + dt, 0, c.len - c.fadeOut.len); this.tip = { x: p.x, y: p.y, text: 'Fade in ' + SP.fmt.ms(c.fadeIn.len) };
        } else if (dr.zone === 'fadeout') {
          c.fadeOut.len = SP.clamp(o.fadeOut.len - dt, 0, c.len - c.fadeIn.len); this.tip = { x: p.x, y: p.y, text: 'Fade out ' + SP.fmt.ms(c.fadeOut.len) };
        }
        this.drawLanes(); this.drawRuler(); this.drawOverlay();
      });
      const up = () => {
        const dr = this.drag; this.drag = null; this.snapX = null; this.tip = null; if (!dr) return;
        const m = this.mon;
        if (dr.moved || dr.copied) {
          if (m.autoXfade && (dr.zone === 'move' || dr.zone.startsWith('trim'))) Mon.autoCrossfade(m, dr.clip);
          Mon.commit(m, dr.copied ? 'Copy clip' : { move: 'Move clip', trimL: 'Trim clip', trimR: 'Trim clip', fadein: 'Fade in', fadeout: 'Fade out' }[dr.zone]);
          SP.app.clipSelected(dr.clip);
        }
        this.draw();
      };
      ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
      ov.addEventListener('dblclick', (e) => { const h = this.hit(pos(e).x, pos(e).y); if (h.clip) SP.app.openDocTab(h.clip.src); });
      ov.addEventListener('contextmenu', (e) => { e.preventDefault(); const p = pos(e), h = this.hit(p.x, p.y); if (h.clip) { this.mon.view.sel = h.clip.id; SP.app.clipSelected(h.clip); this.draw(); SP.app.clipMenu(e, this.mon, h.clip, this.tOf(p.x)); } });
      const wheel = (e) => {
        if (!this.mon) return; const v = this.mon.view;
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); const x = pos(e, this.lanesWrap).x, t = this.tOf(x); v.pps *= Math.exp(-e.deltaY * 0.004); this.clampView(); v.start = t - x / v.pps; this.clampView(); this.draw(); return; }
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) { e.preventDefault(); v.start += (e.shiftKey ? e.deltaY : e.deltaX) / v.pps; this.clampView(); this.draw(); }
      };
      ov.addEventListener('wheel', wheel, { passive: false });
      this.ruler.addEventListener('wheel', wheel, { passive: false });
      this.ruler.addEventListener('pointerdown', (e) => { if (!this.mon) return; this.mon.view.cursor = Math.max(0, this.tOf(pos(e, this.ruler).x)); SP.app.cursorMoved(); this.drawOverlay(); });
      // drop files onto a track
      this.lanesWrap.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
      this.lanesWrap.addEventListener('drop', (e) => {
        e.preventDefault(); e.stopPropagation(); if (!this.mon) return;
        const p = pos(e, this.lanesWrap), ti = SP.clamp(Math.floor(p.y / TH), 0, this.mon.tracks.length - 1);
        SP.app.dropFilesOnMontage(this.mon, [...e.dataTransfer.files], this.mon.tracks[ti].id, Math.max(0, this.tOf(p.x)));
      });
    }
  }
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath(); }

  // ---------------- inspector panes (tool window) ----------------
  function clipPane(host, m, clip) {
    host.innerHTML = '';
    if (!clip) { host.appendChild(el('div', 'empty', 'Select a clip to edit its gain, fades, effects and CD details. Drag clip edges to trim, the white squares to set fades; Alt-drag copies a clip.')); return; }
    const commit = (label) => { Mon.commit(m, label); SP.app.montageView.draw(); };
    const f = el('div', 'clip-form');
    f.innerHTML = `<div class="grid">
      <label>Name<input class="nm" value="${SP.escape(clip.name)}"></label>
      <label>Gain (dB)<input type="number" class="gn" step="0.1" value="${(+clip.gain).toFixed(1)}"></label>
      <label>Position<input type="number" class="ps" step="0.01" value="${clip.pos.toFixed(3)}"></label>
      <label>Length<input type="number" class="ln" step="0.01" value="${clip.len.toFixed(3)}"></label>
      <label>Fade in (s)<input type="number" class="fi" step="0.01" min="0" value="${clip.fadeIn.len.toFixed(3)}"></label>
      <label>Curve<select class="fic">${SP.DSP.FADES.map(x => `<option ${x === clip.fadeIn.curve ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>Fade out (s)<input type="number" class="fo" step="0.01" min="0" value="${clip.fadeOut.len.toFixed(3)}"></label>
      <label>Curve<select class="foc">${SP.DSP.FADES.map(x => `<option ${x === clip.fadeOut.curve ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>CD title<input class="ti" value="${SP.escape(clip.title || '')}"></label>
      <label>Performer<input class="pf" value="${SP.escape(clip.performer || '')}"></label>
      <label>ISRC<input class="is" value="${SP.escape(clip.isrc || '')}" placeholder="CC-XXX-YY-NNNNN"></label>
      <label class="chk"><input type="checkbox" class="mu" ${clip.mute ? 'checked' : ''}> Mute clip</label>
      </div>
      <div class="row"><button class="small open">Open source</button><button class="small lvl" title="Set the clip gain so the clip measures the loudness target">Gain to target loudness</button><button class="small split" title="Split at the cursor">Split at cursor</button><button class="small del">Delete clip</button></div>
      <div class="cfx-title">Clip effects <select class="cfxadd"><option value="">+ Add…</option>${SP.FX.MASTER_ORDER.map(t => `<option value="${t}">${SP.FX.TYPES[t].name}</option>`).join('')}</select></div>
      <div class="cfx"></div>
      <div class="src mono">Source: ${SP.escape(clip.srcPath || clip.srcName || '')} · from ${SP.fmtClock(clip.srcOffset)}</div>`;
    host.appendChild(f);
    const q = (s) => f.querySelector(s), num = (s) => parseFloat(q(s).value);
    q('.nm').onchange = () => { clip.name = q('.nm').value; commit('Rename clip'); };
    q('.gn').onchange = () => { clip.gain = SP.clamp(num('.gn') || 0, -60, 24); commit('Clip gain'); };
    q('.ps').onchange = () => { clip.pos = Math.max(0, num('.ps') || 0); if (m.autoXfade) Mon.autoCrossfade(m, clip); commit('Move clip'); clipPane(host, m, clip); };
    q('.ln').onchange = () => { const d = SP.app.docById(clip.src); clip.len = SP.clamp(num('.ln') || 0.02, 0.02, d ? d.duration - clip.srcOffset : clip.len); commit('Trim clip'); clipPane(host, m, clip); };
    q('.fi').onchange = () => { clip.fadeIn.len = SP.clamp(num('.fi') || 0, 0, clip.len - clip.fadeOut.len); commit('Fade in'); };
    q('.fo').onchange = () => { clip.fadeOut.len = SP.clamp(num('.fo') || 0, 0, clip.len - clip.fadeIn.len); commit('Fade out'); };
    q('.fic').onchange = () => { clip.fadeIn.curve = q('.fic').value; commit('Fade curve'); };
    q('.foc').onchange = () => { clip.fadeOut.curve = q('.foc').value; commit('Fade curve'); };
    q('.ti').onchange = () => { clip.title = q('.ti').value; commit('CD title'); SP.app.refreshToolWin(); };
    q('.pf').onchange = () => { clip.performer = q('.pf').value; commit('Performer'); };
    q('.is').onchange = () => { clip.isrc = q('.is').value.toUpperCase(); commit('ISRC'); };
    q('.mu').onchange = () => { clip.mute = q('.mu').checked; commit('Mute clip'); };
    q('.open').onclick = () => SP.app.openDocTab(clip.src);
    q('.lvl').onclick = () => SP.app.levelClips(m, [clip]);
    q('.split').onclick = () => { const b = Mon.split(m, clip, m.view.cursor); if (!b) { SP.app.status('Put the cursor inside the clip to split it'); return; } commit('Split clip'); };
    q('.del').onclick = () => { m.clips.splice(m.clips.indexOf(clip), 1); m.view.sel = null; commit('Delete clip'); SP.app.clipSelected(null); };
    const cfx = q('.cfx');
    const hooks = { commit: (label) => commit(label || 'Clip effect'), touch: () => SP.app.montageTouched(m) };
    const renderFx = () => { cfx.innerHTML = ''; clip.fx.forEach((fx, i) => cfx.appendChild(SP.FxUI.fxCard(clip.fx, fx, i, renderFx, hooks))); };
    q('.cfxadd').onchange = () => { const t = q('.cfxadd').value; if (!t) return; clip.fx.push(SP.FX.create(t)); q('.cfxadd').value = ''; commit('Add clip effect'); renderFx(); };
    renderFx();
  }
  function cdPane(host, m) {
    host.innerHTML = '';
    const cds = Mon.cdTracks(m);
    const w = el('div', 'cd-pane');
    w.innerHTML = `<div class="row"><label>Album <input class="at" value="${SP.escape(m.album.title || '')}" placeholder="Album title"></label><label>Artist <input class="ap" value="${SP.escape(m.album.performer || '')}" placeholder="Performer"></label>
      <span class="grow"></span><button class="small lvl" title="Set every CD track's clip gain so each measures the loudness target">Level tracks to target</button><button class="small cue">Export cue sheet…</button><button class="small accent ren">Render album…</button></div>
      <table class="cdt"><thead><tr><th>#</th><th>Title</th><th>Start</th><th>Length</th><th>Pause before</th><th>ISRC</th><th>Clip gain</th></tr></thead><tbody></tbody></table>
      <div class="hint">CD tracks are the clips on the first track, in order. Pauses are the gaps between them; overlapping clips crossfade.</div>`;
    const tb = w.querySelector('tbody');
    cds.forEach((c, i) => {
      const prevEnd = i ? cds[i - 1].pos + cds[i - 1].len : 0;
      const tr = el('tr', m.view.sel === c.id ? 'sel' : '');
      tr.innerHTML = `<td>${String(i + 1).padStart(2, '0')}</td><td><input class="t" value="${SP.escape(c.title || c.name || '')}"></td><td class="mono">${SP.fmtCd(c.pos)}</td><td class="mono">${SP.fmtCd(c.len)}</td><td class="mono">${i ? (c.pos - prevEnd >= 0 ? SP.fmt.sec(c.pos - prevEnd) : 'x-fade ' + SP.fmt.sec(prevEnd - c.pos)) : SP.fmt.sec(c.pos)}</td><td><input class="i" value="${SP.escape(c.isrc || '')}"></td><td class="mono">${SP.fmtDb(c.gain)} dB</td>`;
      tr.querySelector('.t').onchange = (e) => { c.title = e.target.value; Mon.commit(m, 'CD title'); SP.app.montageView.draw(); };
      tr.querySelector('.i').onchange = (e) => { c.isrc = e.target.value.toUpperCase(); Mon.commit(m, 'ISRC'); };
      tr.onclick = (e) => { if (e.target.tagName === 'INPUT') return; m.view.sel = c.id; m.view.cursor = c.pos; SP.app.montageView.draw(); SP.app.clipSelected(c, true); };
      tb.appendChild(tr);
    });
    if (!cds.length) tb.innerHTML = '<tr><td colspan="7" class="empty">No clips on the first track yet.</td></tr>';
    host.appendChild(w);
    const q = (s) => w.querySelector(s);
    q('.at').onchange = () => { m.album.title = q('.at').value; Mon.commit(m, 'Album title'); };
    q('.ap').onchange = () => { m.album.performer = q('.ap').value; Mon.commit(m, 'Album artist'); };
    q('.lvl').onclick = () => SP.app.levelClips(m, cds);
    q('.cue').onclick = () => SP.app.command('export-cue');
    q('.ren').onclick = () => SP.app.command('render');
  }

  SP.Montage = Mon; SP.MontageView = MontageView; SP.MontagePanes = { clipPane, cdPane }; SP.Montage.COLORS = COLORS;
})();
