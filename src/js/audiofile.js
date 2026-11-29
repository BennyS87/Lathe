// Lathe - audio file reading and writing. WAV (with cue markers and labels) and AIFF are read natively at
// their own sample rate and bit depth; MP3, FLAC, OGG and M4A are decoded by the browser at their own rate.
// Writes WAV (16 / 24 / 32-bit float, with markers), AIFF (16 / 24) and MP3 (lamejs).
(function () {
  const SP = window.Lathe;

  // ---------------- decoding ----------------
  const str4 = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  function deinterleave(dv, off, frames, nCh, bits, fmt, little) {
    const ch = []; for (let c = 0; c < nCh; c++) ch.push(new Float32Array(frames));
    const bps = bits / 8;
    for (let i = 0, o = off; i < frames; i++) for (let c = 0; c < nCh; c++, o += bps) {
      let v;
      if (fmt === 3) v = bits === 64 ? dv.getFloat64(o, little) : dv.getFloat32(o, little);
      else if (bits === 8) v = little ? (dv.getUint8(o) - 128) / 128 : dv.getInt8(o) / 128;
      else if (bits === 16) v = dv.getInt16(o, little) / 32768;
      else if (bits === 24) { const b0 = dv.getUint8(o), b1 = dv.getUint8(o + 1), b2 = dv.getUint8(o + 2); let n = little ? (b0 | (b1 << 8) | (b2 << 16)) : ((b0 << 16) | (b1 << 8) | b2); if (n & 0x800000) n -= 0x1000000; v = n / 8388608; }
      else v = dv.getInt32(o, little) / 2147483648;
      ch[c][i] = v;
    }
    return ch;
  }
  function parseWav(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (str4(dv, 0) !== 'RIFF' && str4(dv, 0) !== 'RF64') return null;
    if (str4(dv, 8) !== 'WAVE') return null;
    let o = 12, fmt = null, data = null; const cues = new Map(), labels = new Map(), lengths = new Map();
    while (o + 8 <= dv.byteLength) {
      const id = str4(dv, o); let size = dv.getUint32(o + 4, true);
      if (id === 'cue ' && o + 12 <= dv.byteLength) {
        const nc = dv.getUint32(o + 8, true);
        for (let k = 0; k < nc && o + 12 + k * 24 + 24 <= dv.byteLength; k++) { const b = o + 12 + k * 24; cues.set(dv.getUint32(b, true), dv.getUint32(b + 20, true)); }
      } else if (id === 'LIST' && size >= 4 && str4(dv, o + 8) === 'adtl') {
        let q = o + 12; const end = o + 8 + size;
        while (q + 8 <= end && q + 8 <= dv.byteLength) {
          const sid = str4(dv, q), ssz = dv.getUint32(q + 4, true);
          if (sid === 'labl' || sid === 'note') { const cid = dv.getUint32(q + 8, true); let t = ''; for (let i = q + 12; i < q + 8 + ssz && i < dv.byteLength; i++) { const c = dv.getUint8(i); if (!c) break; t += String.fromCharCode(c); } if (sid === 'labl') labels.set(cid, decodeURIComponent(escape(t))); }
          else if (sid === 'ltxt') lengths.set(dv.getUint32(q + 8, true), dv.getUint32(q + 12, true));
          q += 8 + ssz + (ssz & 1);
        }
      }
      if (id === 'fmt ') {
        let tag = dv.getUint16(o + 8, true);
        const nCh = dv.getUint16(o + 10, true), sr = dv.getUint32(o + 12, true), bits = dv.getUint16(o + 22, true);
        if (tag === 0xFFFE && size >= 40) tag = dv.getUint16(o + 32, true); // extensible: sub-format GUID
        fmt = { tag, nCh, sr, bits };
      } else if (id === 'data') { if (size === 0xFFFFFFFF || o + 8 + size > dv.byteLength) size = dv.byteLength - o - 8; data = { off: o + 8, size }; }
      o += 8 + size + (size & 1);
    }
    if (!fmt || !data || (fmt.tag !== 1 && fmt.tag !== 3)) return null;
    const frames = Math.floor(data.size / (fmt.nCh * fmt.bits / 8));
    const markers = [];
    for (const [cid, pos] of cues) {
      let name = labels.get(cid) || '', type = 'marker';
      const m = /^\[(CD|CD END|LOOP|REGION)\]\s*/.exec(name); if (m) { type = { 'CD': 'cd', 'CD END': 'cdend', 'LOOP': 'loop', 'REGION': 'region' }[m[1]]; name = name.slice(m[0].length); }
      const len = lengths.get(cid);
      if (len && type === 'marker') type = 'region';
      markers.push({ pos: Math.min(pos, frames), end: len ? Math.min(frames, pos + len) : null, type, name });
    }
    return { sr: fmt.sr, bits: fmt.bits, float: fmt.tag === 3, container: 'wav', markers, ch: deinterleave(dv, data.off, frames, fmt.nCh, fmt.bits, fmt.tag, true) };
  }
  // 80-bit IEEE extended float (AIFF sample rate)
  function ext80(dv, o) {
    const e = dv.getUint16(o) & 0x7fff, hi = dv.getUint32(o + 2), lo = dv.getUint32(o + 6);
    if (e === 0 && hi === 0 && lo === 0) return 0;
    return (hi * Math.pow(2, -31) + lo * Math.pow(2, -63)) * Math.pow(2, e - 16383);
  }
  function parseAiff(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (str4(dv, 0) !== 'FORM') return null;
    const form = str4(dv, 8); if (form !== 'AIFF' && form !== 'AIFC') return null;
    let o = 12, comm = null, ssnd = null;
    while (o + 8 <= dv.byteLength) {
      const id = str4(dv, o), size = dv.getUint32(o + 4);
      if (id === 'COMM') {
        comm = { nCh: dv.getUint16(o + 8), frames: dv.getUint32(o + 10), bits: dv.getUint16(o + 14), sr: ext80(dv, o + 16), comp: form === 'AIFC' ? str4(dv, o + 26) : 'NONE' };
      } else if (id === 'SSND') { const off = dv.getUint32(o + 8); ssnd = { off: o + 16 + off }; }
      o += 8 + size + (size & 1);
    }
    if (!comm || !ssnd) return null;
    const c = comm.comp.toLowerCase();
    let little = false, fmt = 1, bits = comm.bits;
    if (c === 'sowt') little = true;
    else if (c === 'fl32') { fmt = 3; bits = 32; } else if (c === 'fl64') { fmt = 3; bits = 64; }
    else if (c !== 'none' && c !== 'twos') throw new Error('Compressed AIFF-C (' + comm.comp + ') is not supported');
    const frames = Math.min(comm.frames, Math.floor((dv.byteLength - ssnd.off) / (comm.nCh * bits / 8)));
    return { sr: Math.round(comm.sr), bits, float: fmt === 3, container: 'aiff', markers: [], ch: deinterleave(dv, ssnd.off, frames, comm.nCh, bits, fmt, little) };
  }
  // the sample rate of compressed files, so they decode at their own rate rather than being resampled
  function guessRate(bytes, ext) {
    const b = bytes, n = b.length, s4 = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    try {
      if (s4(0) === 'fLaC') return (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
      if (s4(0) === 'OggS') {
        for (let i = 0; i < Math.min(n - 16, 4096); i++) {
          if (b[i] === 1 && s4(i + 1) === 'vorb' && b[i + 5] === 105 && b[i + 6] === 115) return b[i + 12] | (b[i + 13] << 8) | (b[i + 14] << 16) | (b[i + 15] << 24);
          if (s4(i) === 'Opus' && s4(i + 4) === 'Head') return 48000;
        }
      }
      for (let i = 0; i < Math.min(n - 24, 1 << 20); i++) if (b[i] === 0x6d && s4(i) === 'mdhd') { const v = b[i + 4], o = i + 8 + (v === 1 ? 16 : 8); const ts = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; if (ts >= 8000 && ts <= 384000) return ts; break; }
      let o = 0;
      if (s4(0).slice(0, 3) === 'ID3') o = 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | (b[9] & 127));
      for (let i = o; i < Math.min(n - 4, o + 65536); i++) if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0) {
        const ver = (b[i + 1] >> 3) & 3, idx = (b[i + 2] >> 2) & 3, layer = (b[i + 1] >> 1) & 3;
        if (ver === 1 || idx === 3 || layer === 0) continue;
        const base = [44100, 48000, 32000][idx];
        return ver === 3 ? base : ver === 2 ? base / 2 : base / 4;
      }
    } catch (e) { }
    return /m4a|aac|mp3/.test(ext || '') ? 44100 : 48000;
  }
  const decodeCtxs = {};
  async function decodeFile(name, bytes) {
    let r = null;
    try { r = parseWav(bytes) || parseAiff(bytes); } catch (e) { if (/AIFF-C/.test(e.message)) throw e; r = null; }
    if (!r) {
      const rate = guessRate(bytes, (name.split('.').pop() || '').toLowerCase());
      const ctx = decodeCtxs[rate] || (decodeCtxs[rate] = new OfflineAudioContext(2, 1, rate));
      const buf = await ctx.decodeAudioData(bytes.slice().buffer);
      const ch = []; for (let c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c).slice());
      r = { sr: buf.sampleRate, ch, bits: 24, container: (name.split('.').pop() || '').toLowerCase(), markers: [], compressed: true };
    }
    // Lathe works in mono and stereo; extra channels are folded down to stereo
    if (r.ch.length > 2) {
      const n = r.ch[0].length, L = new Float32Array(n), R = new Float32Array(n);
      r.ch.forEach((c, i) => { const t = i % 2 ? R : L; for (let j = 0; j < n; j++) t[j] += c[j] * 2 / r.ch.length; });
      r.ch = [L, R];
    }
    return r;
  }


  // ---------------- encoding ----------------
  const MARK_PREFIX = { cd: '[CD] ', cdend: '[CD END] ', loop: '[LOOP] ', region: '', marker: '' };
  function encodeWav(snd, bits, markers) {
    bits = bits || 24;
    const nCh = snd.ch.length, n = snd.ch[0].length, bps = bits / 8, float = bits === 32;
    const mk = (markers || []).filter(m => m.pos >= 0 && m.pos <= n);
    // marker chunks: cue + LIST/adtl (labl, ltxt for regions)
    const enc = new TextEncoder();
    const labels = mk.map(m => enc.encode((MARK_PREFIX[m.type] || '') + (m.name || '') + '\0'));
    let cueLen = mk.length ? 12 + mk.length * 24 : 0, listLen = 0;
    if (mk.length) { listLen = 12; mk.forEach((m, i) => { const l = 4 + labels[i].length; listLen += 8 + l + (l & 1); if (m.end != null && m.end > m.pos) listLen += 8 + 20; }); }
    const dataLen = n * nCh * bps;
    const total = 12 + 24 + 8 + dataLen + (dataLen & 1) + cueLen + listLen;
    const buf = new ArrayBuffer(total), dv = new DataView(buf), u8 = new Uint8Array(buf);
    const w = (o, s) => { for (let i = 0; i < 4; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, total - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, float ? 3 : 1, true); dv.setUint16(22, nCh, true);
    dv.setUint32(24, snd.sr, true); dv.setUint32(28, snd.sr * nCh * bps, true); dv.setUint16(32, nCh * bps, true); dv.setUint16(34, bits, true);
    w(36, 'data'); dv.setUint32(40, dataLen, true);
    let o = 44;
    const chs = snd.ch;
    if (float) { for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) { dv.setFloat32(o, chs[c][i], true); o += 4; } }
    else if (bits === 16) { for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) { const x = Math.max(-1, Math.min(1, chs[c][i])); dv.setInt16(o, Math.round(x < 0 ? x * 0x8000 : x * 0x7fff), true); o += 2; } }
    else { for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) { const x = Math.max(-1, Math.min(1, chs[c][i])); let q = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff); if (q < 0) q += 0x1000000; u8[o] = q & 255; u8[o + 1] = (q >> 8) & 255; u8[o + 2] = (q >> 16) & 255; o += 3; } }
    if (dataLen & 1) o++;
    if (mk.length) {
      w(o, 'cue '); dv.setUint32(o + 4, cueLen - 8, true); dv.setUint32(o + 8, mk.length, true); o += 12;
      mk.forEach((m, i) => { dv.setUint32(o, i + 1, true); dv.setUint32(o + 4, m.pos, true); w(o + 8, 'data'); dv.setUint32(o + 12, 0, true); dv.setUint32(o + 16, 0, true); dv.setUint32(o + 20, m.pos, true); o += 24; });
      w(o, 'LIST'); dv.setUint32(o + 4, listLen - 8, true); w(o + 8, 'adtl'); o += 12;
      mk.forEach((m, i) => {
        const l = 4 + labels[i].length;
        w(o, 'labl'); dv.setUint32(o + 4, l, true); dv.setUint32(o + 8, i + 1, true); u8.set(labels[i], o + 12); o += 8 + l + (l & 1);
        if (m.end != null && m.end > m.pos) { w(o, 'ltxt'); dv.setUint32(o + 4, 20, true); dv.setUint32(o + 8, i + 1, true); dv.setUint32(o + 12, m.end - m.pos, true); w(o + 16, 'rgn '); o += 28; }
      });
    }
    return u8;
  }
  function encodeAiff(snd, bits) {
    bits = bits === 16 ? 16 : 24;
    const nCh = snd.ch.length, n = snd.ch[0].length, bps = bits / 8, dataLen = n * nCh * bps;
    const total = 12 + 26 + 16 + dataLen + (dataLen & 1), buf = new ArrayBuffer(total), dv = new DataView(buf), u8 = new Uint8Array(buf);
    const w = (o, s) => { for (let i = 0; i < 4; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'FORM'); dv.setUint32(4, total - 8); w(8, 'AIFF');
    w(12, 'COMM'); dv.setUint32(16, 18); dv.setUint16(20, nCh); dv.setUint32(22, n); dv.setUint16(26, bits);
    // 80-bit extended sample rate
    let sr = snd.sr, e = 16383 + 31; while (sr < 2147483648) { sr *= 2; e--; }
    dv.setUint16(28, e); dv.setUint32(30, Math.floor(sr) >>> 0); dv.setUint32(34, 0);
    w(38, 'SSND'); dv.setUint32(42, dataLen + 8); dv.setUint32(46, 0); dv.setUint32(50, 0);
    let o = 54;
    for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) {
      const x = Math.max(-1, Math.min(1, snd.ch[c][i]));
      if (bits === 16) { dv.setInt16(o, Math.round(x < 0 ? x * 0x8000 : x * 0x7fff)); o += 2; }
      else { let q = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff); if (q < 0) q += 0x1000000; u8[o] = (q >> 16) & 255; u8[o + 1] = (q >> 8) & 255; u8[o + 2] = q & 255; o += 3; }
    }
    return u8;
  }
  async function encodeMp3(snd, kbps, onProgress) {
    if (!window.lamejs) throw new Error('MP3 encoder not loaded');
    let sr = snd.sr, L = snd.ch[0], R = snd.ch.length > 1 ? snd.ch[1] : L;
    const OK = [32000, 44100, 48000];
    if (!OK.includes(sr)) { const to = sr > 48000 ? 48000 : sr > 32000 ? 44100 : 32000; L = SP.DSP.resample(L, sr, to); R = snd.ch.length > 1 ? SP.DSP.resample(R, sr, to) : L; sr = to; }
    const enc = new lamejs.Mp3Encoder(2, sr, kbps || 320);
    const block = 1152, len = L.length, l16 = new Int16Array(block), r16 = new Int16Array(block), parts = [];
    let lastYield = performance.now();
    for (let i = 0; i < len; i += block) {
      const n = Math.min(block, len - i);
      for (let j = 0; j < n; j++) { const a = Math.max(-1, Math.min(1, L[i + j])), b = Math.max(-1, Math.min(1, R[i + j])); l16[j] = a < 0 ? a * 0x8000 : a * 0x7fff; r16[j] = b < 0 ? b * 0x8000 : b * 0x7fff; }
      const mp3 = enc.encodeBuffer(n === block ? l16 : l16.subarray(0, n), n === block ? r16 : r16.subarray(0, n));
      if (mp3.length) parts.push(new Uint8Array(mp3));
      if (performance.now() - lastYield > 30) { if (onProgress) onProgress(i / len); await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); }
    }
    const end = enc.flush(); if (end.length) parts.push(new Uint8Array(end));
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  // FORMATS: what Save As / Render can write
  const FORMATS = {
    'wav16': { label: 'WAV 16-bit', ext: 'wav', bits: 16 }, 'wav24': { label: 'WAV 24-bit', ext: 'wav', bits: 24 }, 'wav32': { label: 'WAV 32-bit float', ext: 'wav', bits: 32 },
    'aif16': { label: 'AIFF 16-bit', ext: 'aif', bits: 16 }, 'aif24': { label: 'AIFF 24-bit', ext: 'aif', bits: 24 },
    'mp3-320': { label: 'MP3 320 kbps', ext: 'mp3', bits: 16, kbps: 320 }, 'mp3-256': { label: 'MP3 256 kbps', ext: 'mp3', bits: 16, kbps: 256 }, 'mp3-192': { label: 'MP3 192 kbps', ext: 'mp3', bits: 16, kbps: 192 }
  };
  async function encode(snd, fmtKey, markers, onProgress) {
    const f = FORMATS[fmtKey] || FORMATS.wav24;
    if (f.ext === 'mp3') return encodeMp3(snd, f.kbps, onProgress);
    if (f.ext === 'aif') return encodeAiff(snd, f.bits);
    return encodeWav(snd, f.bits, markers);
  }
  const formatFor = (container, bits) => container === 'aiff' ? (bits === 16 ? 'aif16' : 'aif24') : container === 'wav' ? (bits === 16 ? 'wav16' : bits === 32 || bits === 64 ? 'wav32' : 'wav24') : 'wav24';

  // cue sheet for an album render
  function cueSheet(o) {
    const q = (s) => '"' + String(s || '').replace(/"/g, "'") + '"';
    const lines = [];
    if (o.performer) lines.push('PERFORMER ' + q(o.performer));
    lines.push('TITLE ' + q(o.title || 'Album'));
    lines.push('FILE ' + q(o.file) + ' WAVE');
    o.tracks.forEach((t, i) => {
      lines.push('  TRACK ' + String(i + 1).padStart(2, '0') + ' AUDIO');
      lines.push('    TITLE ' + q(t.title || 'Track ' + (i + 1)));
      if (t.performer) lines.push('    PERFORMER ' + q(t.performer));
      if (t.isrc) lines.push('    ISRC ' + t.isrc.replace(/[^A-Z0-9]/gi, '').toUpperCase());
      if (t.pregap > 0 && i > 0) lines.push('    INDEX 00 ' + SP.fmtCd(Math.max(0, t.start - t.pregap)));
      lines.push('    INDEX 01 ' + SP.fmtCd(t.start));
    });
    return lines.join('\r\n') + '\r\n';
  }

  SP.AudioFile = { decodeFile, encodeWav, encodeAiff, encodeMp3, encode, FORMATS, formatFor, cueSheet, parseWav, parseAiff, guessRate };
})();
