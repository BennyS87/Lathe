// Lathe - the audio document: samples, markers, view state, splice-based undo / redo and waveform peaks.
(function () {
  const SP = window.Lathe;
  const UNDO_BYTES = 900 * 1024 * 1024;
  const MARKER_TYPES = {
    marker: { label: 'Marker', color: '#ffb547' }, cd: { label: 'CD track start', color: '#3cf0b4' }, cdend: { label: 'CD track end', color: '#1fa37a' },
    region: { label: 'Region', color: '#6ee7ff' }, loop: { label: 'Loop', color: '#b48cff' }
  };

  class AudioDoc {
    constructor(o) {
      this.id = SP.uid('doc'); this.kind = 'audio';
      this.name = o.name || 'Untitled'; this.path = o.path || null;
      this.sr = o.sr; this.ch = o.ch;
      this.format = o.format || { key: 'wav24' };
      this.markers = (o.markers || []).map(m => Object.assign({ id: SP.uid('mk'), end: null, name: '' }, m));
      this.undoStack = []; this.redoStack = []; this.v = 1; this.savedV = o.path && !o.unsaved ? 1 : 0;
      this.hidden = !!o.hidden; // pool entries for montages are not shown as tabs
      this.view = { start: 0, spp: 0, sel: null, cursor: 0, mode: 'wave', vzoom: 1, spec: null, fmin: 20 };
      this._peaks = null;
    }
    get length() { return this.ch[0].length; }
    get duration() { return this.length / this.sr; }
    get channels() { return this.ch.length; }
    get dirty() { return this.v !== this.savedV; }
    markSaved() { this.savedV = this.v; }
    snd() { return { sr: this.sr, ch: this.ch }; }
    segment(a, b, chans) {
      a = Math.max(0, Math.min(this.length, a)); b = Math.max(a, Math.min(this.length, b));
      return { sr: this.sr, ch: (chans || this.ch.map((_, i) => i)).map(c => this.ch[c].slice(a, b)) };
    }
    bytes() { return this.length * this.ch.length * 4; }

    // -------- splicing (every sample edit goes through here) --------
    _splice(a, n, ins, sr) {
      const old = this.ch.map(c => c.slice(a, a + n));
      const newLen = ins[0].length;
      const out = ins.map((seg, c) => {
        const src = this.ch[c] || this.ch[0];
        const x = new Float32Array(this.length - n + newLen);
        x.set(src.subarray(0, a)); x.set(seg, a); x.set(src.subarray(a + n), a + newLen);
        return x;
      });
      this.ch = out; if (sr) this.sr = sr;
      return old;
    }
    /** replace n samples at a with `ins` (array of channel arrays; may change channel count when a=0, n=length) */
    replace(a, n, ins, label, opt) {
      const o = opt || {};
      const before = { markers: SP.deepCopy(this.markers), sr: this.sr };
      const removed = this._splice(a, n, ins, o.sr);
      const newLen = ins[0].length;
      if (o.markers) this.markers = o.markers;
      else if (newLen !== n) this.shiftMarkers(a, n, newLen);
      if (o.sr && o.sr !== before.sr) { const k = o.sr / before.sr; for (const m of this.markers) { m.pos = Math.round(m.pos * k); if (m.end != null) m.end = Math.round(m.end * k); } }
      this.pushUndo({ label, a, removed, inserted: ins.map(c => c.slice()), markersBefore: before.markers, markersAfter: SP.deepCopy(this.markers), srBefore: before.sr, srAfter: this.sr });
      this.changed();
    }
    shiftMarkers(a, n, newLen) {
      const d = newLen - n, endOld = a + n;
      const keep = [];
      for (const m of this.markers) {
        const mv = (p) => p >= endOld ? p + d : p > a + newLen ? a + newLen : p;
        m.pos = mv(m.pos); if (m.end != null) { m.end = mv(m.end); if (m.end <= m.pos) m.end = null; }
        keep.push(m);
      }
      this.markers = keep;
    }
    setMarkers(label, markers) {
      const before = SP.deepCopy(this.markers);
      this.markers = markers;
      this.pushUndo({ label, markersOnly: true, markersBefore: before, markersAfter: SP.deepCopy(markers) });
      this.changed(true);
    }
    pushUndo(op) {
      op.bytes = op.markersOnly ? 1000 : (op.removed[0].length * op.removed.length + op.inserted[0].length * op.inserted.length) * 4;
      this.undoStack.push(op); this.redoStack = [];
      let total = this.undoStack.reduce((s, u) => s + u.bytes, 0);
      while (total > UNDO_BYTES && this.undoStack.length > 1) total -= this.undoStack.shift().bytes;
      if (this.undoStack.length > 300) this.undoStack.shift();
    }
    undo() {
      const op = this.undoStack.pop(); if (!op) return null;
      if (!op.markersOnly) this._splice(op.a, op.inserted[0].length, op.removed, op.srBefore);
      this.markers = SP.deepCopy(op.markersBefore);
      this.redoStack.push(op); this.changed(op.markersOnly);
      return op.label;
    }
    redo() {
      const op = this.redoStack.pop(); if (!op) return null;
      if (!op.markersOnly) this._splice(op.a, op.removed[0].length, op.inserted, op.srAfter);
      this.markers = SP.deepCopy(op.markersAfter);
      this.undoStack.push(op); this.changed(op.markersOnly);
      return op.label;
    }
    changed(markersOnly) {
      this.v++;
      if (!markersOnly) { this._peaks = null; this._ab = null; }
      const L = this.length, vw = this.view;
      if (vw.sel) { vw.sel.a = Math.min(vw.sel.a, L); vw.sel.b = Math.min(vw.sel.b, L); if (vw.sel.b - vw.sel.a < 1) vw.sel = null; }
      vw.cursor = Math.min(vw.cursor, L);
      if (SP.app) SP.app.docChanged(this, markersOnly);
    }

    // -------- peaks: min/max per block at several resolutions --------
    peaks() {
      if (this._peaks) return this._peaks;
      const levels = [];
      let block = 32;
      const nc = this.ch.length;
      // level 0 straight from the samples
      const n0 = Math.ceil(this.length / block), l0 = { block, min: [], max: [] };
      for (let c = 0; c < nc; c++) {
        const x = this.ch[c], mn = new Float32Array(n0), mx = new Float32Array(n0);
        for (let b = 0; b < n0; b++) { let lo = 1e9, hi = -1e9; const e = Math.min(x.length, (b + 1) * block); for (let i = b * block; i < e; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; } mn[b] = lo === 1e9 ? 0 : lo; mx[b] = hi === -1e9 ? 0 : hi; }
        l0.min.push(mn); l0.max.push(mx);
      }
      levels.push(l0);
      while (levels[levels.length - 1].min[0].length > 512) {
        const p = levels[levels.length - 1], n = Math.ceil(p.min[0].length / 4), l = { block: p.block * 4, min: [], max: [] };
        for (let c = 0; c < nc; c++) {
          const mn = new Float32Array(n), mx = new Float32Array(n), pm = p.min[c], px = p.max[c];
          for (let b = 0; b < n; b++) { let lo = 1e9, hi = -1e9; for (let i = b * 4; i < Math.min(pm.length, b * 4 + 4); i++) { if (pm[i] < lo) lo = pm[i]; if (px[i] > hi) hi = px[i]; } mn[b] = lo; mx[b] = hi; }
          l.min.push(mn); l.max.push(mx);
        }
        levels.push(l);
      }
      return (this._peaks = levels);
    }
    /** min/max of channel c between samples a and b using the best peaks level */
    range(c, a, b) {
      a = Math.max(0, Math.floor(a)); b = Math.min(this.length, Math.ceil(b));
      if (b <= a) return null;
      const span = b - a, x = this.ch[c];
      if (span <= 64) { let lo = 1e9, hi = -1e9; for (let i = a; i < b; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; } return [lo, hi]; }
      const L = this.peaks();
      let lv = L[0]; for (const l of L) if (l.block * 2 <= span) lv = l;
      const b0 = Math.floor(a / lv.block), b1 = Math.ceil(b / lv.block);
      let lo = 1e9, hi = -1e9; const mn = lv.min[c], mx = lv.max[c];
      for (let i = b0; i < Math.min(mn.length, b1); i++) { if (mn[i] < lo) lo = mn[i]; if (mx[i] > hi) hi = mx[i]; }
      return [lo, hi];
    }
    // nearest zero crossing (on any channel's sum) within `radius` samples
    zeroCross(p, radius) {
      const x = this.ch, n = this.length; radius = radius || 2000;
      const sum = (i) => { let s = 0; for (const c of x) s += c[i]; return s; };
      for (let d = 0; d < radius; d++) {
        for (const q of [p + d, p - d]) if (q > 0 && q < n && (sum(q - 1) <= 0) !== (sum(q) <= 0)) return q;
      }
      return p;
    }
  }

  SP.AudioDoc = AudioDoc;
  SP.MARKER_TYPES = MARKER_TYPES;
})();
