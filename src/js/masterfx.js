// Lathe - mastering effects added to the shared effect family: brickwall limiter (AudioWorklet),
// three-band compressor, stereo imager, de-esser and a utility (gain, balance, phase, mono).
// Every builder works on a live AudioContext and on an OfflineAudioContext (renders sound identical).
(function () {
  const SP = window.Lathe, FX = SP.FX, F = SP.fmt;
  const { P, C, stereoGain, setP, nyq, dbToGain } = FX;

  Object.assign(FX.TYPES, {
    limiter: {
      name: 'Brickwall Limiter', short: 'Limiter', hint: 'Look-ahead limiter with true-peak detection. Raise Drive for loudness; the output never passes the Ceiling.',
      params: [P('drive', 'Drive', 0, 24, 0, F.db), P('ceiling', 'Ceiling', -12, 0, -1, F.db), P('release', 'Release', 0.005, 1, 0.08, F.ms, 'log')],
      choices: [C('detect', 'Detection', ['True peak (4x)', 'Sample peak'], 'True peak (4x)')]
    },
    mbcomp: {
      name: 'Multiband Compressor', short: 'Multiband', hint: 'Three bands split with phase-matched Linkwitz-Riley crossovers, each with its own compressor and gain.',
      params: [
        P('x1', 'Low / mid', 40, 1000, 180, F.hz, 'log'), P('x2', 'Mid / high', 800, 12000, 3200, F.hz, 'log'),
        P('t1', 'Low thresh', -48, 0, -18, F.db), P('r1', 'Low ratio', 1, 10, 2, F.ratio, 'log'), P('g1', 'Low gain', -12, 12, 0, F.db),
        P('t2', 'Mid thresh', -48, 0, -18, F.db), P('r2', 'Mid ratio', 1, 10, 1.8, F.ratio, 'log'), P('g2', 'Mid gain', -12, 12, 0, F.db),
        P('t3', 'High thresh', -48, 0, -20, F.db), P('r3', 'High ratio', 1, 10, 2, F.ratio, 'log'), P('g3', 'High gain', -12, 12, 0, F.db),
        P('attack', 'Attack', 0.0005, 0.1, 0.015, F.ms, 'log'), P('release', 'Release', 0.02, 1, 0.18, F.ms, 'log')
      ],
      choices: [C('listen', 'Listen', ['All bands', 'Low only', 'Mid only', 'High only'], 'All bands')]
    },
    imager: {
      name: 'Stereo Imager', short: 'Imager', hint: 'Widen or narrow the stereo image and keep the low end in mono.',
      params: [P('width', 'Width', 0, 2, 1, F.pct), P('mono', 'Mono below', 20, 400, 20, v => v <= 20.5 ? 'Off' : F.hz(v), 'log'), P('mid', 'Mid level', -12, 6, 0, F.db), P('side', 'Side level', -12, 6, 0, F.db)],
      choices: []
    },
    deesser: {
      name: 'De-esser', hint: 'Compresses only the band where sibilance lives.',
      params: [P('freq', 'Frequency', 2000, 14000, 6500, F.hz, 'log'), P('threshold', 'Threshold', -60, 0, -30, F.db), P('ratio', 'Ratio', 1, 20, 6, F.ratio, 'log'), P('release', 'Release', 0.01, 0.5, 0.06, F.ms, 'log')],
      choices: [C('listen', 'Listen', ['Output', 'Sibilance band'], 'Output')]
    },
    utility: {
      name: 'Utility', hint: 'Gain, balance, phase and mono check.',
      params: [P('gain', 'Gain', -24, 24, 0, F.db), P('balance', 'Balance', -1, 1, 0, F.pan)],
      choices: [C('phase', 'Phase', ['Normal', 'Invert left', 'Invert right', 'Invert both'], 'Normal'), C('mode', 'Channels', ['Stereo', 'Mono', 'Swap L/R', 'Left only', 'Right only', 'Side only'], 'Stereo')]
    }
  });
  // Chrome's compressor adds its own make-up gain (from the static curve). Lathe works it out exactly
  // (the same sums as Chromium's DynamicsCompressorKernel) and takes it back out, so only the Makeup knob adds gain.
  const mkCache = new Map();
  FX.autoMakeupDb = function (dbThreshold, dbKnee, ratio) {
    const key = dbThreshold.toFixed(3) + '|' + dbKnee.toFixed(3) + '|' + ratio.toFixed(4);
    if (mkCache.has(key)) return mkCache.get(key);
    const d2l = (d) => Math.pow(10, d / 20), l2d = (l) => 20 * Math.log10(l);
    const linT = d2l(dbThreshold);
    const knee = (x, k) => x < linT ? x : linT + (1 - Math.exp(-k * (x - linT))) / k;
    const slopeAt = (x, k) => { if (x < linT) return 1; const x2 = x * 1.001; return (l2d(knee(x2, k)) - l2d(knee(x, k))) / (l2d(x2) - l2d(x)); };
    const xk = d2l(dbThreshold + dbKnee);
    let minK = 0.1, maxK = 10000, k = 5;
    for (let i = 0; i < 15; i++) { const sl = slopeAt(xk, k); if (sl < 1 / ratio) maxK = k; else minK = k; k = Math.sqrt(minK * maxK); }
    const yKneeDb = l2d(knee(xk, k));
    const sat = (x) => x < xk ? knee(x, k) : d2l(yKneeDb + (l2d(x) - (dbThreshold + dbKnee)) / ratio);
    const v = l2d(Math.pow(1 / sat(1), 0.6));
    if (mkCache.size > 500) mkCache.clear();
    mkCache.set(key, v); return v;
  };
  const PREDELAY = 0.006; // Chrome's compressor look-ahead

  // the shared compressor, with the dry path delayed to match and no hidden make-up gain
  FX.builders.comp = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx), dry = stereoGain(ctx, 0), wet = stereoGain(ctx, 1);
    const dl = ctx.createDelay(0.05); dl.delayTime.value = PREDELAY;
    const c = ctx.createDynamicsCompressor(), mk = stereoGain(ctx);
    input.connect(dl).connect(dry).connect(output);
    input.connect(c).connect(mk).connect(wet).connect(output);
    return {
      input, output,
      update(p) {
        const knee = Math.min(40, p.knee);
        setP(ctx, c.threshold, p.threshold); setP(ctx, c.ratio, p.ratio); setP(ctx, c.knee, knee);
        setP(ctx, c.attack, Math.min(1, p.attack)); setP(ctx, c.release, Math.min(1, p.release));
        setP(ctx, mk.gain, dbToGain(p.makeup - FX.autoMakeupDb(p.threshold, knee, p.ratio)));
        setP(ctx, dry.gain, 1 - p.mix); setP(ctx, wet.gain, p.mix);
      },
      reduction() { return c.reduction; },
      dispose() { }
    };
  };

  FX.MASTER_ORDER = ['eq', 'comp', 'mbcomp', 'limiter', 'imager', 'deesser', 'sat', 'filter', 'utility', 'reverb', 'echo', 'mod', 'dist', 'gate', 'vocoder'];

  // note: for Web Audio low-pass / high-pass filters Q is in dB, so a Butterworth section is −3.01 dB; for all-pass it is linear
  const bq = (ctx, type, f, q) => {
    const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f;
    const lin = q == null ? Math.SQRT1_2 : q;
    b.Q.value = type === 'lowpass' || type === 'highpass' ? 20 * Math.log10(lin) : lin;
    b.channelCount = 2; b.channelCountMode = 'explicit'; return b;
  };
  // a cascade of nodes, returns [first, last]
  const chain = (nodes) => { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return [nodes[0], nodes[nodes.length - 1]]; };

  FX.builders.limiter = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx);
    const node = new AudioWorkletNode(ctx, 'lathe-limiter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    input.connect(node).connect(output);
    const api = {
      input, output, grDb: 0,
      update(p) {
        const set = (k, v) => { const prm = node.parameters.get(k); if (FX.isOffline(ctx)) prm.value = v; else prm.setValueAtTime(v, ctx.currentTime); };
        set('drive', p.drive); set('ceiling', p.ceiling); set('release', p.release); set('truepeak', p.detect === 'Sample peak' ? 0 : 1);
      },
      reduction() { return api.grDb; },
      dispose() { try { node.port.onmessage = null; } catch (e) { } }
    };
    node.port.onmessage = (e) => { if (e.data && e.data.gr != null) api.grDb = e.data.gr; };
    return api;
  };

  FX.builders.mbcomp = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx);
    const lpA = [bq(ctx, 'lowpass', 180), bq(ctx, 'lowpass', 180)], ap = bq(ctx, 'allpass', 3200);
    const hpA = [bq(ctx, 'highpass', 180), bq(ctx, 'highpass', 180)];
    const lpB = [bq(ctx, 'lowpass', 3200), bq(ctx, 'lowpass', 3200)], hpB = [bq(ctx, 'highpass', 3200), bq(ctx, 'highpass', 3200)];
    const comps = [0, 1, 2].map(() => ctx.createDynamicsCompressor()), gains = [0, 1, 2].map(() => stereoGain(ctx)), solo = [0, 1, 2].map(() => stereoGain(ctx));
    // low = LP(x1) · AP(x2); mid = HP(x1) · LP(x2); high = HP(x1) · HP(x2)  → the sum is flat (two all-passes)
    let [a, b] = chain([...lpA, ap]); input.connect(a); b.connect(comps[0]);
    [a, b] = chain(hpA); input.connect(a);
    let [c, d] = chain(lpB); b.connect(c); d.connect(comps[1]);
    [c, d] = chain(hpB); b.connect(c); d.connect(comps[2]);
    comps.forEach((cp, i) => cp.connect(gains[i]).connect(solo[i]).connect(output));
    return {
      input, output,
      update(p) {
        for (const f of lpA.concat(hpA)) setP(ctx, f.frequency, nyq(ctx, p.x1));
        for (const f of lpB.concat(hpB, [ap])) setP(ctx, f.frequency, nyq(ctx, Math.max(p.x2, p.x1 * 1.5)));
        [[p.t1, p.r1, p.g1], [p.t2, p.r2, p.g2], [p.t3, p.r3, p.g3]].forEach(([t, r, g], i) => {
          setP(ctx, comps[i].threshold, t); setP(ctx, comps[i].ratio, r); setP(ctx, comps[i].knee, 6);
          setP(ctx, comps[i].attack, p.attack); setP(ctx, comps[i].release, p.release); setP(ctx, gains[i].gain, dbToGain(g - FX.autoMakeupDb(t, 6, r)));
        });
        const L = ['All bands', 'Low only', 'Mid only', 'High only'].indexOf(p.listen);
        solo.forEach((s, i) => setP(ctx, s.gain, L <= 0 || L - 1 === i ? 1 : 0));
      },
      reduction() { return Math.min(...comps.map(c => c.reduction)); },
      dispose() { }
    };
  };

  FX.builders.imager = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx);
    const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const mid = g(0.5), side = g(0.5), sideNeg = g(-1), midGain = g(1), sideGain = g(1);
    const hp1 = bq(ctx, 'highpass', 20), hp2 = bq(ctx, 'highpass', 20);
    hp1.channelCount = hp2.channelCount = 1;
    const lToS = g(1), rToS = g(-1);
    input.connect(sp);
    sp.connect(mid, 0); sp.connect(mid, 1);
    sp.connect(lToS, 0); sp.connect(rToS, 1); lToS.connect(side); rToS.connect(side);
    mid.connect(midGain); side.connect(hp1).connect(hp2).connect(sideGain);
    const toL = g(1), toR = g(1);
    midGain.connect(toL); midGain.connect(toR);
    sideGain.connect(toL); sideGain.connect(sideNeg).connect(toR);
    toL.connect(mg, 0, 0); toR.connect(mg, 0, 1); mg.connect(output);
    return {
      input, output,
      update(p) {
        setP(ctx, midGain.gain, dbToGain(p.mid));
        setP(ctx, sideGain.gain, p.width * dbToGain(p.side));
        const f = p.mono <= 20.5 ? 1 : p.mono;
        setP(ctx, hp1.frequency, f); setP(ctx, hp2.frequency, f);
      },
      dispose() { }
    };
  };

  FX.builders.deesser = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx);
    const lp = [bq(ctx, 'lowpass', 6500), bq(ctx, 'lowpass', 6500)], hp = [bq(ctx, 'highpass', 6500), bq(ctx, 'highpass', 6500)];
    // the low band runs through a compressor that does nothing, so both bands share the compressor's look-ahead delay
    const cLow = ctx.createDynamicsCompressor(), cHigh = ctx.createDynamicsCompressor();
    cLow.threshold.value = 0; cLow.ratio.value = 1; cLow.knee.value = 0;
    const lowOut = stereoGain(ctx), highOut = stereoGain(ctx);
    let [a, b] = chain(lp); input.connect(a); b.connect(cLow).connect(lowOut).connect(output);
    [a, b] = chain(hp); input.connect(a); b.connect(cHigh).connect(highOut).connect(output);
    return {
      input, output,
      update(p) {
        for (const f of lp.concat(hp)) setP(ctx, f.frequency, nyq(ctx, p.freq));
        setP(ctx, cHigh.threshold, p.threshold); setP(ctx, cHigh.ratio, p.ratio); setP(ctx, cHigh.knee, 3);
        setP(ctx, cHigh.attack, 0.001); setP(ctx, cHigh.release, p.release);
        setP(ctx, highOut.gain, dbToGain(-FX.autoMakeupDb(p.threshold, 3, p.ratio)));
        setP(ctx, lowOut.gain, p.listen === 'Sibilance band' ? 0 : 1);
      },
      reduction() { return cHigh.reduction; },
      dispose() { }
    };
  };

  FX.builders.utility = (ctx) => {
    const input = stereoGain(ctx), output = stereoGain(ctx);
    const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
    const m = [[0, 0], [0, 0]].map(r => r.map(() => { const n = ctx.createGain(); n.gain.value = 0; return n; })); // m[out][in]
    input.connect(sp);
    for (let o = 0; o < 2; o++) for (let i = 0; i < 2; i++) { sp.connect(m[o][i], i); m[o][i].connect(mg, 0, o); }
    mg.connect(output);
    return {
      input, output,
      update(p) {
        const gn = dbToGain(p.gain);
        const bl = p.balance, gl = bl > 0 ? 1 - bl : 1, gr = bl < 0 ? 1 + bl : 1;
        const pl = p.phase === 'Invert left' || p.phase === 'Invert both' ? -1 : 1, pr = p.phase === 'Invert right' || p.phase === 'Invert both' ? -1 : 1;
        let M;
        switch (p.mode) {
          case 'Mono': M = [[0.5, 0.5], [0.5, 0.5]]; break;
          case 'Swap L/R': M = [[0, 1], [1, 0]]; break;
          case 'Left only': M = [[1, 0], [1, 0]]; break;
          case 'Right only': M = [[0, 1], [0, 1]]; break;
          case 'Side only': M = [[0.5, -0.5], [-0.5, 0.5]]; break;
          default: M = [[1, 0], [0, 1]];
        }
        const ph = [pl, pr], bal = [gl, gr];
        for (let o = 0; o < 2; o++) for (let i = 0; i < 2; i++) setP(ctx, m[o][i].gain, M[o][i] * ph[i] * bal[o] * gn);
      },
      dispose() { }
    };
  };
})();
