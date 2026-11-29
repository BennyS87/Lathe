// Lathe - DSP checks (run by npm test and in CI)
const D = require('./load');
let fails = 0, n = 0;
const ok = (cond, msg, extra) => { n++; if (!cond) { fails++; console.log('FAIL', msg, extra != null ? extra : ''); } else console.log('ok  ', msg, extra != null ? extra : ''); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sr = 48000;
const sine = (f, db, sec, rate, phase) => { const r = rate || sr, n = Math.round(r * sec), x = new Float32Array(n), a = Math.pow(10, db / 20); for (let i = 0; i < n; i++) x[i] = a * Math.sin(2 * Math.PI * f * i / r + (phase || 0)); return x; };

// loudness: EBU Tech 3341 case 1 / 2: 1 kHz sine at -23 / -33 dBFS on both channels = -23 / -33 LUFS
for (const lv of [-23, -33]) for (const rate of [44100, 48000]) {
  const x = sine(1000, lv, 20, rate); const L = D.loudness({ sr: rate, ch: [x, x.slice()] });
  ok(near(L.integrated, lv, 0.1), `integrated loudness ${lv} dBFS sine @${rate}`, L.integrated.toFixed(2));
}
{ // gating: -36 / -23 / -36 LUFS (10 s / 60 s / 10 s) integrates to -23 (EBU case 3 style)
  const a = sine(1000, -36, 10), b = sine(1000, -23, 60), x = new Float32Array(a.length * 2 + b.length); x.set(a); x.set(b, a.length); x.set(a, a.length + b.length);
  const L = D.loudness({ sr, ch: [x, x.slice()] });
  ok(near(L.integrated, -23, 0.1), 'relative gate ignores the quiet ends', L.integrated.toFixed(2));
}
{ // LRA: 20 s at -20 then 20 s at -30 → about 10 LU
  const a = sine(1000, -20, 20), b = sine(1000, -30, 20), x = new Float32Array(a.length + b.length); x.set(a); x.set(b, a.length);
  const L = D.loudness({ sr, ch: [x, x.slice()] });
  ok(near(L.lra, 10, 1), 'loudness range of a 10 dB step', L.lra.toFixed(2));
}
{ // true peak: fs/4 sine with 45 degree phase has sample peak 0.707 and true peak 1.0
  const x = sine(sr / 4, 0, 0.5, sr, Math.PI / 4);
  const sp = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), tp = D.truePeak(x).peak;
  ok(near(20 * Math.log10(sp), -3.01, 0.05) && near(20 * Math.log10(tp), 0, 0.3), 'true peak finds the inter-sample peak', (20 * Math.log10(tp)).toFixed(2) + ' dBTP');
}
{ // normalize and gain
  const x = sine(440, -12, 1); const s = { sr, ch: [x, x.slice()] };
  const p = D.normalize(s, { mode: 'peak', target: -1 }); ok(near(20 * Math.log10(D.analyze(p).channels[0].peak), -1, 0.01), 'peak normalize to -1 dBFS');
  const l = D.normalize(s, { mode: 'loudness', target: -14 }); ok(near(D.loudness(l).integrated, -14, 0.1), 'loudness normalize to -14 LUFS', D.loudness(l).integrated.toFixed(2));
  const c = D.normalize(s, { mode: 'loudness', target: 0, ceiling: -1 }); ok(D.analyze(c).truePeakDb <= -0.99, 'loudness normalize respects the true-peak ceiling', D.analyze(c).truePeakDb.toFixed(2));
}
{ // resample 48k -> 44.1k keeps the pitch and level of a 1 kHz tone
  const x = sine(1000, -6, 1); const y = D.resample(x, 48000, 44100);
  ok(y.length === 44100, 'resampled length', y.length);
  const ref = sine(1000, -6, 1, 44100); let err = 0; for (let i = 2000; i < 42000; i++) err = Math.max(err, Math.abs(y[i] - ref[i]));
  ok(err < 2e-3, 'resampled waveform matches a native 44.1k tone', err.toExponential(2));
}
{ // time stretch and pitch shift
  const x = sine(220, -6, 2); const s = { sr, ch: [x] };
  const t = D.timeStretch(s, 1.5, 'Keep pitch'); ok(near(t.ch[0].length / sr, 3, 0.01), 'time stretch 1.5x length', (t.ch[0].length / sr).toFixed(3));
  const zc = (y) => { let z = 0; for (let i = 1000; i < y.length - 1000; i++) if (y[i - 1] < 0 && y[i] >= 0) z++; return z / ((y.length - 2000) / sr); };
  ok(near(zc(t.ch[0]), 220, 3), 'time stretch keeps pitch', zc(t.ch[0]).toFixed(1));
  const p = D.pitchShift(s, 12, true); ok(p.ch[0].length === x.length && near(zc(p.ch[0]), 440, 6), 'pitch shift +12 keeps length, doubles pitch', zc(p.ch[0]).toFixed(1));
}
{ // error detection and repair: clicks in a tone are found and repaired close to the clean signal
  const clean = sine(330, -10, 3); const x = clean.slice(); const pos = [30000, 70011, 110500];
  for (const p of pos) { x[p] += 0.5; x[p + 1] -= 0.3; }
  const ev = D.detectErrors({ sr, ch: [x] }, 60, {});
  const found = pos.filter(p => ev.some(e => e.a <= p && e.b > p)).length;
  ok(found === 3 && ev.length <= 5, 'clicks found', found + ' of 3, ' + ev.length + ' events');
  const fixed = D.repairEvents({ sr, ch: [x] }, ev).ch[0];
  let err = 0; for (const p of pos) for (let i = p - 5; i < p + 6; i++) err = Math.max(err, Math.abs(fixed[i] - clean[i]));
  ok(err < 0.02, 'repaired samples are close to the clean tone', err.toFixed(4));
  // clipping
  const y = sine(200, 3, 1).map(v => Math.max(-1, Math.min(1, v)));
  const ce = D.detectErrors({ sr, ch: [y] }, 50, { clicks: false });
  ok(ce.length > 100 && ce.every(e => e.type === 'clip'), 'clipped runs found', ce.length);
}
{ // spectral edit: removing 900-1100 Hz between 0.5 and 1.5 s kills a 1 kHz tone there but keeps a 200 Hz tone
  const a = sine(1000, -12, 2), b = sine(200, -12, 2), x = a.map((v, i) => v + b[i]);
  const r = D.spectralEdit({ sr, ch: [x] }, { a: sr * 0.5, b: sr * 1.5, f0: 900, f1: 1100, mode: 'remove' }).ch[0];
  const seg = r.subarray(sr * 0.8, sr * 1.2), ref = b.subarray(sr * 0.8, sr * 1.2);
  let e = 0; for (let i = 0; i < seg.length; i++) e = Math.max(e, Math.abs(seg[i] - ref[i]));
  ok(e < 0.02, 'spectral remove takes out the 1 kHz band', e.toFixed(4));
  let e2 = 0; for (let i = 0; i < sr * 0.3; i++) e2 = Math.max(e2, Math.abs(r[i] - x[i]));
  ok(e2 < 1e-4, 'audio outside the rectangle is untouched', e2.toExponential(2));
}
{ // noise reduction lowers hiss in a quiet passage
  const s = D.generate('noise', sr, 2, { db: -40, mono: true }); const tone = sine(440, -10, 2); const x = s.ch[0].map((v, i) => v + (i > sr ? tone[i] : 0));
  const prof = D.noiseProfile({ sr, ch: [x] }, 0, sr * 0.9);
  const y = D.denoise({ sr, ch: [x] }, { profile: prof, reduction: 18 }).ch[0];
  const rms = (z, a, b) => Math.sqrt(z.subarray(a, b).reduce((q, v) => q + v * v, 0) / (b - a));
  const before = 20 * Math.log10(rms(x, 4800, 40000)), after = 20 * Math.log10(rms(y, 4800, 40000));
  ok(after < before - 12, 'noise reduction lowers the noise floor', before.toFixed(1) + ' → ' + after.toFixed(1) + ' dB');
  ok(near(20 * Math.log10(rms(y, 60000, 90000)), 20 * Math.log10(rms(x, 60000, 90000)), 1), 'and keeps the tone level');
}
{ // dither to 16 bits: values on the 16-bit grid, noise near the expected level
  const x = sine(1000, -40, 1); const d = D.dither({ sr, ch: [x] }, 16, 'TPDF').ch[0];
  ok(d.every(v => Math.abs(v * 32768 - Math.round(v * 32768)) < 1e-6), '16-bit dither lands on the grid');
  let e = 0; for (let i = 0; i < x.length; i++) e += (d[i] - x[i]) ** 2; const ndb = 10 * Math.log10(e / x.length);
  ok(near(ndb, -96.3 - 4.77 + 3.0 + 1.76 - 1.76, 3), 'TPDF noise level', ndb.toFixed(1) + ' dBFS');
  const sh = D.dither({ sr, ch: [x] }, 16, 'TPDF + noise shaping').ch[0]; ok(sh.every(v => Math.abs(v * 32768 - Math.round(v * 32768)) < 1e-6), 'noise-shaped dither lands on the grid');
}
{ // hum removal: 50 Hz hum drops by >30 dB, 1 kHz tone stays
  const h = sine(50, -20, 2), t = sine(1000, -20, 2), x = h.map((v, i) => v + t[i]);
  const y = D.dehum({ sr, ch: [x] }, { freq: 50, harmonics: 4, q: 20 }).ch[0];
  let e = 0; for (let i = sr; i < sr * 2; i++) e += (y[i] - t[i]) ** 2; const res = 10 * Math.log10(e / sr);
  ok(res < -45, 'hum removed', res.toFixed(1) + ' dB residual');
}
{ // analysis numbers
  const x = sine(1000, -6, 2); const A = D.analyze({ sr, ch: [x, x.map(v => -v)] });
  ok(near(A.peakDb, -6, 0.01) && near(A.rmsDb, -9.01, 0.02) && near(A.correlation, -1, 1e-6), 'analysis peak / RMS / correlation', `${A.peakDb.toFixed(2)} / ${A.rmsDb.toFixed(2)} / ${A.correlation.toFixed(2)}`);
  const sil = D.findSilences({ sr, ch: [new Float32Array(sr * 3).map((_, i) => i > sr && i < sr * 2 ? 0 : 0.5)] }, -60, 0.5);
  ok(sil.length === 1 && near(sil[0].a / sr, 1, 0.02) && near(sil[0].b / sr, 2, 0.02), 'silence finder', JSON.stringify(sil.map(s => [(s.a / sr).toFixed(2), (s.b / sr).toFixed(2)])));
  const v = D.spectroView(x, sr, 0, x.length, 200, 64, 20); ok(v.length === 200 * 64 && Math.max(...v) > 200, 'spectrogram view');
}
console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
