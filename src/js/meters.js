// Lathe - meters on the master output: level (peak, true peak, RMS, peak hold, clip), loudness (EBU R128:
// momentary, short-term, integrated, range, true-peak max, with streaming targets), spectroscope and phasescope.
(function () {
  const SP = window.Lathe, el = SP.el;
  const TARGETS = { 'Streaming (−14 LUFS)': -14, 'Apple Music (−16 LUFS)': -16, 'EBU R128 broadcast (−23 LUFS)': -23, 'Podcast (−16 LUFS)': -16, 'Club / loud (−9 LUFS)': -9, 'CD reference (−10 LUFS)': -10 };
  const db = (v) => v > 0 ? 20 * Math.log10(v) : -Infinity;

  const M = {
    blocks: [], pk: [0, 0], tp: [0, 0], rms: [0, 0], hold: [-Infinity, -Infinity], holdT: [0, 0], maxPk: -Infinity, maxTp: -Infinity, clip: [false, false],
    corr: 1, corrS: 1, target: 'Streaming (−14 LUFS)', lastFeed: 0, history: [],
    feed(m) {
      M.lastFeed = performance.now();
      if (m.block != null) { M.blocks.push(m.block); if (M.blocks.length > 36000 * 3) M.blocks.splice(0, 36000); return; }
      for (let c = 0; c < 2; c++) {
        const p = m.pk[c], t = m.tp[c], r = Math.sqrt(m.sq[c] / m.n);
        M.pk[c] = Math.max(p, M.pk[c] * 0.86); M.tp[c] = t; M.rms[c] = M.rms[c] * 0.8 + r * 0.2;
        const pd = db(p), td = db(t);
        if (pd >= M.hold[c] || performance.now() - M.holdT[c] > 1600) { M.hold[c] = pd; M.holdT[c] = performance.now(); }
        if (pd > M.maxPk) M.maxPk = pd; if (td > M.maxTp) M.maxTp = td;
        if (p >= 0.9999 || t > 1.0) M.clip[c] = true;
      }
      const den = Math.sqrt(m.sq[0] * m.sq[1]);
      if (den > 1e-9) { M.corr = m.lr / den; M.corrS = M.corrS * 0.85 + M.corr * 0.15; }
    },
    reset() { M.blocks = []; M.maxPk = -Infinity; M.maxTp = -Infinity; M.clip = [false, false]; M.history = []; M.hold = [-Infinity, -Infinity]; },
    momentary() { const b = M.blocks, n = b.length; if (n < 4) return -Infinity; return SP.DSP.lufs((b[n - 1] + b[n - 2] + b[n - 3] + b[n - 4]) / 4); },
    shortTerm() { const b = M.blocks, n = b.length; if (n < 10) return -Infinity; const k = Math.min(30, n); let s = 0; for (let i = n - k; i < n; i++) s += b[i]; return SP.DSP.lufs(s / k); },
    summary() { if (M.blocks.length < 4) return { integrated: -Infinity, lra: 0 }; if (!M._sumT || performance.now() - M._sumT > 500) { M._sum = SP.DSP.loudnessFromBlocks(M.blocks); M._sumT = performance.now(); } return M._sum; }
  };

  function setupCanvas(c) {
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); return { g, w, h };
  }
  const MONO = () => getComputedStyle(document.body).getPropertyValue('--mono');

  function build(host) {
    host.innerHTML = '';
    // level
    const lv = el('div', 'meter m-level');
    lv.innerHTML = '<div class="m-title">Level</div><canvas class="lvl"></canvas><div class="m-read"><span>Peak <b class="pk">−∞</b></span><span>True peak <b class="tp">−∞</b></span></div>';
    // loudness
    const ld = el('div', 'meter m-loud');
    ld.innerHTML = `<div class="m-title">Loudness <span class="m-sub">EBU R128</span><button class="small ghost reset" title="Reset the integrated values (also resets when playback starts from the top)">Reset</button></div>
      <div class="loud-grid">
        <div class="lbox big"><label>Short-term</label><b class="st">−∞</b><span>LUFS</span></div>
        <div class="lbox big"><label>Integrated</label><b class="it">−∞</b><span>LUFS</span></div>
        <div class="lbox"><label>Momentary</label><b class="mo">−∞</b></div>
        <div class="lbox"><label>Range</label><b class="lra">0.0</b><span>LU</span></div>
        <div class="lbox"><label>True peak max</label><b class="tpm">−∞</b><span>dBTP</span></div>
        <div class="lbox"><label>Target</label><select class="target"></select></div>
      </div>
      <canvas class="lhist"></canvas>`;
    // spectroscope
    const sp = el('div', 'meter m-spec'); sp.innerHTML = '<div class="m-title">Spectroscope <button class="small ghost hold">Peak hold</button></div><canvas class="spc"></canvas>';
    // phasescope
    const ph = el('div', 'meter m-phase'); ph.innerHTML = '<div class="m-title">Phasescope</div><canvas class="phs"></canvas><div class="corr"><span>−1</span><div class="cbar"><i></i></div><span>+1</span></div>';
    host.append(lv, ld, sp, ph);
    const sel = ld.querySelector('.target');
    for (const k of Object.keys(TARGETS)) { const o = el('option', '', k); o.value = k; if (k === M.target) o.selected = true; sel.appendChild(o); }
    sel.onchange = () => { M.target = sel.value; try { localStorage.setItem('lathe.target', sel.value); } catch (e) { } };
    try { const t = localStorage.getItem('lathe.target'); if (t && TARGETS[t] != null) { M.target = t; sel.value = t; } } catch (e) { }
    ld.querySelector('.reset').onclick = () => M.reset();
    lv.querySelector('.lvl').onclick = () => { M.clip = [false, false]; M.maxPk = -Infinity; M.maxTp = -Infinity; };
    let hold = false, peaks = null;
    sp.querySelector('.hold').onclick = (e) => { hold = !hold; peaks = null; e.target.classList.toggle('on', hold); };
    const q = (s) => host.querySelector(s);
    const els = { lvl: q('.lvl'), pk: q('.pk'), tp: q('.tp'), st: q('.st'), it: q('.it'), mo: q('.mo'), lra: q('.lra'), tpm: q('.tpm'), hist: q('.lhist'), spc: q('.spc'), phs: q('.phs'), cbar: q('.cbar i') };

    const fd = new Float32Array(4096), tl = new Float32Array(2048), tr = new Float32Array(2048);
    let lastHist = 0;
    function frame() {
      requestAnimationFrame(frame);
      if (document.hidden) return;
      const eng = SP.app && SP.app.engine;
      const live = performance.now() - M.lastFeed < 300;
      if (!live) { for (let c = 0; c < 2; c++) { M.pk[c] *= 0.85; M.rms[c] *= 0.85; } }
      // ---- level ----
      {
        const { g, w, h } = setupCanvas(els.lvl);
        g.clearRect(0, 0, w, h);
        const top = 4, bot = h - 14, bw = Math.min(22, (w - 34) / 2 - 3), x0 = 28;
        const y = (d) => top + (bot - top) * Math.min(1, Math.max(0, -d / 60));
        g.font = '9px ' + MONO(); g.fillStyle = '#69738b'; g.textAlign = 'right'; g.textBaseline = 'middle';
        let lastY = -99;
        for (const d of [0, -3, -6, -12, -18, -24, -36, -48, -60]) { if (y(d) - lastY >= 11) { g.fillText(String(d), x0 - 5, y(d)); lastY = y(d); } g.fillStyle = '#1b2130'; g.fillRect(x0, Math.round(y(d)), bw * 2 + 6, 1); g.fillStyle = '#69738b'; }
        for (let c = 0; c < 2; c++) {
          const x = x0 + c * (bw + 6);
          g.fillStyle = '#10141c'; g.fillRect(x, top, bw, bot - top);
          const pd = db(M.pk[c]), rd = db(M.rms[c]);
          const grad = g.createLinearGradient(0, bot, 0, top); grad.addColorStop(0, '#2bb673'); grad.addColorStop(0.7, '#9be15d'); grad.addColorStop(0.86, '#ffb547'); grad.addColorStop(1, '#ff3b4e');
          g.fillStyle = grad; if (isFinite(pd)) g.fillRect(x, y(pd), bw, bot - y(pd));
          g.fillStyle = 'rgba(255,255,255,.28)'; if (isFinite(rd)) g.fillRect(x + bw * 0.25, y(rd), bw * 0.5, bot - y(rd));
          if (isFinite(M.hold[c])) { g.fillStyle = '#e7ecf3'; g.fillRect(x, Math.round(y(M.hold[c])), bw, 2); }
          g.fillStyle = M.clip[c] ? '#ff3b4e' : '#2a1216'; g.fillRect(x, 0, bw, 3);
          g.fillStyle = '#8f9ab0'; g.textAlign = 'center'; g.fillText(c ? 'R' : 'L', x + bw / 2, h - 6);
        }
        els.pk.textContent = SP.fmtDb(M.maxPk); els.tp.textContent = SP.fmtDb(M.maxTp);
        els.pk.classList.toggle('hot', M.maxPk > -0.1); els.tp.classList.toggle('hot', M.maxTp > -1);
      }
      // ---- loudness ----
      const target = TARGETS[M.target];
      {
        const st = M.shortTerm(), mo = M.momentary(), sm = M.summary();
        const f = (v) => isFinite(v) && v > -70 ? v.toFixed(1) : '−∞';
        els.st.textContent = f(st); els.mo.textContent = f(mo); els.it.textContent = f(sm.integrated); els.lra.textContent = (sm.lra || 0).toFixed(1); els.tpm.textContent = SP.fmtDb(M.maxTp);
        els.it.className = 'it' + (isFinite(sm.integrated) ? (Math.abs(sm.integrated - target) <= 1 ? ' on' : sm.integrated > target ? ' hot' : '') : '');
        els.tpm.className = 'tpm' + (M.maxTp > -1 ? ' hot' : '');
        if (live && performance.now() - lastHist > 200) { M.history.push(st); if (M.history.length > 600) M.history.shift(); lastHist = performance.now(); }
        const { g, w, h } = setupCanvas(els.hist);
        g.clearRect(0, 0, w, h); g.fillStyle = '#0a0c11'; g.fillRect(0, 0, w, h);
        const yv = (v) => h - (Math.min(0, Math.max(-40, isFinite(v) ? v : -40)) + 40) / 40 * h;
        g.fillStyle = 'rgba(232,165,75,.18)'; g.fillRect(0, yv(target + 1), w, yv(target - 1) - yv(target + 1));
        g.fillStyle = '#e8a54b'; g.fillRect(0, Math.round(yv(target)), w, 1);
        g.strokeStyle = '#6ee7ff'; g.lineWidth = 1.5; g.beginPath();
        const H = M.history, n = H.length, dx = w / 300;
        for (let i = Math.max(0, n - 300); i < n; i++) { const x = w - (n - 1 - i) * dx, v = isFinite(H[i]) ? H[i] : -40; if (i === Math.max(0, n - 300)) g.moveTo(x, yv(v)); else g.lineTo(x, yv(v)); }
        g.stroke(); g.lineWidth = 1;
        g.font = '9px ' + MONO(); g.fillStyle = '#69738b'; g.textBaseline = 'top'; g.fillText('−' + Math.abs(target) + ' target · last 60 s', 4, 3);
      }
      // ---- spectroscope ----
      if (eng && eng.spec) {
        const { g, w, h } = setupCanvas(els.spc);
        g.clearRect(0, 0, w, h); g.fillStyle = '#0a0c11'; g.fillRect(0, 0, w, h);
        const an = eng.spec, n = an.frequencyBinCount, sr = eng.sampleRate;
        const data = fd.length === n ? fd : null; if (data) an.getFloatFrequencyData(data);
        const fmin = 20, fmax = Math.min(20000, sr / 2), xf = (f) => Math.log(f / fmin) / Math.log(fmax / fmin) * w, yd = (d) => h - (Math.max(-96, Math.min(0, d)) + 96) / 96 * h;
        g.strokeStyle = '#1b2130'; g.font = '9px ' + MONO(); g.fillStyle = '#5a647c'; g.textBaseline = 'bottom';
        for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = Math.round(xf(f)) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : f, x + 2, h - 1); }
        for (const d of [-24, -48, -72]) { const yy = Math.round(yd(d)) + 0.5; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); }
        if (data && live) {
          const pts = [];
          for (let x = 0; x < w; x += 2) {
            const f0 = fmin * Math.pow(fmax / fmin, x / w), f1 = fmin * Math.pow(fmax / fmin, (x + 2) / w);
            const k0 = Math.floor(f0 / sr * an.fftSize), k1 = Math.max(k0 + 1, Math.ceil(f1 / sr * an.fftSize));
            let m = -200; for (let k = k0; k < Math.min(n, k1); k++) if (data[k] > m) m = data[k];
            pts.push(m + 3 * Math.log2(Math.max(1e-3, (f0 + f1) / 2 / 1000))); // +3 dB/oct tilt, so pink noise reads flat
          }
          if (hold) { if (!peaks || peaks.length !== pts.length) peaks = pts.slice(); else for (let i = 0; i < pts.length; i++) peaks[i] = Math.max(peaks[i] - 0.05, pts[i]); }
          const grad = g.createLinearGradient(0, 0, 0, h); grad.addColorStop(0, 'rgba(232,165,75,.55)'); grad.addColorStop(1, 'rgba(232,165,75,.04)');
          g.beginPath(); g.moveTo(0, h); pts.forEach((v, i) => g.lineTo(i * 2, yd(v))); g.lineTo(w, h); g.closePath(); g.fillStyle = grad; g.fill();
          g.strokeStyle = '#e8a54b'; g.beginPath(); pts.forEach((v, i) => i ? g.lineTo(i * 2, yd(v)) : g.moveTo(0, yd(v))); g.stroke();
          if (hold && peaks) { g.strokeStyle = 'rgba(110,231,255,.8)'; g.beginPath(); peaks.forEach((v, i) => i ? g.lineTo(i * 2, yd(v)) : g.moveTo(0, yd(v))); g.stroke(); }
        }
      }
      // ---- phasescope ----
      if (eng && eng.aL) {
        const { g, w, h } = setupCanvas(els.phs);
        g.fillStyle = 'rgba(10,12,17,.38)'; g.fillRect(0, 0, w, h);
        const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 6;
        g.strokeStyle = '#1b2130'; g.beginPath(); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx - R * 0.7, cy - R * 0.7); g.lineTo(cx + R * 0.7, cy + R * 0.7); g.moveTo(cx + R * 0.7, cy - R * 0.7); g.lineTo(cx - R * 0.7, cy + R * 0.7); g.stroke();
        if (live) {
          eng.aL.getFloatTimeDomainData(tl); eng.aR.getFloatTimeDomainData(tr);
          g.fillStyle = 'rgba(110,231,255,.55)';
          for (let i = 0; i < tl.length; i += 2) { const m = (tl[i] + tr[i]) * 0.7071, s = (tl[i] - tr[i]) * 0.7071; g.fillRect(cx - s * R, cy - m * R, 1.4, 1.4); }
        }
        g.fillStyle = '#5a647c'; g.font = '9px ' + MONO(); g.fillText('M', cx + 3, 9); g.fillText('L', cx - R * 0.7 - 8, cy - R * 0.7); g.fillText('R', cx + R * 0.7 + 2, cy - R * 0.7);
        const c = live ? M.corrS : 0;
        els.cbar.style.left = ((c + 1) / 2 * 100) + '%';
        els.cbar.className = c < 0 ? 'neg' : '';
      }
      SP.app && SP.app.meterTick && SP.app.meterTick();
    }
    requestAnimationFrame(frame);
  }
  M.build = build; M.TARGETS = TARGETS;
  SP.Meters = M;
})();
