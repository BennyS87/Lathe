// Lathe - the Master Section panel: effect slots, presets, bypass and loudness-matched smart bypass,
// master level, dither on render, and gain-reduction readouts.
(function () {
  const SP = window.Lathe, el = SP.el, FX = SP.FX;
  const mk = (type, p, extra) => Object.assign(FX.create(type), { p: Object.assign(FX.defaults(type), p || {}) }, extra || {});
  const FACTORY = {
    'Empty': () => [],
    'Streaming master': () => [
      mk('eq', { f1: 28, f2: 90, g2: 0.8, f5: 11000, g5: 1.2 }),
      mk('comp', { threshold: -16, ratio: 1.8, knee: 10, attack: 0.02, release: 0.22, makeup: 1 }),
      mk('limiter', { drive: 4, ceiling: -1, release: 0.08 })],
    'Loud master': () => [
      mk('eq', { f1: 30, f2: 80, g2: 1.5, f5: 10000, g5: 2 }),
      mk('mbcomp', { t1: -20, r1: 2.5, g1: 1, t2: -20, r2: 2, g2: 0.5, t3: -22, r3: 2.2, g3: 1 }),
      mk('sat', { type: 'Tape', drive: 6, colour: 0, output: -2, mix: 0.35 }),
      mk('limiter', { drive: 8, ceiling: -0.8, release: 0.05 })],
    'Gentle glue': () => [
      mk('comp', { threshold: -20, ratio: 1.5, knee: 12, attack: 0.03, release: 0.3, makeup: 1.5 }),
      mk('limiter', { drive: 1.5, ceiling: -1, release: 0.12 })],
    'Vinyl prep': () => [
      mk('eq', { f1: 25, f6: 18000 }),
      mk('imager', { width: 1, mono: 150 }),
      mk('deesser', { freq: 7000, threshold: -28, ratio: 4 }),
      mk('limiter', { drive: 0, ceiling: -1.5, release: 0.15 })],
    'Podcast voice': () => [
      mk('eq', { f1: 80, f3: 250, g3: -2, q3: 1.2, f4: 3200, g4: 2.5, q4: 0.9 }),
      mk('deesser', { freq: 6500, threshold: -30, ratio: 6 }),
      mk('comp', { threshold: -24, ratio: 3, knee: 8, attack: 0.008, release: 0.15, makeup: 4 }),
      mk('limiter', { drive: 5, ceiling: -1, release: 0.06 })]
  };
  const userPresets = () => { try { return JSON.parse(localStorage.getItem('lathe.presets') || '{}'); } catch (e) { return {}; } };

  const MS = { FACTORY };
  MS.defaultState = () => ({ fx: [], gain: 0, bypass: false, smart: false, smartDb: 0, smartFor: null, dither: 'TPDF + noise shaping', preset: 'Empty' });
  MS.load = () => { try { const s = JSON.parse(localStorage.getItem('lathe.master') || 'null'); if (s && Array.isArray(s.fx)) return Object.assign(MS.defaultState(), s, { smart: false }); } catch (e) { } return MS.defaultState(); };
  MS.save = (m) => { try { localStorage.setItem('lathe.master', JSON.stringify(m)); } catch (e) { } };

  let host = null, slots = null;
  const hooks = {
    commit: (label) => { const m = SP.app.master; m.smartFor = null; if (m.smart) { m.smart = false; MS.refreshHead(); } SP.app.masterChanged(label); },
    touch: () => SP.app.masterChanged(null)
  };
  MS.build = function (h) {
    host = h; host.innerHTML = '';
    const head = el('div', 'ms-head');
    head.innerHTML = `<div class="ms-title"><b>Master Section</b><span class="ms-sub">plays and renders</span></div>
      <div class="ms-row"><select class="preset" title="Presets"></select><button class="small savep" title="Save the chain as a preset">Save</button><button class="small ghost delp" title="Delete this preset">✕</button></div>
      <div class="ms-row"><button class="small toggle byp" title="Bypass the effect slots">Bypass</button><button class="small toggle smart" title="Loudness-matched bypass: hear the unprocessed file at the same loudness as the processed one (B)">Smart bypass</button><span class="smartinfo mono"></span></div>`;
    slots = el('div', 'ms-slots');
    const add = el('div', 'ms-add');
    const sel = el('select'); sel.innerHTML = '<option value="">+ Add effect…</option>' + FX.MASTER_ORDER.map(t => `<option value="${t}">${FX.TYPES[t].name}</option>`).join('');
    sel.onchange = () => { if (!sel.value) return; const m = SP.app.master; m.fx.push(FX.create(sel.value)); sel.value = ''; hooks.commit('Add effect'); MS.renderSlots(); };
    add.appendChild(sel);
    const lvl = el('div', 'ms-level');
    lvl.innerHTML = `<label>Master level</label><input type="range" class="mgain" min="-24" max="12" step="0.1"><b class="mono mval">0.0 dB</b>`;
    const out = el('div', 'ms-out');
    out.innerHTML = `<div class="field"><label>Dither when rendering to 16 / 24 bit</label><select class="dither">${SP.DSP.DITHERS.map(d => `<option>${d}</option>`).join('')}</select></div>
      <div class="ms-row"><button class="accent render" title="Render through the Master Section (⌘R)">Render…</button><button class="apply" title="Process the open file (or its selection) through the Master Section, as an undoable edit">Apply to file</button></div>`;
    host.append(head, slots, add, lvl, out);
    const q = (s) => host.querySelector(s);
    q('.preset').onchange = () => MS.loadPreset(q('.preset').value);
    q('.savep').onclick = async () => {
      const name = await SP.Dialogs.prompt('Save preset', 'Preset name', SP.app.master.preset && !FACTORY[SP.app.master.preset] ? SP.app.master.preset : 'My master');
      if (!name) return; const u = userPresets(); u[name] = SP.deepCopy(SP.app.master.fx); localStorage.setItem('lathe.presets', JSON.stringify(u)); SP.app.master.preset = name; MS.refreshHead(); SP.app.status('Preset “' + name + '” saved');
    };
    q('.delp').onclick = () => { const n = SP.app.master.preset, u = userPresets(); if (!u[n]) { SP.app.status('Factory presets cannot be deleted'); return; } delete u[n]; localStorage.setItem('lathe.presets', JSON.stringify(u)); SP.app.master.preset = 'Empty'; MS.refreshHead(); };
    q('.byp').onclick = () => { const m = SP.app.master; m.bypass = !m.bypass; if (m.bypass) m.smart = false; SP.app.masterChanged('Bypass'); MS.refreshHead(); };
    q('.smart').onclick = () => MS.toggleSmart();
    const g = q('.mgain');
    g.oninput = () => { SP.app.master.gain = parseFloat(g.value); q('.mval').textContent = SP.fmtDb(SP.app.master.gain) + ' dB'; SP.app.masterChanged(null); };
    g.onchange = () => hooks.commit('Master level');
    g.ondblclick = () => { g.value = 0; g.oninput(); g.onchange(); };
    q('.dither').onchange = () => { SP.app.master.dither = q('.dither').value; MS.save(SP.app.master); };
    q('.render').onclick = () => SP.app.command('render');
    q('.apply').onclick = () => SP.app.command('proc:master');
    MS.refreshHead(); MS.renderSlots();
  };
  MS.refreshHead = function () {
    if (!host) return;
    const m = SP.app.master, q = (s) => host.querySelector(s), ps = q('.preset'), u = userPresets();
    ps.innerHTML = '<optgroup label="Factory">' + Object.keys(FACTORY).map(n => `<option>${SP.escape(n)}</option>`).join('') + '</optgroup>' + (Object.keys(u).length ? '<optgroup label="Yours">' + Object.keys(u).map(n => `<option>${SP.escape(n)}</option>`).join('') + '</optgroup>' : '');
    if (![...ps.options].some(o => o.value === m.preset)) { const o = el('option', '', SP.escape(m.preset || 'Custom')); ps.appendChild(o); }
    ps.value = m.preset || 'Custom';
    q('.byp').classList.toggle('on', !!m.bypass); q('.smart').classList.toggle('on', !!m.smart);
    q('.smartinfo').textContent = m.smart ? 'matched ' + SP.fmtDb(m.smartDb) + ' dB' : '';
    q('.mgain').value = m.gain; q('.mval').textContent = SP.fmtDb(m.gain) + ' dB';
    q('.dither').value = m.dither;
    host.classList.toggle('bypassed', !!m.bypass || !!m.smart);
  };
  MS.renderSlots = function () {
    if (!slots) return;
    const m = SP.app.master; slots.innerHTML = '';
    if (!m.fx.length) slots.appendChild(el('div', 'empty', 'No effects yet. Pick a preset or add effects; they play live and are rendered exactly as you hear them.'));
    m.fx.forEach((f, i) => slots.appendChild(SP.FxUI.fxCard(m.fx, f, i, MS.renderSlots, hooks)));
  };
  MS.loadPreset = function (name) {
    const m = SP.app.master, u = userPresets();
    const list = FACTORY[name] ? FACTORY[name]() : u[name] ? SP.deepCopy(u[name]).map(f => Object.assign(f, { id: SP.uid('fx') })) : null;
    if (!list) return;
    m.fx = list; m.preset = name; hooks.commit('Preset'); MS.renderSlots(); MS.refreshHead();
  };
  // gain reduction readouts in the card headers
  MS.tick = function () {
    if (!host || !SP.app.engine.chain) return;
    const act = SP.app.master.bypass ? [] : SP.app.master.fx.filter(f => f.on), red = SP.app.engine.reductions();
    for (const sp of host.querySelectorAll('.gr')) sp.textContent = '';
    act.forEach((f, i) => { const r = red[i]; if (r != null && r < -0.05) { const sp = host.querySelector(`.gr[data-fx="${f.id}"]`); if (sp) sp.textContent = 'GR ' + r.toFixed(1); } });
  };
  // smart bypass: measure the loudness difference the master section makes on ~30 s of the current material
  MS.toggleSmart = async function () {
    const m = SP.app.master, app = SP.app;
    if (m.smart) { m.smart = false; app.masterChanged('Smart bypass'); MS.refreshHead(); return; }
    if (m.bypass) { m.bypass = false; }
    const src = app.activeKey();
    if (m.smartFor !== src) {
      const snd = await app.materialForMeasure(30);
      if (!snd) { app.status('Open a file or montage first'); return; }
      app.busy('Matching loudness…');
      try {
        const fx = m.fx.filter(f => f.on);
        const wet = await app.engine.renderChain(snd, { fx, gain: 0 }); // the master level applies to both paths
        const a = SP.DSP.loudness(snd).integrated, b = SP.DSP.loudness(wet).integrated;
        m.smartDb = isFinite(a) && isFinite(b) ? b - a : 0; m.smartFor = src;
      } finally { app.busy(null); }
    }
    m.smart = true; app.masterChanged('Smart bypass'); MS.refreshHead();
    app.status('Smart bypass: unprocessed, raised by ' + SP.fmtDb(m.smartDb) + ' dB to match the processed loudness. Press B to compare.');
  };
  SP.Master = MS;
})();
