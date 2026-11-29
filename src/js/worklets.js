// Lathe - AudioWorklet processors: the brickwall limiter (used live and when rendering), the meter tap
// (K-weighted loudness blocks, sample and true peak, correlation) and the recorder.
// The module is loaded from a data: URL, because blob: worklets fail on file:// pages.
(function () {
  const SP = window.Lathe;
  const SRC = String.raw`
// 8x oversampled peak detection (16 taps per phase): finer than the 4x meters, so limited output reads under the ceiling on them
const TPH = (() => {
  const L = 8, taps = 128, h = [];
  for (let m = 0; m < taps; m++) {
    const t = (m - (taps - 1) / 2) / L, s = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    h.push(s * (0.42 - 0.5 * Math.cos(2 * Math.PI * m / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * m / (taps - 1))));
  }
  const ph = []; for (let p = 0; p < L; p++) { const a = []; for (let k = p; k < taps; k += L) a.push(h[k]); const s = a.reduce((x, v) => x + v, 0); ph.push(a.map(v => v / s)); }
  return ph;
})();
const TLEN = TPH[0].length;
// keeps the last TLEN samples of a channel and returns the largest |value| between the last two samples (4x)
class TruePeak {
  constructor() { this.h = new Float32Array(TLEN * 2); this.i = 0; }
  push(v) {
    const h = this.h, n = TLEN; h[this.i] = v; h[this.i + n] = v; this.i = (this.i + 1) % n;
    let best = Math.abs(v);
    for (let p = 0; p < TPH.length; p++) { const c = TPH[p]; let s = 0; for (let k = 0; k < n; k++) s += c[k] * h[this.i + n - 1 - k + (k < n ? 0 : 0)]; const a = Math.abs(s); if (a > best) best = a; }
    return best;
  }
}
function kWeights(sr) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196, K = Math.tan(Math.PI * f0 / sr);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416); let a0 = 1 + K / Q + K * K;
  const pre = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr); a0 = 1 + K / Q + K * K;
  return [pre, [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]];
}

class LatheLimiter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'ceiling', defaultValue: -1, minValue: -24, maxValue: 0, automationRate: 'k-rate' },
      { name: 'drive', defaultValue: 0, minValue: -12, maxValue: 36, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.06, minValue: 0.001, maxValue: 2, automationRate: 'k-rate' },
      { name: 'truepeak', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
    ];
  }
  constructor() {
    super();
    this.L = Math.max(16, Math.round(sampleRate * 0.0015)); // 1.5 ms look-ahead
    const L = this.L;
    // the true-peak detector sees a sample TLEN/2 samples late, so the audio is delayed by that much more
    this.DL = L + (TLEN >> 1) + 1;
    this.delay = [new Float32Array(this.DL), new Float32Array(this.DL)]; this.dw = 0;
    this.H = L + (TLEN >> 1); // hold window: look-ahead plus the detector delay
    this.minQ = new Float32Array(this.H + 2); this.minT = new Int32Array(this.H + 2); this.qh = 0; this.qt = 0; this.n = 0;
    this.box = new Float32Array(L).fill(1); this.bi = 0; this.bsum = L;
    this.env = 1; this.tp = [new TruePeak(), new TruePeak()];
    this.grMin = 1; this.cnt = 0;
  }
  process(inputs, outputs, P) {
    const inp = inputs[0], out = outputs[0];
    if (!out || !out.length) return true;
    const n = out[0].length, L = this.L;
    const inL = inp && inp[0] ? inp[0] : null, inR = inp && inp[1] ? inp[1] : inL;
    const ceil = Math.pow(10, P.ceiling[0] / 20), drive = Math.pow(10, P.drive[0] / 20);
    const rel = Math.exp(-1 / (sampleRate * Math.max(0.001, P.release[0]))), useTP = P.truepeak[0] > 0.5;
    const oL = out[0], oR = out[1] || out[0];
    for (let i = 0; i < n; i++) {
      const xl = inL ? inL[i] * drive : 0, xr = inR ? inR[i] * drive : 0;
      const pk = useTP ? Math.max(this.tp[0].push(xl), this.tp[1].push(xr)) : Math.max(Math.abs(xl), Math.abs(xr));
      const tgt = useTP ? ceil * 0.986 : ceil; // a 0.12 dB safety margin for true-peak mode
      const req = pk > tgt ? tgt / pk : 1;
      // sliding minimum of the required gain over the look-ahead window
      const t = this.n++;
      const Q = this.H + 2;
      while (this.qt > this.qh && this.minQ[(this.qt - 1) % Q] >= req) this.qt--;
      this.minQ[this.qt % Q] = req; this.minT[this.qt % Q] = t; this.qt++;
      while (this.minT[this.qh % Q] <= t - this.H - 1) this.qh++;
      const hold = this.minQ[this.qh % Q];
      // release (attack is instant into the hold), then a box filter as long as the look-ahead
      this.env = hold < this.env ? hold : hold - (hold - this.env) * rel;
      if (this.env > 1) this.env = 1;
      this.bsum += this.env - this.box[this.bi]; this.box[this.bi] = this.env; this.bi = (this.bi + 1) % L;
      const gn = Math.min(this.env, this.bsum / L);
      // delay line
      const d0 = this.delay[0], d1 = this.delay[1], w = this.dw, r = (w + 1) % this.DL;
      d0[w] = xl; d1[w] = xr; this.dw = r;
      let yl = d0[r] * gn, yr = d1[r] * gn;
      if (yl > ceil) yl = ceil; else if (yl < -ceil) yl = -ceil;
      if (yr > ceil) yr = ceil; else if (yr < -ceil) yr = -ceil;
      oL[i] = yl; if (out[1]) oR[i] = yr;
      if (gn < this.grMin) this.grMin = gn;
    }
    if ((this.cnt += n) >= 2048) { this.port.postMessage({ gr: 20 * Math.log10(this.grMin) }); this.grMin = 1; this.cnt = 0; }
    return true;
  }
}
registerProcessor('lathe-limiter', LatheLimiter);

class LatheMeter extends AudioWorkletProcessor {
  constructor() {
    super();
    const [pre, rlb] = kWeights(sampleRate); this.kw = [pre, rlb];
    this.ks = [new Float64Array(8), new Float64Array(8)];
    this.blockLen = Math.round(sampleRate * 0.1); this.bpos = 0; this.kacc = [0, 0];
    this.tp = [new TruePeak(), new TruePeak()];
    this.reset(); this.port.onmessage = (e) => { if (e.data === 'reset') this.reset(); };
  }
  reset() { this.pk = [0, 0]; this.tpk = [0, 0]; this.sq = [0, 0]; this.lr = 0; this.cn = 0; }
  kfilt(c, x) {
    const s = this.ks[c], [p, r] = this.kw;
    const y1 = p[0] * x + p[1] * s[0] + p[2] * s[1] - p[3] * s[2] - p[4] * s[3]; s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y1;
    const y2 = r[0] * y1 + r[1] * s[4] + r[2] * s[5] - r[3] * s[6] - r[4] * s[7]; s[5] = s[4]; s[4] = y1; s[7] = s[6]; s[6] = y2;
    return y2;
  }
  process(inputs, outputs) {
    const inp = inputs[0];
    if (outputs[0] && outputs[0][0]) outputs[0][0].fill(0);
    if (!inp || !inp.length) return true;
    const L = inp[0], R = inp[1] || inp[0], n = L.length, stereo = !!inp[1];
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > this.pk[0]) this.pk[0] = al; if (ar > this.pk[1]) this.pk[1] = ar;
      const tl = this.tp[0].push(l), tr = this.tp[1].push(r);
      if (tl > this.tpk[0]) this.tpk[0] = tl; if (tr > this.tpk[1]) this.tpk[1] = tr;
      this.sq[0] += l * l; this.sq[1] += r * r; this.lr += l * r; this.cn++;
      const kl = this.kfilt(0, l), kr = this.kfilt(1, r);
      this.kacc[0] += kl * kl; this.kacc[1] += kr * kr;
      if (++this.bpos >= this.blockLen) {
        const ms = (this.kacc[0] + (stereo ? this.kacc[1] : this.kacc[0])) / this.blockLen;
        this.port.postMessage({ block: ms });
        this.kacc = [0, 0]; this.bpos = 0;
      }
    }
    if (this.cn >= 1024) {
      this.port.postMessage({ pk: this.pk, tp: this.tpk, sq: this.sq, lr: this.lr, n: this.cn });
      this.reset();
    }
    return true;
  }
}
registerProcessor('lathe-meter', LatheMeter);

class LatheRecorder extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.buf = null; this.port.onmessage = (e) => { if (e.data === 'start') this.on = true; else if (e.data === 'stop') { this.flush(); this.on = false; this.port.postMessage({ stopped: true }); } }; this.acc = []; this.cnt = 0; }
  flush() { if (this.acc.length) { const nc = this.acc[0].length, out = []; for (let c = 0; c < nc; c++) { const a = new Float32Array(this.cnt); let o = 0; for (const blk of this.acc) { a.set(blk[c], o); o += blk[c].length; } out.push(a); } this.port.postMessage({ chunk: out, t: currentTime }, out.map(a => a.buffer)); this.acc = []; this.cnt = 0; } }
  process(inputs, outputs) {
    const inp = inputs[0];
    if (outputs[0]) for (const o of outputs[0]) o.fill(0);
    if (!inp || !inp.length) return true;
    let pk = 0; for (const c of inp) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > pk) pk = a; }
    this.lvl = Math.max(this.lvl || 0, pk);
    if ((this.lc = (this.lc || 0) + inp[0].length) >= 2048) { this.port.postMessage({ level: this.lvl }); this.lvl = 0; this.lc = 0; }
    if (this.on) { this.acc.push(inp.map(c => c.slice())); this.cnt += inp[0].length; if (this.cnt >= 16384) this.flush(); }
    return true;
  }
}
registerProcessor('lathe-recorder', LatheRecorder);
`;
  const URL_ = 'data:text/javascript;base64,' + btoa(unescape(encodeURIComponent(SRC)));
  const loaded = new WeakMap();
  function ensure(ctx) {
    if (!ctx.audioWorklet) return Promise.reject(new Error('AudioWorklet is not available'));
    if (!loaded.has(ctx)) loaded.set(ctx, ctx.audioWorklet.addModule(URL_));
    return loaded.get(ctx);
  }
  SP.Worklets = { ensure, SRC };
})();
