// Lathe - runs the DSP in background workers built from the same source as the window copy
// (the page's CSP allows worker-src blob:). One worker does the heavy processes, a second one draws spectrograms.
(function () {
  const SP = window.Lathe;
  const D = {};
  for (const m of window.LatheDSPModules) m(D);
  SP.DSP = D;

  const WORKER_SRC = 'const D = {};\n' + window.LatheDSPModules.map(f => '(' + f.toString() + ')(D);').join('\n') + `
const transfers = (res) => { const t = []; const walk = (v) => { if (!v) return; if (ArrayBuffer.isView(v)) { if (!t.includes(v.buffer)) t.push(v.buffer); } else if (Array.isArray(v)) v.forEach(walk); else if (typeof v === 'object') Object.values(v).forEach(walk); }; walk(res); return t; };
self.onmessage = (e) => {
  const m = e.data;
  try {
    let last = 0;
    const res = D.ops[m.op](m.args, (p) => { const now = Date.now(); if (now - last > 80) { last = now; self.postMessage({ id: m.id, progress: p }); } });
    self.postMessage({ id: m.id, ok: true, res }, transfers(res));
  } catch (err) { self.postMessage({ id: m.id, ok: false, error: String(err && err.message || err) }); }
};`;

  let nextId = 1;
  const pending = new Map();
  const workers = {};
  function makeWorker() {
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      const w = new Worker(url);
      w.onmessage = (e) => {
        const m = e.data, p = pending.get(m.id); if (!p) return;
        if (m.progress != null) { p.onProgress && p.onProgress(m.progress); return; }
        pending.delete(m.id);
        if (m.ok) p.resolve(m.res); else p.reject(new Error(m.error));
      };
      w.onerror = (e) => { for (const [id, p] of pending) if (p.worker === w) { pending.delete(id); p.reject(new Error(e.message || 'Worker error')); } };
      return w;
    } catch (e) { console.warn('Worker unavailable, running on the main thread', e); return null; }
  }
  const sndCopy = (s) => ({ sr: s.sr, ch: s.ch.map(c => c.slice()) });
  /** run D.ops[op](args). Any {sr, ch} in args.snd is copied first (the copy is transferred). */
  function run(op, args, onProgress, lane) {
    lane = lane || 'main';
    const w = workers[lane] || (workers[lane] = makeWorker());
    const a = Object.assign({}, args); if (a.snd) a.snd = sndCopy(a.snd);
    if (!w) return new Promise((resolve, reject) => setTimeout(() => { try { resolve(D.ops[op](a, onProgress)); } catch (e) { reject(e); } }, 10));
    const id = nextId++;
    const t = []; if (a.snd) a.snd.ch.forEach(c => t.push(c.buffer)); if (a.x) { a.x = a.x.slice(); t.push(a.x.buffer); }
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject, onProgress, worker: w }); w.postMessage({ id, op, args: a }, t); });
  }
  function cancel(lane) {
    const w = workers[lane || 'main']; if (!w) return;
    w.terminate(); workers[lane || 'main'] = null;
    for (const [id, p] of pending) if (p.worker === w) { pending.delete(id); p.reject(new Error('Cancelled')); }
  }
  SP.Jobs = { run, cancel };
})();
