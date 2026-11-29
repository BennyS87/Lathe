// Lathe - offline DSP. This module runs both in the window and inside the render worker (the worker is
// built from this function's source), so it may only use its argument D and plain JavaScript globals.
// Sounds are {sr, ch: [Float32Array, ...]}.
(function (g) { (g.LatheDSPModules = g.LatheDSPModules || []).push(function dsp(D) {
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const dbToGain = (db) => Math.pow(10, db / 20);
  const gainToDb = (gn) => gn > 0 ? 20 * Math.log10(gn) : -Infinity;
  D.clamp = clamp; D.dbToGain = dbToGain; D.gainToDb = gainToDb;
  const copy = (s) => ({ sr: s.sr, ch: s.ch.map(c => c.slice()) });
  D.copy = copy;

  // ---------- FFT (in place, radix 2) ----------
  const fftCache = {};
  function tables(n) {
    if (fftCache[n]) return fftCache[n];
    const rev = new Uint32Array(n), bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    return (fftCache[n] = { rev, cos, sin });
  }
  D.fft = function (re, im, inverse) {
    const n = re.length, T = tables(n);
    for (let i = 0; i < n; i++) { const j = T.rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    const sgn = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = T.cos[k], wi = T.sin[k] * sgn;
          const a = i + j, b = a + half;
          const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  };
  const hannCache = {};
  D.hann = (n) => hannCache[n] || (hannCache[n] = (() => { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; })());

  // ---------- biquads ----------
  function biquad(x, c, state) {
    const { b0, b1, b2, a1, a2 } = c;
    let x1 = state ? state[0] : 0, x2 = state ? state[1] : 0, y1 = state ? state[2] : 0, y2 = state ? state[3] : 0;
    for (let i = 0; i < x.length; i++) {
      const x0 = x[i], y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0; x[i] = y0;
    }
    if (state) { state[0] = x1; state[1] = x2; state[2] = y1; state[3] = y2; }
    return x;
  }
  D.biquad = biquad;
  function rbj(type, f, sr, q, gainDb) {
    const w0 = 2 * Math.PI * clamp(f, 1, sr * 0.49) / sr, cs = Math.cos(w0), sn = Math.sin(w0), alpha = sn / (2 * q);
    const A = Math.pow(10, (gainDb || 0) / 40);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'notch') { b0 = 1; b1 = -2 * cs; b2 = 1; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; }
    else if (type === 'highpass') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; }
    else if (type === 'lowpass') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; }
    else if (type === 'peaking') { b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A; }
    else throw new Error('filter type ' + type);
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  D.rbj = rbj;

  // ---------- loudness (ITU-R BS.1770-4 / EBU R128) ----------
  D.kWeights = function (sr) {
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / sr);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const pre = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr);
    a0 = 1 + K / Q + K * K;
    const rlb = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
    return [pre, rlb];
  };
  // mean square of the K-weighted signal, summed over channels, for each 100 ms block
  D.loudnessBlocks = function (snd, a, b) {
    a = a || 0; b = b == null ? snd.ch[0].length : b;
    const sr = snd.sr, step = Math.round(sr * 0.1), n = b - a, nb = Math.floor(n / step);
    const [pre, rlb] = D.kWeights(sr);
    const blocks = new Float64Array(nb);
    for (const c of snd.ch) {
      const x = c.slice(a, a + nb * step);
      biquad(x, pre); biquad(x, rlb);
      for (let k = 0; k < nb; k++) { let s = 0; const o = k * step; for (let i = 0; i < step; i++) s += x[o + i] * x[o + i]; blocks[k] += s / step; }
    }
    return blocks;
  };
  const lufs = (ms) => ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity;
  D.lufs = lufs;
  // integrated loudness, loudness range, max momentary / short-term from 100 ms blocks (used live by the meters too)
  D.loudnessFromBlocks = function (blocks) {
    const nb = blocks.length, win = (len) => { const out = []; let s = 0; for (let k = 0; k < nb; k++) { s += blocks[k]; if (k >= len) s -= blocks[k - len]; if (k >= len - 1) out.push(s / len); } return out; };
    const mom = win(4), st = win(30);
    // integrated: 400 ms gating blocks with 75 % overlap, absolute gate -70 LUFS, relative gate -10 LU
    const g1 = mom.filter(v => lufs(v) > -70);
    let integrated = -Infinity;
    if (g1.length) {
      const rel = lufs(g1.reduce((a, v) => a + v, 0) / g1.length) - 10;
      const g2 = g1.filter(v => lufs(v) > rel);
      if (g2.length) integrated = lufs(g2.reduce((a, v) => a + v, 0) / g2.length);
    }
    // loudness range (EBU Tech 3342): short-term values, abs gate -70, relative gate -20, 10th..95th percentile
    let lra = 0;
    const s1 = st.filter(v => lufs(v) > -70);
    if (s1.length > 1) {
      const rel = lufs(s1.reduce((a, v) => a + v, 0) / s1.length) - 20;
      const s2 = s1.map(lufs).filter(v => v > rel).sort((x, y) => x - y);
      if (s2.length > 1) { const p = (q) => s2[Math.min(s2.length - 1, Math.max(0, Math.round(q * (s2.length - 1))))]; lra = p(0.95) - p(0.10); }
    }
    let maxM = -Infinity, maxS = -Infinity;
    for (const v of mom) maxM = Math.max(maxM, lufs(v));
    for (const v of st) maxS = Math.max(maxS, lufs(v));
    if (!st.length && mom.length) maxS = lufs(blocks.reduce((a, v) => a + v, 0) / nb);
    return { integrated, lra, maxMomentary: maxM, maxShortTerm: maxS, shortTerm: st.map(lufs) };
  };
  D.loudness = (snd, a, b) => D.loudnessFromBlocks(D.loudnessBlocks(snd, a, b));

  // ---------- true peak: 4x oversampling with a polyphase windowed-sinc interpolator ----------
  const TP = (() => {
    const L = 4, taps = 64, h = new Float64Array(taps);
    for (let m = 0; m < taps; m++) {
      const t = (m - (taps - 1) / 2) / L;
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * m / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * m / (taps - 1));
      h[m] = sinc * w;
    }
    const phases = [];
    for (let p = 0; p < L; p++) { const ph = []; for (let k = p; k < taps; k += L) ph.push(h[k]); const s = ph.reduce((a, v) => a + v, 0); phases.push(Float64Array.from(ph.map(v => v / s))); }
    return { L, phases, len: taps / L };
  })();
  D.TP_PHASES = TP.phases.map(p => Array.from(p));
  D.truePeak = function (x, a, b) {
    a = a || 0; b = b == null ? x.length : b;
    let best = 0, at = a;
    const len = TP.len;
    for (let n = a; n < b; n++) {
      const v = Math.abs(x[n]); if (v > best) { best = v; at = n; }
      // only interpolate around samples that could hide a higher inter-sample peak
      const nb = Math.max(v, Math.abs(x[n - 1] || 0), Math.abs(x[n + 1] || 0));
      if (nb < best * 0.5) continue;
      for (let p = 0; p < TP.L; p++) {
        const ph = TP.phases[p]; let s = 0;
        for (let k = 0; k < len; k++) { const i = n - k + (len >> 1); s += ph[k] * (i >= 0 && i < x.length ? x[i] : 0); }
        const av = Math.abs(s); if (av > best) { best = av; at = n; }
      }
    }
    return { peak: best, at };
  };

  // ---------- analysis ----------
  D.analyze = function (snd, a, b, onProgress) {
    a = a || 0; b = b == null ? snd.ch[0].length : b;
    const sr = snd.sr, n = Math.max(0, b - a), chans = [];
    snd.ch.forEach((x, ci) => {
      let pk = 0, pkAt = a, sum = 0, sq = 0, zc = 0, clipped = 0, run = 0, runs = [];
      for (let i = a; i < b; i++) {
        const v = x[i], av = Math.abs(v);
        if (av > pk) { pk = av; pkAt = i; }
        sum += v; sq += v * v;
        if (i > a && (x[i - 1] < 0) !== (v < 0)) zc++;
        if (av >= 0.9999) { run++; } else { if (run >= 3) { runs.push([i - run, run]); clipped += run; } run = 0; }
      }
      if (run >= 3) { runs.push([b - run, run]); clipped += run; }
      const tp = D.truePeak(x, a, b);
      // windowed RMS maximum (300 ms)
      const w = Math.max(1, Math.round(sr * 0.3)); let s = 0, maxR = 0, maxRAt = a;
      for (let i = a; i < b; i++) { s += x[i] * x[i]; if (i - a >= w) s -= x[i - w] * x[i - w]; if (i - a >= w - 1 && s > maxR) { maxR = s; maxRAt = i - w + 1; } }
      chans.push({
        peak: pk, peakDb: gainToDb(pk), peakAt: pkAt, truePeak: tp.peak, truePeakDb: gainToDb(tp.peak), truePeakAt: tp.at,
        rms: n ? Math.sqrt(sq / n) : 0, rmsDb: n ? gainToDb(Math.sqrt(sq / n)) : -Infinity, maxRmsDb: gainToDb(Math.sqrt(maxR / w)), maxRmsAt: maxRAt,
        dc: n ? sum / n : 0, zeroCrossings: zc, clipped, clipRuns: runs.slice(0, 500)
      });
      if (onProgress) onProgress((ci + 1) / (snd.ch.length + 1));
    });
    const L = n >= Math.round(sr * 0.4) ? D.loudness(snd, a, b) : { integrated: -Infinity, lra: 0, maxMomentary: -Infinity, maxShortTerm: -Infinity, shortTerm: [] };
    let corr = 1;
    if (snd.ch.length > 1) { const [l, r] = snd.ch; let lr = 0, ll = 0, rr = 0; for (let i = a; i < b; i++) { lr += l[i] * r[i]; ll += l[i] * l[i]; rr += r[i] * r[i]; } corr = ll && rr ? lr / Math.sqrt(ll * rr) : 1; }
    const peak = Math.max(...chans.map(c => c.peak)), tpk = Math.max(...chans.map(c => c.truePeak));
    const rms = Math.sqrt(chans.reduce((s, c) => s + c.rms * c.rms, 0) / chans.length);
    return {
      a, b, sr, length: n, duration: n / sr, channels: chans,
      peakDb: gainToDb(peak), truePeakDb: gainToDb(tpk), rmsDb: gainToDb(rms), crestDb: gainToDb(peak) - gainToDb(rms),
      integrated: L.integrated, lra: L.lra, maxMomentary: L.maxMomentary, maxShortTerm: L.maxShortTerm,
      shortTerm: L.shortTerm.filter((_, i) => i % 10 === 0), correlation: corr,
      psr: L.maxShortTerm - gainToDb(tpk), plr: L.integrated - gainToDb(tpk)
    };
  };

  // ---------- simple edits ----------
  D.FADES = ['Linear', 'Equal power', 'Logarithmic', 'Exponential', 'S-curve'];
  D.fadeShape = function (t, curve) {
    t = clamp(t, 0, 1);
    switch (curve) {
      case 'Equal power': return Math.sin(t * Math.PI / 2);
      case 'Logarithmic': return 1 - (1 - t) * (1 - t);
      case 'Exponential': return t * t;
      case 'S-curve': return 0.5 - 0.5 * Math.cos(Math.PI * t);
      default: return t;
    }
  };
  D.fade = function (snd, dir, curve) {
    const out = copy(snd), n = out.ch[0].length;
    for (const x of out.ch) for (let i = 0; i < n; i++) { const t = n > 1 ? i / (n - 1) : 1; x[i] *= D.fadeShape(dir === 'in' ? t : 1 - t, curve); }
    return out;
  };
  D.gain = function (snd, db) { const g = dbToGain(db), out = copy(snd); for (const x of out.ch) for (let i = 0; i < x.length; i++) x[i] *= g; return out; };
  D.normalize = function (snd, opt) {
    // opt: {mode: 'peak'|'truepeak'|'rms'|'loudness', target dB, linked}
    const m = opt.mode || 'peak';
    if (m === 'loudness') {
      const L = D.loudness(snd).integrated; if (!isFinite(L)) return copy(snd);
      let gdb = opt.target - L;
      if (opt.ceiling != null) { const tp = gainToDb(Math.max(...snd.ch.map(x => D.truePeak(x).peak))); if (tp + gdb > opt.ceiling) gdb = opt.ceiling - tp; }
      return D.gain(snd, gdb);
    }
    const measure = (x) => m === 'truepeak' ? D.truePeak(x).peak : m === 'rms' ? Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length)) : x.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    const levels = snd.ch.map(measure);
    const out = copy(snd), tg = dbToGain(opt.target);
    out.ch.forEach((x, c) => {
      const lv = opt.linked === false ? levels[c] : Math.max(...levels);
      if (lv <= 0) return; const g = tg / lv;
      for (let i = 0; i < x.length; i++) x[i] *= g;
    });
    return out;
  };
  D.envelope = function (snd, points) { // points [[0..1, dB]], linear in dB
    const out = copy(snd), n = out.ch[0].length, pts = points.slice().sort((p, q) => p[0] - q[0]);
    const at = (t) => { if (t <= pts[0][0]) return pts[0][1]; for (let k = 1; k < pts.length; k++) if (t <= pts[k][0]) { const [t0, v0] = pts[k - 1], [t1, v1] = pts[k]; return v0 + (v1 - v0) * (t1 > t0 ? (t - t0) / (t1 - t0) : 1); } return pts[pts.length - 1][1]; };
    for (let i = 0; i < n; i++) { const gn = dbToGain(at(n > 1 ? i / (n - 1) : 0)); for (const x of out.ch) x[i] *= gn; }
    return out;
  };
  D.dcRemove = function (snd) { const out = copy(snd); for (const x of out.ch) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; const m = s / Math.max(1, x.length); for (let i = 0; i < x.length; i++) x[i] -= m; } return out; };
  D.invert = function (snd, which) { const out = copy(snd); out.ch.forEach((x, c) => { if (which == null || which === 'both' || which === c) for (let i = 0; i < x.length; i++) x[i] = -x[i]; }); return out; };
  D.reverse = function (snd) { const out = copy(snd); for (const x of out.ch) x.reverse(); return out; };
  D.swap = function (snd) { return snd.ch.length < 2 ? copy(snd) : { sr: snd.sr, ch: [snd.ch[1].slice(), snd.ch[0].slice()] }; };
  D.channels = function (snd, mode) {
    const [l, r] = [snd.ch[0], snd.ch[1] || snd.ch[0]], n = l.length;
    const mk = () => new Float32Array(n);
    switch (mode) {
      case 'Mono (mix L+R)': { const m = mk(); for (let i = 0; i < n; i++) m[i] = (l[i] + r[i]) * 0.5; return { sr: snd.sr, ch: [m] }; }
      case 'Mono (left)': return { sr: snd.sr, ch: [l.slice()] };
      case 'Mono (right)': return { sr: snd.sr, ch: [r.slice()] };
      case 'Stereo (dual mono)': return { sr: snd.sr, ch: [l.slice(), r.slice()] };
      case 'Mid/Side encode': { const m = mk(), s = mk(); for (let i = 0; i < n; i++) { m[i] = (l[i] + r[i]) * 0.5; s[i] = (l[i] - r[i]) * 0.5; } return { sr: snd.sr, ch: [m, s] }; }
      case 'Mid/Side decode': { const a = mk(), b = mk(); for (let i = 0; i < n; i++) { a[i] = l[i] + r[i]; b[i] = l[i] - r[i]; } return { sr: snd.sr, ch: [a, b] }; }
      default: return copy(snd);
    }
  };
  D.CHANNEL_MODES = ['Mono (mix L+R)', 'Mono (left)', 'Mono (right)', 'Stereo (dual mono)', 'Mid/Side encode', 'Mid/Side decode'];
  // first / last sample above a threshold
  D.findAudible = function (snd, thrDb) {
    const t = dbToGain(thrDb), n = snd.ch[0].length; let a = n, b = 0;
    for (const x of snd.ch) { for (let i = 0; i < n; i++) if (Math.abs(x[i]) > t) { a = Math.min(a, i); break; } for (let i = n - 1; i >= 0; i--) if (Math.abs(x[i]) > t) { b = Math.max(b, i + 1); break; } }
    return a >= b ? null : { a, b };
  };
  // silent gaps (for automatic CD markers): returns [{a, b}] in samples
  D.findSilences = function (snd, thrDb, minSec) {
    const sr = snd.sr, hop = Math.round(sr * 0.01), n = snd.ch[0].length, t = dbToGain(thrDb), gaps = [];
    let start = -1;
    for (let i = 0; i < n; i += hop) {
      let pk = 0; for (const x of snd.ch) for (let j = i; j < Math.min(n, i + hop); j++) pk = Math.max(pk, Math.abs(x[j]));
      if (pk < t) { if (start < 0) start = i; } else { if (start >= 0 && i - start >= minSec * sr) gaps.push({ a: start, b: i }); start = -1; }
    }
    if (start >= 0 && n - start >= minSec * sr) gaps.push({ a: start, b: n });
    return gaps;
  };

  // ---------- resampling (Kaiser-windowed sinc) ----------
  function besselI0(x) { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-12 * s) break; } return s; }
  D.resample = function (x, from, to, onProgress) {
    if (from === to) return x.slice();
    const ratio = to / from, fc = Math.min(1, ratio) * 0.96, zc = 24, hw = Math.ceil(zc / fc);
    const res = 512, beta = 9, i0b = besselI0(beta), tab = new Float32Array(hw * res + 2);
    for (let i = 0; i < tab.length; i++) {
      const d = i / res, r = d / hw;
      const w = r >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0b;
      const s = d === 0 ? 1 : Math.sin(Math.PI * fc * d) / (Math.PI * fc * d);
      tab[i] = fc * s * w;
    }
    const n = Math.round(x.length * ratio), y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / ratio, c = Math.floor(t);
      let s = 0;
      const j0 = Math.max(0, c - hw + 1), j1 = Math.min(x.length - 1, c + hw);
      for (let j = j0; j <= j1; j++) {
        const d = Math.abs(t - j) * res, k = d | 0;
        if (k >= tab.length - 1) continue;
        s += x[j] * (tab[k] + (tab[k + 1] - tab[k]) * (d - k));
      }
      y[i] = s;
      if (onProgress && (i & 65535) === 0) onProgress(i / n);
    }
    return y;
  };

  // ---------- WSOLA time stretch (from Kiln) and pitch shift ----------
  function wsola(x, sr, factor, winSec, tolSec, onProgress) {
    const N = Math.max(256, Math.round(sr * (winSec || 0.06)) & ~1), hop = N >> 1, tol = Math.round(sr * (tolSec || 0.012));
    const w = D.hann(N);
    const outLen = Math.ceil(x.length * factor) + N * 2, y = new Float32Array(outLen);
    let inPos = 0, prev = -1, k = 0;
    while (inPos < x.length) {
      let pos = Math.round(inPos);
      if (prev >= 0) {
        const nat = prev + hop; let best = 0, bv = -Infinity;
        const lo = Math.max(-tol, -pos), hi = Math.min(tol, x.length - pos - N);
        for (let d = lo; d <= hi; d += 2) {
          let s = 0; for (let i = 0; i < N; i += 4) s += (x[pos + d + i] || 0) * (x[nat + i] || 0);
          if (s > bv) { bv = s; best = d; }
        }
        pos += best;
      }
      const o = k * hop; if (o + N > outLen) break;
      for (let i = 0; i < N; i++) y[o + i] += (x[pos + i] || 0) * w[i];
      prev = pos; k++;
      inPos += hop / factor;
      if (onProgress && (k & 63) === 0) onProgress(inPos / x.length);
    }
    return y.subarray(0, Math.round(x.length * factor)).slice();
  }
  D.wsola = wsola;
  D.timeStretch = function (snd, factor, mode, onProgress) {
    const nc = snd.ch.length;
    if (mode === 'Tape (pitch follows)') return { sr: snd.sr, ch: snd.ch.map((x, c) => D.resample(x, snd.sr * factor, snd.sr, p => onProgress && onProgress((c + p) / nc))) };
    return { sr: snd.sr, ch: snd.ch.map((x, c) => wsola(x, snd.sr, factor, 0.06, 0.012, p => onProgress && onProgress((c + p) / nc))) };
  };
  D.pitchShift = function (snd, semis, keepLength, onProgress) {
    const r = Math.pow(2, semis / 12), nc = snd.ch.length;
    if (!keepLength) return { sr: snd.sr, ch: snd.ch.map((x, c) => D.resample(x, snd.sr * r, snd.sr, p => onProgress && onProgress((c + p) / nc))) };
    return {
      sr: snd.sr, ch: snd.ch.map((x, c) => {
        const y = wsola(x, snd.sr, r, 0.05, 0.012, p => onProgress && onProgress((c + p * 0.6) / nc));
        const z = D.resample(y, snd.sr, snd.sr / r, p => onProgress && onProgress((c + 0.6 + p * 0.4) / nc));
        const out = new Float32Array(x.length); out.set(z.subarray(0, Math.min(z.length, x.length))); return out;
      })
    };
  };

  // ---------- linear prediction (for error correction) ----------
  function autocorr(x, a, n, p, windowed) {
    const r = new Float64Array(p + 1);
    if (windowed) { // Hann-windowed copy gives much better estimates from short contexts
      const y = new Float64Array(n); for (let i = 0; i < n; i++) y[i] = x[a + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / n));
      for (let k = 0; k <= p; k++) { let s = 0; for (let i = k; i < n; i++) s += y[i] * y[i - k]; r[k] = s; }
    } else for (let k = 0; k <= p; k++) { let s = 0; for (let i = a + k; i < a + n; i++) s += x[i] * x[i - k]; r[k] = s; }
    r[0] *= 1.00001; r[0] += 1e-12; // a touch of regularisation
    return r;
  }
  function levinson(r, p) {
    const a = new Float64Array(p + 1), tmp = new Float64Array(p + 1);
    let e = r[0]; a[0] = 1;
    for (let i = 1; i <= p; i++) {
      let acc = r[i]; for (let j = 1; j < i; j++) acc -= a[j] * r[i - j];
      const k = e > 0 ? acc / e : 0;
      tmp.set(a); a[i] = k; for (let j = 1; j < i; j++) a[j] = tmp[j] - k * tmp[i - j];
      e *= (1 - k * k); if (e <= 0) break;
    }
    return a; // x[n] ~ sum_{j=1..p} a[j] x[n-j]
  }
  // replaces x[a..b) by linear-prediction extrapolation from both sides, cross-faded
  D.repairGap = function (x, a, b, order) {
    const g = b - a; if (g <= 0) return;
    const p = order || Math.min(64, Math.max(24, g * 2)), M = clamp(g * 24, 1024, 6000);
    const left = a - M >= p, right = b + M + p <= x.length;
    if (!left && !right) { const y0 = x[Math.max(0, a - 1)] || 0, y1 = x[Math.min(x.length - 1, b)] || 0; for (let i = 0; i < g; i++) x[a + i] = y0 + (y1 - y0) * (i + 1) / (g + 1); return; }
    const fwd = new Float64Array(g), bwd = new Float64Array(g);
    if (left) {
      const c = levinson(autocorr(x, a - M, M, p, true), p);
      const buf = Array.from(x.subarray(a - p, a));
      for (let i = 0; i < g; i++) { let s = 0; for (let j = 1; j <= p; j++) s += c[j] * buf[buf.length - j]; fwd[i] = s; buf.push(s); }
    }
    if (right) {
      const rev = Float32Array.from(x.subarray(b, b + M + p)).reverse();
      const c = levinson(autocorr(rev, 0, M + p, p, true), p);
      const buf = Array.from(rev.subarray(rev.length - p)).reverse(); // samples nearest to the gap, outermost first
      const tail = Array.from(x.subarray(b, b + p)).reverse(); // x[b+p-1] .. x[b]
      const hist = tail.slice();
      for (let i = 0; i < g; i++) { let s = 0; for (let j = 1; j <= p; j++) s += c[j] * hist[hist.length - j]; bwd[g - 1 - i] = s; hist.push(s); }
      void buf;
    }
    for (let i = 0; i < g; i++) {
      const t = (i + 1) / (g + 1), w = left && right ? 0.5 - 0.5 * Math.cos(Math.PI * t) : left ? 0 : 1;
      x[a + i] = fwd[i] * (1 - w) + bwd[i] * w;
    }
  };
  // finds clicks (LPC residual spikes) and clipped runs. sens 0..100
  D.detectErrors = function (snd, sens, opts, onProgress) {
    const o = opts || {}, events = [];
    const k = 16 - clamp(sens, 0, 100) / 100 * 10; // spike threshold in local robust sigmas (16 .. 6)
    const p = 16, B = 2048, SB = 256, maxLen = Math.round(snd.sr * 0.004), joinGap = Math.round(snd.sr * 0.0008);
    snd.ch.forEach((x, ci) => {
      if (o.clicks !== false && x.length > B + p) {
        // 1. linear-prediction residual (the coefficients follow the music block by block)
        const e = new Float32Array(x.length);
        for (let blk = p; blk < x.length; blk += B) {
          const n = Math.min(B, x.length - blk), fit = Math.max(p, Math.min(blk, x.length - B));
          const c = levinson(autocorr(x, fit, Math.min(B, x.length - fit), p, true), p);
          for (let i = blk; i < blk + n; i++) { let s2 = x[i]; for (let j = 1; j <= p; j++) s2 -= c[j] * x[i - j]; e[i] = s2; }
          if (onProgress && ((blk / B) & 63) === 0) onProgress((ci + blk / x.length * 0.7) / snd.ch.length);
        }
        // 2. local robust scale: median |residual| per 256 samples, the largest of the neighbours
        const nsb = Math.ceil(x.length / SB), med = new Float32Array(nsb), tmp = new Float32Array(SB);
        for (let b2 = 0; b2 < nsb; b2++) { const a2 = b2 * SB, m = Math.min(SB, x.length - a2); for (let i = 0; i < m; i++) tmp[i] = Math.abs(e[a2 + i]); const srt = tmp.subarray(0, m).sort(); med[b2] = srt[m >> 1] * 1.4826 + 1e-6; }
        const sig = (i) => { const b2 = (i / SB) | 0; let m = med[b2]; if (b2 > 0) m = Math.max(m, med[b2 - 1]); if (b2 + 1 < nsb) m = Math.max(m, med[b2 + 1]); return m; };
        // 3. isolated spikes only: a burst of large residual (a hi-hat, a consonant) is music, not a click
        let cur = null;
        for (let i = p; i < x.length; i++) {
          const ae = Math.abs(e[i]); if (ae < 1e-4) continue;
          const sg = sig(i); if (ae <= k * sg) continue;
          let busy = 0; for (let j = Math.max(0, i - 128); j < Math.min(x.length, i + 128); j++) if (Math.abs(e[j]) > k * 0.5 * sg) busy++;
          if (busy > 48) continue;
          if (cur && i - cur.b <= joinGap) { cur.b = i + 1; cur.strength = Math.max(cur.strength, ae / sg); }
          else { if (cur) events.push(cur); cur = { type: 'click', ch: ci, a: i, b: i + 1, strength: ae / sg }; }
        }
        if (cur) events.push(cur);
      }
      if (o.clips !== false) {
        let pk = 0; for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]));
        const thr = pk * 0.9995; let run = 0;
        if (pk > 0.3) for (let i = 0; i <= x.length; i++) {
          if (i < x.length && Math.abs(x[i]) >= thr) run++;
          else { if (run >= 3) events.push({ type: 'clip', ch: ci, a: i - run, b: i, strength: run }); run = 0; }
        }
      }
    });
    const out = [];
    for (const ev of events) {
      if (ev.type === 'click') { ev.a = Math.max(0, ev.a - 2); ev.b = Math.min(snd.ch[0].length, ev.b + 3); if (ev.b - ev.a > maxLen) continue; }
      out.push(ev);
    }
    out.sort((p1, q1) => p1.a - q1.a);
    return out.slice(0, o.max || 5000);
  };
  D.repairEvents = function (snd, events) {
    const out = copy(snd);
    for (const ev of events) {
      const chans = ev.ch == null || ev.ch === 'both' ? out.ch.map((_, i) => i) : [ev.ch];
      for (const c of chans) D.repairGap(out.ch[c], ev.a, ev.b, ev.type === 'clip' ? Math.min(48, Math.max(16, (ev.b - ev.a) * 2)) : 32);
    }
    return out;
  };

  // ---------- STFT helpers ----------
  function stft(x, N, hop) {
    const w = D.hann(N), bins = N / 2 + 1, frames = Math.max(1, Math.ceil((x.length + N) / hop));
    const re = [], im = [];
    const fr = new Float64Array(N), fi = new Float64Array(N);
    for (let f = 0; f < frames; f++) {
      const o = f * hop - N;
      for (let i = 0; i < N; i++) { const j = o + i; fr[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0; fi[i] = 0; }
      D.fft(fr, fi, false);
      re.push(Float32Array.from(fr.subarray(0, bins))); im.push(Float32Array.from(fi.subarray(0, bins)));
    }
    return { re, im, N, hop, bins, frames, len: x.length };
  }
  function istft(S) {
    const { N, hop, frames, len } = S, w = D.hann(N), y = new Float64Array(len), norm = new Float64Array(len);
    const fr = new Float64Array(N), fi = new Float64Array(N);
    for (let f = 0; f < frames; f++) {
      const re = S.re[f], im = S.im[f];
      for (let k = 0; k < S.bins; k++) { fr[k] = re[k]; fi[k] = im[k]; }
      for (let k = S.bins; k < N; k++) { fr[k] = re[N - k]; fi[k] = -im[N - k]; }
      D.fft(fr, fi, true);
      const o = f * hop - N;
      for (let i = 0; i < N; i++) { const j = o + i; if (j >= 0 && j < len) { y[j] += fr[i] * w[i]; norm[j] += w[i] * w[i]; } }
    }
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = norm[i] > 1e-9 ? y[i] / norm[i] : 0;
    return out;
  }
  D.stft = stft; D.istft = istft;

  // ---------- spectral editing: process a time x frequency rectangle ----------
  // r: {a, b (samples), f0, f1 (Hz), mode: 'attenuate'|'remove'|'heal'|'boost', db}
  D.spectralEdit = function (snd, r, onProgress) {
    const N = 2048, hop = 256, sr = snd.sr, out = copy(snd);
    const pad = N * 2, s0 = Math.max(0, r.a - pad), s1 = Math.min(snd.ch[0].length, r.b + pad);
    const binHz = sr / N;
    const k0 = Math.max(0, Math.floor(r.f0 / binHz)), k1 = Math.min(N / 2, Math.ceil(r.f1 / binHz));
    const edgeK = 2;
    const fMask = (k) => k < k0 - edgeK || k > k1 + edgeK ? 0 : k < k0 ? 1 - (k0 - k) / (edgeK + 1) : k > k1 ? 1 - (k - k1) / (edgeK + 1) : 1;
    const nc = out.ch.length;
    const chans = r.ch == null || r.ch === 'both' ? out.ch.map((_, i) => i) : [r.ch];
    chans.forEach((c, ci) => {
      const seg = snd.ch[c].slice(s0, s1);
      const S = stft(seg, N, hop);
      const tc = (f) => s0 + f * hop - N + N / 2; // frame centre in file samples
      const tMask = (f) => { const t = tc(f), ramp = hop * 2; if (t < r.a - ramp || t > r.b + ramp) return 0; if (t < r.a) return 1 - (r.a - t) / ramp; if (t > r.b) return 1 - (t - r.b) / ramp; return 1; };
      let fBefore = 0, fAfter = S.frames - 1;
      for (let f = 0; f < S.frames; f++) { if (tc(f) < r.a - hop * 2) fBefore = f; if (tc(f) > r.b + hop * 2) { fAfter = f; break; } }
      const mag = (f, k) => Math.hypot(S.re[f][k], S.im[f][k]);
      for (let f = 0; f < S.frames; f++) {
        const tm = tMask(f); if (tm <= 0) continue;
        for (let k = Math.max(0, k0 - edgeK); k <= Math.min(N / 2, k1 + edgeK); k++) {
          const m = tm * fMask(k); if (m <= 0) continue;
          let gn;
          if (r.mode === 'heal') {
            const u = fAfter > fBefore ? (f - fBefore) / (fAfter - fBefore) : 0.5;
            const target = mag(fBefore, k) * (1 - u) + mag(fAfter, k) * u, cur = mag(f, k);
            gn = cur > 1e-12 ? Math.min(1, target / cur) : 1;
          } else if (r.mode === 'remove') gn = 0;
          else gn = dbToGain(r.db || 0);
          const gg = 1 + (gn - 1) * m;
          S.re[f][k] *= gg; S.im[f][k] *= gg;
        }
        if (onProgress && (f & 31) === 0) onProgress((ci + f / S.frames) / nc);
      }
      const y = istft(S);
      // write back only the inside of the segment: the unprocessed margins reconstruct the original exactly
      const w0 = Math.max(0, r.a - N - s0), w1 = Math.min(y.length, r.b + N - s0);
      out.ch[c].set(y.subarray(w0, w1), s0 + w0);
    });
    return out;
  };

  // ---------- noise reduction (spectral subtraction with a learned or estimated noise print) ----------
  D.noiseProfile = function (snd, a, b) {
    const N = 2048, hop = 512, bins = N / 2 + 1, prof = new Float64Array(bins);
    let count = 0;
    for (const x of snd.ch) {
      const S = stft(x.slice(a, b), N, hop);
      for (let f = 2; f < S.frames - 2; f++) { for (let k = 0; k < bins; k++) prof[k] += Math.hypot(S.re[f][k], S.im[f][k]); count++; }
    }
    return Array.from(prof, v => count ? v / count : 0);
  };
  D.denoise = function (snd, opt, onProgress) {
    const N = 2048, hop = 512, bins = N / 2 + 1, out = copy(snd), nc = out.ch.length;
    const floor = dbToGain(-Math.abs(opt.reduction || 12)), over = opt.sensitivity == null ? 2 : opt.sensitivity;
    out.ch.forEach((x, c) => {
      const S = stft(x, N, hop);
      let prof = opt.profile;
      if (!prof) { // estimate: 15th percentile of each bin's magnitude over time
        prof = new Array(bins);
        const col = new Float32Array(S.frames);
        for (let k = 0; k < bins; k++) { for (let f = 0; f < S.frames; f++) col[f] = Math.hypot(S.re[f][k], S.im[f][k]); const s = col.slice().sort(); prof[k] = s[Math.floor(s.length * 0.15)] * 1.4; }
      }
      // smoothed power per bin (removes most "musical noise"), then a Wiener-style gain with a floor
      const ps = new Float32Array(bins), gk = new Float32Array(bins), alpha = clamp(opt.smoothing == null ? 0.6 : opt.smoothing, 0, 0.95);
      for (let f = 0; f < S.frames; f++) {
        for (let k = 0; k < bins; k++) {
          const m2 = S.re[f][k] * S.re[f][k] + S.im[f][k] * S.im[f][k], n2 = prof[k] * prof[k] * over * over;
          ps[k] = f === 0 ? m2 : ps[k] * alpha + m2 * (1 - alpha);
          gk[k] = ps[k] > 0 ? Math.max(floor, Math.sqrt(Math.max(0, ps[k] - n2) / ps[k])) : floor;
        }
        for (let k = 0; k < bins; k++) {
          const v = (gk[Math.max(0, k - 1)] + gk[k] * 2 + gk[Math.min(bins - 1, k + 1)]) / 4;
          S.re[f][k] *= v; S.im[f][k] *= v;
        }
        if (onProgress && (f & 63) === 0) onProgress((c + f / S.frames) / nc);
      }
      out.ch[c] = istft(S);
    });
    return out;
  };
  D.dehum = function (snd, opt) {
    const out = copy(snd), f0 = opt.freq || 50, nh = opt.harmonics || 6, q = opt.q || 30;
    for (const x of out.ch) for (let h = 1; h <= nh; h++) { const f = f0 * h; if (f > snd.sr * 0.45) break; biquad(x, rbj('notch', f, snd.sr, q)); }
    if (opt.lowcut) for (const x of out.ch) { biquad(x, rbj('highpass', opt.lowcut, snd.sr, 0.707)); }
    return out;
  };

  // ---------- dither + word length reduction ----------
  D.dither = function (snd, bits, type, seed) {
    if (!bits || bits >= 32 || type === 'Off') return snd;
    const out = copy(snd), q = Math.pow(2, bits - 1), lsb = 1 / q;
    let s = (seed || 12345) >>> 0;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const shaped = type === 'TPDF + noise shaping';
    for (const x of out.ch) {
      let e1 = 0, e2 = 0;
      for (let i = 0; i < x.length; i++) {
        const v = shaped ? x[i] - (2 * e1 - e2) : x[i];
        const d = (rnd() - rnd()) * lsb;
        let y = Math.round((v + d) * q) / q;
        if (y > 1 - lsb) y = 1 - lsb; else if (y < -1) y = -1;
        if (shaped) { e2 = e1; e1 = y - v; }
        x[i] = y;
      }
    }
    return out;
  };
  D.DITHERS = ['Off', 'TPDF', 'TPDF + noise shaping'];

  // ---------- spectrogram for the editor view (log-frequency rows, bytes 0..255 over -120..0 dB) ----------
  D.spectroView = function (x, sr, a, b, cols, rows, fmin) {
    const span = Math.max(1, b - a), spp = span / cols;
    const N = spp < 128 ? 1024 : spp < 512 ? 2048 : 4096, half = N / 2, w = D.hann(N);
    const fr = new Float64Array(N), fi = new Float64Array(N), mag = new Float32Array(half + 1);
    const out = new Uint8Array(cols * rows), fmax = sr / 2, lo = fmin || 20;
    const rowBin = new Float32Array(rows + 1);
    for (let r = 0; r <= rows; r++) rowBin[r] = lo * Math.pow(fmax / lo, r / rows) / sr * N;
    let lastCentre = -1e9;
    for (let c = 0; c < cols; c++) {
      const centre = Math.round(a + (c + 0.5) * spp);
      if (Math.abs(centre - lastCentre) >= Math.min(hop4(N), spp) || c === 0) {
        for (let i = 0; i < N; i++) { const j = centre - half + i; fr[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0; fi[i] = 0; }
        D.fft(fr, fi, false);
        for (let k = 0; k <= half; k++) mag[k] = Math.hypot(fr[k], fi[k]) / half * 2;
        lastCentre = centre;
      }
      for (let r = 0; r < rows; r++) {
        const k0 = Math.floor(rowBin[r]), k1 = Math.max(k0, Math.floor(rowBin[r + 1]));
        let m = 0;
        if (k1 === k0) { const f = rowBin[r] - k0; m = (mag[k0] || 0) * (1 - f) + (mag[k0 + 1] || 0) * f; }
        else for (let k = k0; k <= Math.min(half, k1); k++) if (mag[k] > m) m = mag[k];
        const db = m > 1e-9 ? 20 * Math.log10(m) : -200;
        out[(rows - 1 - r) * cols + c] = clamp(Math.round((db + 120) / 120 * 255), 0, 255);
      }
    }
    return out;
    function hop4(n) { return n / 4; }
  };

  // ---------- test tone / demo material ----------
  D.generate = function (kind, sr, sec, opt) {
    const n = Math.round(sr * sec), o = opt || {}, L = new Float32Array(n), R = new Float32Array(n);
    let s = 7;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; };
    if (kind === 'silence') return { sr, ch: o.mono ? [L] : [L, R] };
    if (kind === 'sine') { const f = o.freq || 1000, a = dbToGain(o.db == null ? -6 : o.db); for (let i = 0; i < n; i++) L[i] = R[i] = a * Math.sin(2 * Math.PI * f * i / sr); return { sr, ch: o.mono ? [L] : [L, R] }; }
    if (kind === 'noise') { const a = dbToGain(o.db == null ? -12 : o.db); for (let i = 0; i < n; i++) { L[i] = a * rnd(); R[i] = a * rnd(); } return { sr, ch: o.mono ? [L] : [L, R] }; }
    // 'demo': a little two-section groove with a bass line, chords, hats and kick, plus a quiet tail
    const bpm = 112, beat = 60 / bpm, mtof = m => 440 * Math.pow(2, (m - 69) / 12);
    const sm = (v) => { v = Math.min(1, Math.max(0, v)); return v * v * (3 - 2 * v); }; // smooth ramp
    const prog = [[45, 57, 60, 64], [41, 57, 60, 65], [48, 55, 60, 64], [43, 55, 59, 62]];
    let ph = [0, 0, 0, 0, 0], lp = 0; const pp = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const t = i / sr, b = t / beat, bar = Math.floor(b / 4), ch = prog[bar % 4], inBeat = b % 1, inBar = b % 4;
      const fadeOut = Math.min(1, Math.max(0, (sec - 1.5 - t) / 2));
      let l = 0, r = 0;
      // kick
      if (bar < Math.floor(sec / beat / 4) - 1) { const kt = inBeat * beat; const kf = 50 + 120 * Math.exp(-kt * 30); ph[0] += 2 * Math.PI * kf / sr; if (inBeat < 0.002) ph[0] = 0; const k = Math.sin(ph[0]) * Math.exp(-kt * 9) * sm(Math.min(kt / 0.004, (beat - kt) / 0.006)) * 0.55; l += k; r += k; }
      // bass (eighths)
      const bt = (b * 2) % 1 * beat / 2; ph[1] += 2 * Math.PI * mtof(ch[0] - 12) / sr;
      let saw = 0; for (let h = 1; h <= 12; h++) saw += Math.sin(ph[1] * h) / h * (1 - h / 14); // band-limited saw
      lp += (saw * 0.6 - lp) * 0.2; const bs = lp * Math.exp(-bt * 6) * sm(Math.min(bt / 0.005, (beat / 2 - bt) / 0.005)) * 0.35; l += bs; r += bs;
      // chord pad
      let pad = 0; for (let v = 1; v < 4; v++) { pp[v] += 2 * Math.PI * mtof(ch[v]) / sr; pad += Math.sin(pp[v] + v) + 0.3 * Math.sin(2 * pp[v]); }
      pad *= 0.045 * (0.6 + 0.4 * Math.sin(2 * Math.PI * t * 0.25)); l += pad * 1.1; r += pad * 0.9;
      // hats on the off-beats, panned
      const ht = ((b + 0.5) % 1) * beat; const hat = rnd() * Math.exp(-ht * 60) * sm(ht / 0.0015) * 0.12; l += hat * 0.6; r += hat;
      L[i] = l * fadeOut + rnd() * 0.0006; R[i] = r * fadeOut + rnd() * 0.0006; // a little hiss, like a real recording
    }
    // a couple of clicks to find with Error Correction
    for (const at of [0.37, 0.71]) { const i = Math.round(n * at); if (i < n - 2) { L[i] += 0.6; L[i + 1] -= 0.4; } }
    return { sr, ch: [L, R] };
  };

  // ---------- worker dispatch ----------
  D.ops = {
    analyze: (m, P) => D.analyze(m.snd, m.a, m.b, P),
    loudness: (m) => D.loudness(m.snd, m.a, m.b),
    truePeakDb: (m) => gainToDb(Math.max(...m.snd.ch.map(x => D.truePeak(x).peak))),
    gain: (m) => D.gain(m.snd, m.db),
    normalize: (m) => D.normalize(m.snd, m.opt),
    fade: (m) => D.fade(m.snd, m.dir, m.curve),
    envelope: (m) => D.envelope(m.snd, m.points),
    dc: (m) => D.dcRemove(m.snd),
    invert: (m) => D.invert(m.snd, m.which),
    reverse: (m) => D.reverse(m.snd),
    swap: (m) => D.swap(m.snd),
    channels: (m) => D.channels(m.snd, m.mode),
    stretch: (m, P) => D.timeStretch(m.snd, m.factor, m.mode, P),
    pitch: (m, P) => D.pitchShift(m.snd, m.semis, m.keepLength, P),
    resample: (m, P) => ({ sr: m.to, ch: m.snd.ch.map((x, c) => D.resample(x, m.snd.sr, m.to, p => P && P((c + p) / m.snd.ch.length))) }),
    detect: (m, P) => D.detectErrors(m.snd, m.sens, m.opts, P),
    repair: (m) => D.repairEvents(m.snd, m.events),
    spectral: (m, P) => D.spectralEdit(m.snd, m.r, P),
    profile: (m) => D.noiseProfile(m.snd, m.a, m.b),
    denoise: (m, P) => D.denoise(m.snd, m.opt, P),
    dehum: (m) => D.dehum(m.snd, m.opt),
    dither: (m) => D.dither(m.snd, m.bits, m.type, m.seed),
    silences: (m) => D.findSilences(m.snd, m.thr, m.min),
    audible: (m) => D.findAudible(m.snd, m.thr),
    spectro: (m) => D.spectroView(m.x, m.sr, m.a, m.b, m.cols, m.rows, m.fmin),
    generate: (m) => D.generate(m.kind, m.sr, m.sec, m.opt)
  };
}); })(typeof self !== 'undefined' ? self : this);
