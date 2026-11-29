// Lathe - the Audio Editor view: overview, ruler with markers, waveform and spectrum lanes, selection
// (time, per channel, or a time x frequency rectangle for spectral editing), pencil tool and the playhead.
(function () {
  const SP = window.Lathe, el = SP.el;
  const GUT = 46; // left gutter for the amplitude / frequency scale
  // colour map for spectrograms (dark blue → violet → orange → pale yellow)
  const CMAP = (() => {
    const stops = [[0, 6, 7, 14], [0.18, 22, 18, 58], [0.36, 72, 22, 110], [0.55, 168, 40, 100], [0.72, 238, 96, 46], [0.88, 252, 186, 70], [1, 255, 250, 210]];
    const m = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const [t0, r0, g0, b0] = stops[k], [t1, r1, g1, b1] = stops[k + 1], u = (t - t0) / (t1 - t0);
      m[i * 3] = r0 + (r1 - r0) * u; m[i * 3 + 1] = g0 + (g1 - g0) * u; m[i * 3 + 2] = b0 + (b1 - b0) * u;
    }
    return m;
  })();

  class WaveView {
    constructor(host) {
      this.host = host;
      this.root = el('div', 'waveview');
      this.head = el('div', 'wv-head');
      this.overview = el('canvas', 'wv-overview');
      this.ruler = el('canvas', 'wv-ruler');
      this.stage = el('div', 'wv-stage');
      this.canvas = el('canvas', 'wv-main'); this.overlay = el('canvas', 'wv-overlay');
      this.stage.append(this.canvas, this.overlay);
      this.root.append(this.head, this.overview, this.ruler, this.stage);
      host.appendChild(this.root);
      this.doc = null; this.drag = null; this.hoverX = -1; this.specCache = {}; this.tool = 'select';
      this.bind();
      new ResizeObserver(() => this.layout()).observe(this.stage);
    }
    setDoc(doc) {
      this.doc = doc;
      if (doc && !doc.view.spp) this.zoomFit();
      this.specCache = {};
      this.layout();
    }
    get W() { return this.canvas.clientWidth; }
    get H() { return this.canvas.clientHeight; }
    dataW() { return Math.max(10, this.W - GUT); }
    layout() {
      const dpr = window.devicePixelRatio || 1;
      for (const c of [this.canvas, this.overlay, this.overview, this.ruler]) {
        const w = c.clientWidth, h = c.clientHeight;
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      }
      this.clampView(); this.draw();
    }
    // ---------- coordinates ----------
    xOf(s) { const v = this.doc.view; return GUT + (s - v.start) / v.spp; }
    sOf(x) { const v = this.doc.view; return v.start + (x - GUT) * v.spp; }
    clampView() {
      const d = this.doc; if (!d) return;
      const v = d.view, w = this.dataW();
      const maxSpp = Math.max(d.length / w * 1.02, 0.01);
      v.spp = SP.clamp(v.spp || maxSpp, 1 / 64, Math.max(maxSpp, 1 / 64));
      v.start = SP.clamp(v.start, 0, Math.max(0, d.length - w * v.spp * 0.98));
    }
    zoomFit() { const d = this.doc; if (!d) return; d.view.spp = Math.max(d.length, 1) / this.dataW(); d.view.start = 0; this.clampView(); this.draw(); }
    zoomAt(factor, x) {
      const v = this.doc.view, s = this.sOf(x == null ? GUT + this.dataW() / 2 : x);
      v.spp *= factor; this.clampView(); v.start = s - ((x == null ? GUT + this.dataW() / 2 : x) - GUT) * v.spp; this.clampView(); this.draw();
    }
    zoomTo(a, b) { const v = this.doc.view; v.spp = Math.max(1 / 64, (b - a) / this.dataW() * 1.06); v.start = a - (b - a) * 0.03; this.clampView(); this.draw(); }
    ensureVisible(s) {
      const v = this.doc.view, w = this.dataW();
      if (s < v.start || s > v.start + w * v.spp) { v.start = s - w * v.spp * 0.1; this.clampView(); this.draw(); }
    }
    lanes() { // [{c, kind:'wave'|'spec', y, h}]
      const d = this.doc, H = this.H, nc = d.channels, mode = d.view.mode;
      const kinds = mode === 'both' ? ['wave', 'spec'] : [mode === 'spec' ? 'spec' : 'wave'];
      const out = [], n = nc * kinds.length, gap = 3, h = (H - gap * (n - 1)) / n;
      let i = 0;
      for (const k of kinds) for (let c = 0; c < nc; c++) { out.push({ c, kind: k, y: i * (h + gap), h }); i++; }
      return out;
    }
    laneAt(y) { return this.lanes().find(l => y >= l.y && y < l.y + l.h) || null; }
    freqOf(y, lane) { const d = this.doc, fmin = d.view.fmin || 20, fmax = d.sr / 2; const t = 1 - (y - lane.y) / lane.h; return fmin * Math.pow(fmax / fmin, SP.clamp(t, 0, 1)); }
    yOfFreq(f, lane) { const d = this.doc, fmin = d.view.fmin || 20, fmax = d.sr / 2; return lane.y + (1 - Math.log(f / fmin) / Math.log(fmax / fmin)) * lane.h; }

    // ---------- drawing ----------
    draw() {
      if (!this.doc) return;
      this.drawHead(); this.drawOverview(); this.drawRuler(); this.drawMain(); this.drawOverlay();
    }
    drawHead() {
      const d = this.doc, v = d.view, sel = v.sel, f = SP.AudioFile.FORMATS[d.format.key];
      const bits = d.format.srcBits ? d.format.srcBits + '-bit' : f ? f.label.replace(/^\w+ /, '') : '';
      let s = `<span class="wv-name">${SP.escape(d.name)}${d.dirty ? ' <i>•</i>' : ''}</span><span>${(d.sr / 1000).toFixed(1)} kHz · ${bits} · ${d.channels === 1 ? 'Mono' : 'Stereo'} · ${SP.fmtClock(d.duration)}</span>`;
      if (sel) s += `<span class="sel">Selection ${SP.fmtClock(sel.a / d.sr)} → ${SP.fmtClock(sel.b / d.sr)} <b>${SP.fmtClock((sel.b - sel.a) / d.sr)}</b>${sel.ch != null && d.channels > 1 ? (sel.ch === 0 ? ' · Left only' : ' · Right only') : ''}</span>`;
      if (v.spec) s += `<span class="sel spec">Spectral ${SP.fmtClock(v.spec.a / d.sr)}–${SP.fmtClock(v.spec.b / d.sr)} · ${SP.fmt.hz(v.spec.f0)}–${SP.fmt.hz(v.spec.f1)}</span>`;
      s += `<span class="wv-zoom">${v.spp >= 1 ? '1:' + (v.spp < 10 ? v.spp.toFixed(1) : Math.round(v.spp)) : Math.round(1 / v.spp) + ':1'}${v.vzoom > 1.01 ? ' · ×' + v.vzoom.toFixed(1) + ' height' : ''}</span>`;
      this.head.innerHTML = s;
    }
    drawOverview() {
      const d = this.doc, c = this.overview, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      g.fillStyle = '#0b0d12'; g.fillRect(0, 0, W, H);
      const spp = d.length / W, mid = H / 2;
      g.fillStyle = '#4f5d78';
      for (let x = 0; x < W; x++) {
        let lo = 0, hi = 0; for (let ch = 0; ch < d.channels; ch++) { const r = d.range(ch, x * spp, (x + 1) * spp); if (r) { lo = Math.min(lo, r[0]); hi = Math.max(hi, r[1]); } }
        g.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95));
      }
      for (const m of d.markers) { g.fillStyle = (SP.MARKER_TYPES[m.type] || SP.MARKER_TYPES.marker).color; g.fillRect(Math.round(m.pos / spp), 0, 1, H); }
      const v = d.view, x0 = v.start / spp, x1 = (v.start + this.dataW() * v.spp) / spp;
      g.fillStyle = 'rgba(232,165,75,.10)'; g.fillRect(x0, 0, Math.max(2, x1 - x0), H);
      g.strokeStyle = 'rgba(232,165,75,.75)'; g.lineWidth = 1; g.strokeRect(x0 + 0.5, 0.5, Math.max(2, x1 - x0) - 1, H - 1);
      if (v.sel) { g.fillStyle = 'rgba(110,231,255,.22)'; g.fillRect(v.sel.a / spp, 0, Math.max(1, (v.sel.b - v.sel.a) / spp), H); }
    }
    tickStep() {
      const d = this.doc, secPerPx = d.view.spp / d.sr, target = secPerPx * 110;
      const steps = [0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
      return steps.find(s => s >= target) || 3600;
    }
    drawRuler() {
      const d = this.doc, c = this.ruler, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      g.fillStyle = '#0e1117'; g.fillRect(0, 0, W, H);
      const step = this.tickStep(), sr = d.sr, v = d.view;
      const t0 = Math.floor(v.start / sr / step) * step, t1 = (v.start + this.dataW() * v.spp) / sr;
      g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.textBaseline = 'top';
      for (let t = t0; t <= t1 + step; t += step) {
        const x = Math.round(this.xOf(t * sr)) + 0.5; if (x < GUT) continue;
        g.strokeStyle = '#2f3850'; g.beginPath(); g.moveTo(x, H - 9); g.lineTo(x, H); g.stroke();
        g.fillStyle = '#7f8aa3'; g.fillText(step < 0.01 ? (t * 1000).toFixed(step < 0.001 ? 2 : 1) + ' ms' : SP.fmtClock(t).replace(/\.000$/, '').replace(/(\.\d*?)0+$/, '$1'), x + 3, 2);
        for (let k = 1; k < 5; k++) { const xs = Math.round(this.xOf((t + step * k / 5) * sr)) + 0.5; g.beginPath(); g.moveTo(xs, H - 4); g.lineTo(xs, H); g.stroke(); }
      }
      // markers: flags, and spans for regions and loops
      for (const m of d.markers) {
        const T = SP.MARKER_TYPES[m.type] || SP.MARKER_TYPES.marker, x = Math.round(this.xOf(m.pos)) + 0.5;
        if (m.end != null) { const x2 = this.xOf(m.end); g.fillStyle = T.color + '33'; g.fillRect(x, H - 9, x2 - x, 9); g.fillStyle = T.color; g.fillRect(x2 - 1, H - 12, 2, 12); }
        if (x < GUT - 2 || x > W + 2) continue;
        g.fillStyle = T.color; g.beginPath(); g.moveTo(x, H); g.lineTo(x, 8); g.lineTo(x + 9, 12); g.lineTo(x, 16); g.closePath(); g.fill();
        if (m === this.hotMarker) { g.strokeStyle = '#fff'; g.stroke(); }
        const label = (m.type === 'cd' ? this.cdNumber(m) + ' ' : '') + (m.name || '');
        if (label.trim()) { g.fillStyle = '#e7ecf3'; g.fillText(label, x + 11, 13); }
      }
      g.fillStyle = '#0e1117'; g.fillRect(0, 0, GUT, H);
    }
    cdNumber(m) { const cds = this.doc.markers.filter(q => q.type === 'cd').sort((a, b) => a.pos - b.pos); return '#' + (cds.indexOf(m) + 1); }
    drawMain() {
      const d = this.doc, c = this.canvas, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = this.W, H = this.H, v = d.view;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      const accent = '#e8a54b';
      for (const lane of this.lanes()) {
        const { c: ch, y, h } = lane;
        g.save(); g.beginPath(); g.rect(0, y, W, h); g.clip();
        g.fillStyle = lane.kind === 'spec' ? '#05060a' : '#0a0c11'; g.fillRect(GUT, y, W - GUT, h);
        // selection background
        const sel = v.sel;
        if (sel && (sel.ch == null || sel.ch === ch)) { const xa = Math.max(GUT, this.xOf(sel.a)), xb = Math.min(W, this.xOf(sel.b)); if (xb > xa) { g.fillStyle = lane.kind === 'spec' ? 'rgba(110,231,255,.10)' : 'rgba(110,231,255,.13)'; g.fillRect(xa, y, Math.max(1, xb - xa), h); } }
        // regions shading
        for (const m of d.markers) if (m.end != null) { const xa = Math.max(GUT, this.xOf(m.pos)), xb = Math.min(W, this.xOf(m.end)); if (xb > xa) { g.fillStyle = (SP.MARKER_TYPES[m.type] || SP.MARKER_TYPES.region).color + '10'; g.fillRect(xa, y, xb - xa, h); } }
        if (lane.kind === 'wave') this.drawWave(g, lane, accent);
        else this.drawSpec(g, lane);
        // marker lines
        for (const m of d.markers) {
          const T = SP.MARKER_TYPES[m.type] || SP.MARKER_TYPES.marker;
          for (const p of m.end != null ? [m.pos, m.end] : [m.pos]) { const x = Math.round(this.xOf(p)) + 0.5; if (x < GUT || x > W) continue; g.strokeStyle = T.color + '88'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + h); g.stroke(); g.setLineDash([]); }
        }
        // spectral selection rectangle
        if (v.spec && lane.kind === 'spec' && (v.spec.ch == null || v.spec.ch === ch)) {
          const xa = this.xOf(v.spec.a), xb = this.xOf(v.spec.b), ya = this.yOfFreq(v.spec.f1, lane), yb = this.yOfFreq(v.spec.f0, lane);
          g.fillStyle = 'rgba(110,231,255,.14)'; g.fillRect(xa, ya, xb - xa, yb - ya);
          g.strokeStyle = '#6ee7ff'; g.lineWidth = 1.5; g.strokeRect(xa + 0.5, ya + 0.5, xb - xa, yb - ya); g.lineWidth = 1;
        }
        g.restore();
        this.drawScale(g, lane);
      }
    }
    drawWave(g, lane, color) {
      const d = this.doc, v = d.view, { c: ch, y, h } = lane, W = this.W, mid = y + h / 2, amp = h / 2 * 0.96 * v.vzoom;
      // centre line and -6 dB guides
      g.strokeStyle = '#1b2130'; g.beginPath(); g.moveTo(GUT, mid + 0.5); g.lineTo(W, mid + 0.5); g.stroke();
      g.strokeStyle = '#141924'; for (const db of [-6, -12]) { const a = Math.pow(10, db / 20) * amp; if (a < h / 2) { g.beginPath(); g.moveTo(GUT, mid - a + 0.5); g.lineTo(W, mid - a + 0.5); g.moveTo(GUT, mid + a + 0.5); g.lineTo(W, mid + a + 0.5); g.stroke(); } }
      const x = d.ch[ch];
      if (v.spp > 0.9) {
        g.fillStyle = color;
        const s0 = v.start;
        for (let px = GUT; px < W; px++) {
          const a = s0 + (px - GUT) * v.spp, b = a + v.spp; if (a >= d.length) break;
          const r = d.range(ch, a, b); if (!r) continue;
          const y0 = mid - Math.min(1.2, r[1]) * amp, y1 = mid - Math.max(-1.2, r[0]) * amp;
          g.fillRect(px, y0, 1, Math.max(1, y1 - y0));
        }
        // clip indicators
        g.fillStyle = '#ff3b4e';
        if (v.spp < 4000) for (let px = GUT; px < W; px++) { const a = v.start + (px - GUT) * v.spp; const r = d.range(ch, a, a + v.spp); if (r && (r[1] >= 0.9999 || r[0] <= -0.9999)) g.fillRect(px, y, 1, 3); }
      } else {
        // sample level: line and dots
        const a = Math.max(0, Math.floor(v.start) - 1), b = Math.min(d.length, Math.ceil(this.sOf(W)) + 1);
        g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
        for (let i = a; i < b; i++) { const px = this.xOf(i), py = mid - x[i] * amp; if (i === a) g.moveTo(px, py); else g.lineTo(px, py); }
        g.stroke(); g.lineWidth = 1;
        if (v.spp < 0.25) { g.fillStyle = '#ffd59a'; for (let i = a; i < b; i++) { const px = this.xOf(i), py = mid - x[i] * amp; g.fillRect(px - 2, py - 2, 4, 4); } }
      }
    }
    drawSpec(g, lane) {
      const d = this.doc, v = d.view, cols = Math.max(1, Math.floor(this.dataW() / 2)), rows = Math.max(16, Math.min(256, Math.floor(lane.h / 2)));
      const a = Math.round(v.start), b = Math.round(v.start + this.dataW() * v.spp);
      const key = [lane.c, d.v, a, b, cols, rows, v.fmin].join('|');
      const cache = this.specCache[lane.c];
      if (cache && cache.key === key) { g.imageSmoothingEnabled = true; g.drawImage(cache.img, GUT, lane.y, this.dataW(), lane.h); }
      else {
        if (cache && cache.dv === d.v) { // draw the old image where it lines up, while the new one is made
          const sx = (cache.a - a) / v.spp + GUT, sw = (cache.b - cache.a) / v.spp;
          g.globalAlpha = 0.85; g.drawImage(cache.img, sx, lane.y, sw, lane.h); g.globalAlpha = 1;
        }
        this.requestSpec(lane, key, a, b, cols, rows);
      }
      // frequency grid
      g.fillStyle = 'rgba(255,255,255,.06)';
      for (const f of [100, 1000, 10000]) { const yy = this.yOfFreq(f, lane); g.fillRect(GUT, Math.round(yy), this.dataW(), 1); }
    }
    requestSpec(lane, key, a, b, cols, rows) {
      const d = this.doc, c = lane.c;
      this.specWant = this.specWant || {}; this.specWant[c] = key;
      clearTimeout(this['_st' + c]);
      this['_st' + c] = setTimeout(async () => {
        if (this.specWant[c] !== key || this.doc !== d) return;
        const pad = 4096, s0 = Math.max(0, a - pad), s1 = Math.min(d.length, b + pad);
        try {
          const bytes = await SP.Jobs.run('spectro', { x: d.ch[c].subarray(s0, s1), sr: d.sr, a: a - s0, b: b - s0, cols, rows, fmin: d.view.fmin || 20 }, null, 'spec');
          if (this.doc !== d) return;
          const cv = document.createElement('canvas'); cv.width = cols; cv.height = rows;
          const cg = cv.getContext('2d'), img = cg.createImageData(cols, rows);
          for (let i = 0; i < bytes.length; i++) { const k = bytes[i] * 3; img.data[i * 4] = CMAP[k]; img.data[i * 4 + 1] = CMAP[k + 1]; img.data[i * 4 + 2] = CMAP[k + 2]; img.data[i * 4 + 3] = 255; }
          cg.putImageData(img, 0, 0);
          this.specCache[c] = { key, img: cv, a, b, dv: d.v };
          if (this.specWant[c] === key) this.drawMain(), this.drawOverlay();
        } catch (e) { console.warn('spectrogram', e); }
      }, 90);
    }
    drawScale(g, lane) {
      const { y, h } = lane, d = this.doc;
      g.fillStyle = '#0e1117'; g.fillRect(0, y, GUT, h);
      g.font = '9px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.fillStyle = '#69738b'; g.textBaseline = 'middle'; g.textAlign = 'right';
      if (lane.kind === 'wave') {
        const mid = y + h / 2, amp = h / 2 * 0.96 * d.view.vzoom;
        for (const db of [0, -6, -12, -24]) { const a = Math.pow(10, db / 20) * amp; if (a > h / 2 - 4 || a < 14) continue; g.fillText(db + '', GUT - 5, mid - a); g.fillText(db + '', GUT - 5, mid + a); }
        g.fillText('−∞', GUT - 5, mid);
        if (d.channels > 1) { g.fillStyle = '#a7b1c8'; g.textAlign = 'left'; g.fillText(lane.c === 0 ? 'L' : 'R', 4, y + 9); }
      } else {
        for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) { if (f > d.sr / 2) break; const yy = this.yOfFreq(f, lane); if (yy < y + 6 || yy > y + h - 4) continue; g.fillText(f >= 1000 ? f / 1000 + 'k' : f + '', GUT - 5, yy); }
        if (d.channels > 1) { g.fillStyle = '#a7b1c8'; g.textAlign = 'left'; g.fillText(lane.c === 0 ? 'L' : 'R', 4, y + 9); }
      }
      g.textAlign = 'left';
    }
    drawOverlay(playPos) {
      const d = this.doc; if (!d) return;
      const c = this.overlay, g = c.getContext('2d'), dpr = window.devicePixelRatio || 1, W = this.W, H = this.H;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      const cx = this.xOf(d.view.cursor);
      if (cx >= GUT && cx <= W) { g.fillStyle = '#e7ecf3'; g.fillRect(Math.round(cx), 0, 1, H); }
      if (playPos != null) { const px = this.xOf(playPos * d.sr); if (px >= GUT && px <= W) { g.fillStyle = '#e8a54b'; g.fillRect(Math.round(px) - 1, 0, 2, H); } }
      if (this.hoverX >= GUT && this.tool === 'select') { g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(Math.round(this.hoverX), 0, 1, H); }
      if (this.hoverInfo) { g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono'); g.fillStyle = 'rgba(14,17,23,.85)'; const tw = g.measureText(this.hoverInfo).width + 10; const hx = Math.min(W - tw - 4, this.hoverX + 8); g.fillRect(hx, 4, tw, 16); g.fillStyle = '#cfd6e4'; g.textBaseline = 'middle'; g.fillText(this.hoverInfo, hx + 5, 12); }
    }

    // ---------- interaction ----------
    bind() {
      const pos = (e, elm) => { const r = (elm || this.overlay).getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      const ov = this.overlay;
      ov.addEventListener('pointerdown', (e) => {
        if (!this.doc || e.button === 2) return;
        ov.setPointerCapture(e.pointerId);
        const p = pos(e), d = this.doc, v = d.view; if (p.x < GUT) return;
        const s = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length), lane = this.laneAt(p.y);
        SP.app.focusArea('editor');
        if (this.tool === 'pencil' && lane && lane.kind === 'wave') {
          if (v.spp > 4) { SP.app.status('Zoom in further to draw samples with the pencil (closer than 4 samples per pixel).'); return; }
          this.drag = { kind: 'pencil', lane, before: d.segment(0, 0), lastS: s, minS: s, maxS: s, orig: d.ch.map(c => c.slice()) };
          this.pencil(p); return;
        }
        if (lane && lane.kind === 'spec' && !e.shiftKey) {
          this.drag = { kind: 'spec', lane, s0: s, f0: this.freqOf(p.y, lane), x0: p.x, y0: p.y };
          v.sel = null; v.spec = null; this.draw(); return;
        }
        // grab a selection edge?
        if (v.sel && !e.shiftKey) {
          const xa = this.xOf(v.sel.a), xb = this.xOf(v.sel.b);
          if (Math.abs(p.x - xa) < 5) { this.drag = { kind: 'edge', which: 'a' }; return; }
          if (Math.abs(p.x - xb) < 5) { this.drag = { kind: 'edge', which: 'b' }; return; }
        }
        let chSel = null;
        if (lane && d.channels > 1 && lane.kind === 'wave') { const fr = (p.y - lane.y) / lane.h; if (lane.c === 0 && fr < 0.22) chSel = 0; if (lane.c === 1 && fr > 0.78) chSel = 1; }
        if (e.shiftKey && (v.sel || v.cursor != null)) {
          const anchor = v.sel ? (Math.abs(s - v.sel.a) < Math.abs(s - v.sel.b) ? v.sel.b : v.sel.a) : v.cursor;
          v.sel = { a: Math.min(anchor, s), b: Math.max(anchor, s), ch: v.sel ? v.sel.ch : chSel };
          this.drag = { kind: 'edge', which: s < anchor ? 'a' : 'b' }; this.draw(); return;
        }
        v.spec = null;
        this.drag = { kind: 'select', s0: s, x0: p.x, ch: chSel, moved: false };
      });
      ov.addEventListener('pointermove', (e) => {
        if (!this.doc) return;
        const p = pos(e), d = this.doc, v = d.view, s = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length);
        this.hoverX = p.x;
        const lane = this.laneAt(p.y);
        this.hoverInfo = p.x >= GUT ? SP.fmtClock(s / d.sr) + (lane && lane.kind === 'spec' ? ' · ' + SP.fmt.hz(this.freqOf(p.y, lane)) : '') : '';
        const dr = this.drag;
        if (!dr) {
          let cur = this.tool === 'pencil' ? 'crosshair' : 'text';
          if (v.sel) { const xa = this.xOf(v.sel.a), xb = this.xOf(v.sel.b); if (Math.abs(p.x - xa) < 5 || Math.abs(p.x - xb) < 5) cur = 'ew-resize'; }
          if (lane && lane.kind === 'wave' && d.channels > 1 && this.tool === 'select') { const fr = (p.y - lane.y) / lane.h; if ((lane.c === 0 && fr < 0.22) || (lane.c === 1 && fr > 0.78)) cur = lane.c === 0 ? 'n-resize' : 's-resize'; }
          if (lane && lane.kind === 'spec') cur = 'crosshair';
          ov.style.cursor = cur; this.drawOverlay(SP.app.playPos()); return;
        }
        if (dr.kind === 'pencil') { this.pencil(p); return; }
        if (dr.kind === 'spec') {
          const f = this.freqOf(SP.clamp(p.y, dr.lane.y, dr.lane.y + dr.lane.h), dr.lane);
          if (Math.abs(p.x - dr.x0) > 3 || Math.abs(p.y - dr.y0) > 3) v.spec = { a: Math.min(dr.s0, s), b: Math.max(dr.s0, s), f0: Math.min(dr.f0, f), f1: Math.max(dr.f0, f), ch: d.channels > 1 && !e.altKey ? null : null };
          this.autoScroll(p.x); this.draw(); return;
        }
        if (dr.kind === 'select') {
          if (!dr.moved && Math.abs(p.x - dr.x0) < 3) return;
          dr.moved = true;
          v.sel = { a: Math.min(dr.s0, s), b: Math.max(dr.s0, s), ch: dr.ch };
        } else if (dr.kind === 'edge') {
          if (!v.sel) return;
          v.sel[dr.which] = s;
          if (v.sel.a > v.sel.b) { const t = v.sel.a; v.sel.a = v.sel.b; v.sel.b = t; dr.which = dr.which === 'a' ? 'b' : 'a'; }
        }
        this.autoScroll(p.x); this.draw();
      });
      const up = (e) => {
        const dr = this.drag; this.drag = null; if (!dr || !this.doc) return;
        const d = this.doc, v = d.view, p = pos(e), s = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length);
        if (dr.kind === 'pencil') { this.finishPencil(dr); return; }
        if (dr.kind === 'spec') {
          if (!v.spec) { v.cursor = s; }
          else SP.app.status('Spectral selection: use Process ▸ Spectral (or the buttons above the meters) to attenuate, remove or heal it. Shift-drag selects time only.');
          this.draw(); SP.app.selectionChanged(); return;
        }
        if (dr.kind === 'select' && !dr.moved) { v.sel = null; v.cursor = s; SP.app.cursorMoved(); }
        if (v.sel) {
          if (SP.app.snap) { v.sel.a = d.zeroCross(v.sel.a, Math.round(d.sr * 0.005)); v.sel.b = d.zeroCross(v.sel.b, Math.round(d.sr * 0.005)); }
          if (v.sel.b - v.sel.a < 2) v.sel = null; else v.cursor = v.sel.a;
        }
        this.draw(); SP.app.selectionChanged();
      };
      ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
      ov.addEventListener('pointerleave', () => { this.hoverX = -1; this.hoverInfo = ''; this.drawOverlay(SP.app.playPos()); });
      ov.addEventListener('dblclick', (e) => {
        if (!this.doc) return; const d = this.doc, p = pos(e), s = this.sOf(p.x);
        const pts = [0, d.length, ...d.markers.flatMap(m => m.end != null ? [m.pos, m.end] : [m.pos])].sort((a, b) => a - b);
        let a = 0, b = d.length; for (const q of pts) { if (q <= s) a = q; if (q > s) { b = q; break; } }
        d.view.sel = { a, b, ch: null }; d.view.spec = null; d.view.cursor = a; this.draw(); SP.app.selectionChanged();
      });
      ov.addEventListener('wheel', (e) => {
        if (!this.doc) return; e.preventDefault();
        const p = pos(e), v = this.doc.view;
        if (e.ctrlKey || e.metaKey) { this.zoomAt(Math.exp(e.deltaY * 0.004), p.x); return; }
        if (e.altKey) { v.vzoom = SP.clamp(v.vzoom * Math.exp(-e.deltaY * 0.003), 1, 128); this.draw(); return; }
        const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : e.deltaY;
        v.start += dx * v.spp; this.clampView(); this.draw();
      }, { passive: false });
      ov.addEventListener('contextmenu', (e) => { e.preventDefault(); SP.app.editorMenu(e); });

      // overview: click / drag to move the view
      const ovw = this.overview;
      const moveTo = (e) => { const d = this.doc; if (!d) return; const p = pos(e, ovw), s = p.x / ovw.clientWidth * d.length; d.view.start = s - this.dataW() * d.view.spp / 2; this.clampView(); this.draw(); };
      ovw.addEventListener('pointerdown', (e) => { ovw.setPointerCapture(e.pointerId); this._ovDrag = true; moveTo(e); });
      ovw.addEventListener('pointermove', (e) => { if (this._ovDrag) moveTo(e); });
      ovw.addEventListener('pointerup', () => { this._ovDrag = false; });
      ovw.addEventListener('dblclick', () => this.zoomFit());

      // ruler: markers can be dragged, double-click adds one, right-click edits; click sets the cursor
      const ru = this.ruler;
      const markerAt = (x) => { const d = this.doc; let best = null, bd = 7; for (const m of d.markers) for (const [p, edge] of m.end != null ? [[m.pos, 'pos'], [m.end, 'end']] : [[m.pos, 'pos']]) { const dd = Math.abs(this.xOf(p) - x); if (dd < bd) { bd = dd; best = { m, edge }; } } return best; };
      ru.addEventListener('pointerdown', (e) => {
        if (!this.doc || e.button === 2) return; ru.setPointerCapture(e.pointerId);
        const p = pos(e, ru), hit = markerAt(p.x);
        if (hit) { this.rDrag = { hit, before: SP.deepCopy(this.doc.markers), moved: false }; this.hotMarker = hit.m; this.draw(); return; }
        const d = this.doc; d.view.cursor = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length); this.rDrag = { cursor: true }; this.draw(); SP.app.cursorMoved();
      });
      ru.addEventListener('pointermove', (e) => {
        if (!this.doc) return; const p = pos(e, ru), dr = this.rDrag;
        if (!dr) { ru.style.cursor = markerAt(p.x) ? 'ew-resize' : 'pointer'; return; }
        const d = this.doc, s = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length);
        if (dr.cursor) { d.view.cursor = s; this.draw(); SP.app.cursorMoved(); return; }
        dr.moved = true; dr.hit.m[dr.hit.edge] = s; if (dr.hit.m.end != null && dr.hit.m.end < dr.hit.m.pos) { const t = dr.hit.m.end; dr.hit.m.end = dr.hit.m.pos; dr.hit.m.pos = t; dr.hit.edge = dr.hit.edge === 'pos' ? 'end' : 'pos'; }
        this.hoverInfo = SP.fmtClock(s / d.sr); this.draw();
      });
      ru.addEventListener('pointerup', () => {
        const dr = this.rDrag; this.rDrag = null; if (!dr || !this.doc) return;
        if (dr.hit && dr.moved) { const after = SP.deepCopy(this.doc.markers); this.doc.markers = dr.before; this.doc.setMarkers('Move marker', after); }
        else if (dr.hit) { this.doc.view.cursor = dr.hit.m[dr.hit.edge]; SP.app.cursorMoved(); }
        this.hotMarker = null; this.draw();
      });
      ru.addEventListener('dblclick', (e) => {
        if (!this.doc) return; const p = pos(e, ru); if (markerAt(p.x)) { SP.app.editMarker(markerAt(p.x).m); return; }
        SP.app.addMarker('marker', Math.round(this.sOf(p.x)));
      });
      ru.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!this.doc) return; const hit = markerAt(pos(e, ru).x); if (hit) SP.app.markerMenu(e, hit.m); });
    }
    autoScroll(x) {
      const v = this.doc.view;
      if (x > this.W - 10) { v.start += 30 * v.spp; this.clampView(); }
      else if (x < GUT + 4) { v.start -= 30 * v.spp; this.clampView(); }
    }
    pencil(p) {
      const d = this.doc, dr = this.drag, lane = dr.lane, v = d.view;
      const s = SP.clamp(Math.round(this.sOf(p.x)), 0, d.length - 1);
      const amp = lane.h / 2 * 0.96 * v.vzoom, val = SP.clamp(-(p.y - (lane.y + lane.h / 2)) / amp, -1, 1);
      const x = d.ch[lane.c], s0 = dr.lastS, v0 = dr.lastV == null ? val : dr.lastV;
      const a = Math.min(s0, s), b = Math.max(s0, s);
      for (let i = a; i <= b; i++) { const t = b > a ? (i - s0) / (s - s0) : 1; x[i] = s === s0 ? val : v0 + (val - v0) * SP.clamp(t, 0, 1); }
      dr.lastS = s; dr.lastV = val; dr.minS = Math.min(dr.minS, a); dr.maxS = Math.max(dr.maxS, b);
      d._peaks = null; d._ab = null; this.drawMain(); this.drawOverlay();
    }
    finishPencil(dr) {
      const d = this.doc, a = Math.max(0, dr.minS - 1), b = Math.min(d.length, dr.maxS + 2);
      const now = d.ch.map(c => c.slice(a, b));
      d.ch = dr.orig; // restore, then apply as one undoable edit
      d.replace(a, b - a, now, 'Pencil');
    }
  }
  SP.WaveView = WaveView; SP.WaveView.GUT = GUT;
})();
