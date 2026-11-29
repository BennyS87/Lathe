// Lathe - the playback engine: one AudioContext running at the material's own sample rate, the Master Section
// (effect slots, master level, smart bypass), the reference track, the meter tap, and offline rendering
// of the same graph (files, selections and montages) with latency compensation.
(function () {
  const SP = window.Lathe, FX = SP.FX;
  const dbToGain = (db) => Math.pow(10, (db || 0) / 20);
  const stereo = (ctx, v) => FX.stereoGain(ctx, v);

  // ---------- effect chain that updates in place when only parameters change ----------
  class Chain {
    constructor(ctx, input, output) { this.ctx = ctx; this.input = input; this.output = output; this.nodes = []; this.sig = null; }
    set(effects, bpm) {
      const active = (effects || []).filter(f => f.on);
      const sig = active.map(f => f.id + ':' + f.type).join('|');
      if (sig === this.sig) { active.forEach((f, i) => this.nodes[i].update(f.p, bpm || 120)); return; }
      this.sig = sig;
      try { this.input.disconnect(); } catch (e) { }
      for (const n of this.nodes) { try { n.output.disconnect(); } catch (e) { } try { n.dispose && n.dispose(); } catch (e) { } }
      this.nodes = [];
      let prev = this.input;
      for (const f of active) { const node = FX.build(this.ctx, f, bpm || 120); prev.connect(node.input); prev = node.output; this.nodes.push(node); }
      prev.connect(this.output);
    }
    reduction() { return this.nodes.map(n => n.reduction ? n.reduction() : 0); }
  }

  // ---------- clip gain envelope (fades), shared by playback and rendering ----------
  function clipGainAt(clip, t) { // t seconds into the clip
    const fi = clip.fadeIn || { len: 0 }, fo = clip.fadeOut || { len: 0 };
    let gn = dbToGain(clip.gain || 0);
    if (fi.len > 0 && t < fi.len) gn *= SP.DSP.fadeShape(t / fi.len, fi.curve || 'Equal power');
    if (fo.len > 0 && t > clip.len - fo.len) gn *= SP.DSP.fadeShape((clip.len - t) / fo.len, fo.curve || 'Equal power');
    return gn;
  }
  function scheduleClipGain(param, clip, from, at) { // play the clip from `from` s (into the clip) at context time `at`
    const fi = (clip.fadeIn && clip.fadeIn.len) || 0, fo = (clip.fadeOut && clip.fadeOut.len) || 0, L = clip.len;
    param.cancelScheduledValues(0);
    param.value = clipGainAt(clip, from);
    const seg = (t0, t1) => { // sampled gain curve between clip times t0..t1
      if (t1 - t0 < 0.002) return;
      const n = Math.max(2, Math.min(1024, Math.round((t1 - t0) * 200)));
      const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = clipGainAt(clip, t0 + (t1 - t0) * i / (n - 1));
      try { param.setValueCurveAtTime(c, at + (t0 - from), t1 - t0); } catch (e) { console.warn('gain curve', e); }
    };
    if (fi + fo >= L || (fo > 0 && from >= L - fo)) { seg(from, L); return; }
    if (from < fi) seg(from, fi); else param.setValueAtTime(clipGainAt(clip, from), at);
    if (fo > 0) seg(Math.max(from, L - fo), L);
  }

  // builds the montage graph on ctx from montage time t0; returns {stoppers}
  function scheduleMontage(ctx, mon, dest, t0, at, bufferFor) {
    const nodes = [], soloed = mon.tracks.some(t => t.solo);
    const trackOut = {};
    for (const tr of mon.tracks) {
      const g = stereo(ctx, (tr.mute || (soloed && !tr.solo)) ? 0 : dbToGain(tr.gain));
      const pan = ctx.createStereoPanner(); pan.pan.value = tr.pan || 0;
      g.connect(pan).connect(dest); trackOut[tr.id] = g; nodes.push(g, pan);
    }
    for (const clip of mon.clips) {
      const doc = SP.app.docById(clip.src); if (!doc || clip.mute) continue;
      const end = clip.pos + clip.len; if (end <= t0) continue;
      const out = trackOut[clip.track]; if (!out) continue;
      const src = ctx.createBufferSource(); src.buffer = bufferFor(doc);
      const cg = stereo(ctx, 1);
      let tail = cg;
      if (clip.fx && clip.fx.some(f => f.on)) { const o = stereo(ctx); const ch = new Chain(ctx, cg, o); ch.set(clip.fx); tail = o; nodes.push(o); }
      src.connect(cg); tail.connect(out);
      const from = Math.max(0, t0 - clip.pos), when = at + Math.max(0, clip.pos - t0);
      scheduleClipGain(cg.gain, clip, from, when);
      const off = (clip.srcOffset || 0) + from, dur = clip.len - from;
      if (dur > 0.0005 && off < src.buffer.duration) { src.start(when, off, Math.min(dur, src.buffer.duration - off)); nodes.push(src); }
      nodes.push(cg);
    }
    return nodes;
  }
  const montageEnd = (mon) => mon.clips.reduce((m, c) => Math.max(m, c.pos + c.len), 0);

  class Engine {
    constructor() { this.ctx = null; this.playing = false; this.listeners = []; this.volume = 1; this.loop = false; this.srcNodes = []; this.refOn = false; this.ref = null; this.refMatchDb = 0; this.lastGr = []; }

    async init(sr) {
      if (this.ctx && (!sr || this.ctx.sampleRate === sr)) { if (this.ctx.state === 'suspended') await this.ctx.resume(); return; }
      if (this.ctx) { this.stop(true); try { await this.ctx.close(); } catch (e) { } }
      let ctx;
      try { ctx = new AudioContext({ latencyHint: 'playback', sampleRate: sr || undefined }); }
      catch (e) { ctx = new AudioContext({ latencyHint: 'playback' }); }
      this.ctx = ctx;
      await SP.Worklets.ensure(ctx);
      this.inBus = stereo(ctx); this.wet = stereo(ctx); this.dry = stereo(ctx, 0); this.post = stereo(ctx);
      this.chainOut = stereo(ctx);
      this.chain = new Chain(ctx, this.inBus, this.chainOut);
      this.chainOut.connect(this.wet).connect(this.post);
      this.inBus.connect(this.dry).connect(this.post);
      this.master = stereo(ctx); this.post.connect(this.master);
      this.refBus = stereo(ctx); this.refGain = stereo(ctx, 0); this.refBus.connect(this.refGain);
      this.mainGate = stereo(ctx, 1); this.master.connect(this.mainGate);
      this.out = stereo(ctx); this.mainGate.connect(this.out); this.refGain.connect(this.out);
      this.meter = new AudioWorkletNode(ctx, 'lathe-meter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit' });
      const sink = ctx.createGain(); sink.gain.value = 0;
      this.out.connect(this.meter).connect(sink).connect(ctx.destination);
      this.meter.port.onmessage = (e) => SP.Meters && SP.Meters.feed(e.data);
      this.split = ctx.createChannelSplitter(2); this.aL = ctx.createAnalyser(); this.aR = ctx.createAnalyser();
      this.aL.fftSize = this.aR.fftSize = 2048; this.out.connect(this.split); this.split.connect(this.aL, 0); this.split.connect(this.aR, 1);
      this.spec = ctx.createAnalyser(); this.spec.fftSize = 8192; this.spec.smoothingTimeConstant = 0.5; this.out.connect(this.spec);
      this.monitor = stereo(ctx, this.volume); this.out.connect(this.monitor).connect(ctx.destination);
      this.applyMaster(SP.app ? SP.app.master : null);
      this.emit();
    }
    get sampleRate() { return this.ctx ? this.ctx.sampleRate : 0; }

    // master section state -> live graph
    applyMaster(m) {
      if (!this.ctx || !m) return;
      const now = this.ctx.currentTime;
      this.chain.set(m.bypass ? [] : m.fx);
      const smart = m.smart && !m.bypass;
      this.wet.gain.setTargetAtTime(smart ? 0 : 1, now, 0.01);
      this.dry.gain.setTargetAtTime(smart ? dbToGain(m.smartDb || 0) : 0, now, 0.01);
      this.master.gain.setTargetAtTime(dbToGain(m.gain), now, 0.01);
    }
    setVolume(v) { this.volume = v; if (this.monitor) this.monitor.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
    reductions() { return this.chain ? this.chain.reduction() : []; }

    bufferFor(doc) {
      const ctx = this.ctx;
      if (doc._ab && doc._abV === doc.v && doc._abCtx === ctx) return doc._ab;
      const ab = ctx.createBuffer(doc.ch.length, Math.max(1, doc.length), doc.sr);
      doc.ch.forEach((c, i) => ab.copyToChannel(c, i));
      doc._ab = ab; doc._abV = doc.v; doc._abCtx = ctx;
      return ab;
    }

    /** play an audio document from `from` seconds, optionally to `to` */
    async playDoc(doc, from, to) {
      await this.init(doc.sr); this.stop(true);
      const ctx = this.ctx, ab = this.bufferFor(doc), dur = ab.duration;
      from = Math.max(0, Math.min(from || 0, Math.max(0, dur - 0.001)));
      const end = to != null && to > from + 0.003 ? Math.min(to, dur) : dur;
      const src = ctx.createBufferSource(); src.buffer = ab;
      const g = stereo(ctx, 0); const at = ctx.currentTime + 0.03;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(1, at + 0.003);
      src.connect(g).connect(this.inBus);
      const loopRange = this.loop ? (to != null ? [from, end] : [0, dur]) : null;
      if (loopRange) { src.loop = true; src.loopStart = loopRange[0]; src.loopEnd = loopRange[1]; src.start(at, from); }
      else src.start(at, from, end - from);
      this.srcNodes = [src, g]; this.mode = 'doc'; this.doc = doc; this.mon = null;
      this.t0 = at; this.from = from; this.end = end; this.loopRange = loopRange;
      src.onended = () => { if (this.srcNodes[0] === src) { this.playing = false; this.srcNodes = []; this.emit(); } };
      this.startRef(from);
      this.playing = true; this.emit();
    }
    async playMontage(mon, from) {
      await this.init(mon.sr); this.stop(true);
      const ctx = this.ctx, at = ctx.currentTime + 0.05, end = montageEnd(mon);
      from = Math.max(0, Math.min(from || 0, end));
      this.srcNodes = scheduleMontage(ctx, mon, this.inBus, from, at, (d) => this.bufferFor(d));
      this.mode = 'montage'; this.mon = mon; this.doc = null; this.t0 = at; this.from = from; this.end = end; this.loopRange = null;
      clearTimeout(this._endT); this._endT = setTimeout(() => { if (this.mon === mon && this.playing && this.position() >= end - 0.01) { this.stop(); } }, (end - from) * 1000 + 200);
      this._monTick = setInterval(() => { if (this.playing && this.mode === 'montage' && this.position() >= this.end) this.stop(); }, 100);
      this.startRef(from);
      this.playing = true; this.emit();
    }
    // the reference track plays in sync (wrapping around), heard instead of the main signal when refOn
    startRef(from) {
      if (!this.ref) return;
      const ab = this.bufferFor(this.ref), src = this.ctx.createBufferSource(); src.buffer = ab; src.loop = true;
      src.connect(this.refBus); src.start(this.t0, from % ab.duration);
      this.srcNodes.push(src); this.applyRef();
    }
    applyRef() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime, on = this.refOn && !!this.ref;
      this.mainGate.gain.setTargetAtTime(on ? 0 : 1, now, 0.008);
      this.refGain.gain.setTargetAtTime(on ? dbToGain(this.refMatchDb) : 0, now, 0.008);
    }
    stop(quiet) {
      clearInterval(this._monTick); clearTimeout(this._endT);
      if (this.srcNodes.length && this.ctx) {
        const t = this.ctx.currentTime;
        for (const n of this.srcNodes) { if (n.stop) { try { n.stop(t + 0.02); } catch (e) { } } }
        const nodes = this.srcNodes; setTimeout(() => nodes.forEach(n => { try { n.disconnect(); } catch (e) { } }), 120);
      }
      this.srcNodes = []; const was = this.playing; this.playing = false;
      if (!quiet && was) this.emit();
    }
    position() {
      if (!this.playing || !this.ctx) return null;
      let p = this.from + Math.max(0, this.ctx.currentTime - this.t0);
      if (this.loopRange) { const [a, b] = this.loopRange; if (p > b) p = a + ((p - a) % Math.max(0.001, b - a)); }
      return Math.min(p, this.end);
    }
    on(fn) { this.listeners.push(fn); }
    emit() { for (const f of this.listeners) f(this.playing); }

    // ---------- offline rendering ----------
    /** run snd through the master section (or a given chain) offline. opts: {fx, gain, tail, sr} */
    async renderChain(snd, opts) {
      const o = opts || {}, sr = snd.sr, fx = (o.fx || []).filter(f => f.on);
      const lat = fx.length ? await this.latency(fx, sr) : 0;
      const tail = Math.round((o.tail || 0) * sr);
      const n = snd.ch[0].length, len = n + tail + lat;
      const ctx = new OfflineAudioContext(2, Math.max(1, len), sr);
      await SP.Worklets.ensure(ctx);
      const ab = ctx.createBuffer(snd.ch.length, Math.max(1, n), sr); snd.ch.forEach((c, i) => ab.copyToChannel(c, i));
      const src = ctx.createBufferSource(); src.buffer = ab;
      const input = stereo(ctx), out = stereo(ctx, dbToGain(o.gain));
      src.connect(input); out.connect(ctx.destination);
      new Chain(ctx, input, out).set(fx, o.bpm);
      src.start(0);
      const res = await ctx.startRendering();
      const chs = [res.getChannelData(0).slice(lat, lat + n + tail), res.getChannelData(1).slice(lat, lat + n + tail)];
      if (snd.ch.length === 1 && o.keepMono) { const m = new Float32Array(chs[0].length); for (let i = 0; i < m.length; i++) m[i] = (chs[0][i] + chs[1][i]) * 0.5; return { sr, ch: [m] }; }
      return { sr, ch: chs };
    }
    /** latency of an effect list in samples, found with a quiet impulse (compressors and the limiter delay the signal) */
    async latency(fx, sr) {
      const key = sr + '|' + fx.map(f => f.type + JSON.stringify(f.p)).join('|');
      this._lat = this._lat || new Map();
      if (this._lat.has(key)) return this._lat.get(key);
      const len = Math.round(sr * 0.25), ctx = new OfflineAudioContext(2, len, sr);
      await SP.Worklets.ensure(ctx);
      const ab = ctx.createBuffer(2, len, sr); ab.getChannelData(0)[0] = 1e-3; ab.getChannelData(1)[0] = 1e-3;
      const src = ctx.createBufferSource(); src.buffer = ab;
      const input = stereo(ctx), out = stereo(ctx); src.connect(input); out.connect(ctx.destination);
      // time-based effects would hide the delay, so only the effects that can add latency are measured
      new Chain(ctx, input, out).set(fx.filter(f => ['comp', 'mbcomp', 'limiter', 'deesser'].includes(f.type)).map(f => Object.assign({}, f, { p: Object.assign({}, f.p, f.type === 'limiter' ? { drive: 0, ceiling: 0 } : {}) })));
      src.start(0);
      const r = await ctx.startRendering(), y = r.getChannelData(0);
      let best = 0, at = 0; for (let i = 0; i < Math.min(y.length, sr * 0.1); i++) { const v = Math.abs(y[i]); if (v > best * 1.0001) { best = v; at = i; } }
      if (best < 1e-6) at = 0;
      this._lat.set(key, at); if (this._lat.size > 200) this._lat.clear();
      return at;
    }
    /** render a montage (all tracks, clip effects) to {sr, ch}, before the master section */
    async renderMontageRaw(mon, a, b) {
      const sr = mon.sr, end = b != null ? b : montageEnd(mon), start = a || 0;
      const len = Math.max(1, Math.round((end - start) * sr));
      const ctx = new OfflineAudioContext(2, len, sr);
      await SP.Worklets.ensure(ctx);
      const cache = new Map();
      const bf = (doc) => { if (cache.has(doc.id)) return cache.get(doc.id); const ab = ctx.createBuffer(doc.ch.length, Math.max(1, doc.length), doc.sr); doc.ch.forEach((c, i) => ab.copyToChannel(c, i)); cache.set(doc.id, ab); return ab; };
      const bus = stereo(ctx); bus.connect(ctx.destination);
      scheduleMontage(ctx, mon, bus, start, 0, bf);
      const res = await ctx.startRendering();
      return { sr, ch: [res.getChannelData(0).slice(), res.getChannelData(1).slice()] };
    }
  }

  SP.Engine = Engine; SP.Chain = Chain; SP.montageEnd = montageEnd; SP.clipGainAt = clipGainAt;
})();
