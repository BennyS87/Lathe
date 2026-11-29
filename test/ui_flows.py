# Drives the main flows in headless Chrome: editing, processes, master section (live and rendered),
# smart bypass, spectral editing, error correction, analysis, markers, file round trips, montage, recording.
import asyncio, json
from playwright.async_api import async_playwright
URL = 'file:///home/claude/Lathe/src/index.html'
async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        pg = await br.new_page(viewport={'width': 1560, 'height': 980}, accept_downloads=True)
        errs = []
        pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type in ('error',) else None)
        await pg.goto(URL); await pg.wait_for_timeout(400)
        out = {}
        E = lambda s: asyncio.wait_for(pg.evaluate(s), 40)
        async def ok_dialog(setup=None):
            await pg.wait_for_selector('.modal-back', timeout=5000)
            if setup: await setup()
            await pg.click('.modal-foot button.accent')
        async def idle():
            for _ in range(600):
                if not await E("document.querySelector('#busy').classList.contains('on')"): break
                await asyncio.sleep(0.05)
            await asyncio.sleep(0.1)
        async def wait_js(expr, t=20):
            for _ in range(int(t / 0.1)):
                if await E(expr): return True
                await asyncio.sleep(0.1)
            raise Exception('timed out waiting for ' + expr)
        await pg.click('#welcomeDemo'); await wait_js('!!__lathe.activeDoc()')
        print(">", 'demo', flush=True); out['demo'] = await E("(() => { const d = __lathe.activeDoc(); return [d.name, d.sr, d.channels, +d.duration.toFixed(2)]; })()")
        # --- editing: select 1..2 s, copy, paste at 0, undo, redo, delete, crop
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 48000, b: 96000, ch: null}; })()")
        await E("void __lathe.command('copy')")
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = null; d.view.cursor = 0; __lathe.command('paste'); })()")
        l1 = await E("__lathe.activeDoc().length")
        await E("void __lathe.command('undo')"); l2 = await E("__lathe.activeDoc().length")
        await E("void __lathe.command('redo')"); l3 = await E("__lathe.activeDoc().length")
        await E("void __lathe.command('undo')")
        print(">", 'paste_undo_redo', flush=True); out['paste_undo_redo'] = [l1 - 34*48000, l2 - 34*48000, l3 - 34*48000]
        # markers move with edits
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 0, b: 48000, ch: null}; __lathe.command('delete'); })()")
        print(">", 'marker_after_delete', flush=True); out['marker_after_delete'] = await E("__lathe.activeDoc().markers.map(m => m.pos)")
        await E("void __lathe.command('undo')")
        # one-channel silence
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 96000, b: 144000, ch: 1}; __lathe.command('silence'); })()")
        print(">", 'one_channel_silence', flush=True); out['one_channel_silence'] = await E("(() => { const d = __lathe.activeDoc(); let l = 0, r = 0; for (let i = 96000; i < 144000; i++) { l = Math.max(l, Math.abs(d.ch[0][i])); r = Math.max(r, Math.abs(d.ch[1][i])); } return [l > 0.01, r === 0]; })()")
        await E("void __lathe.command('undo')")
        # --- process via dialog: gain +3 dB on a selection
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 48000*2, b: 48000*3, ch: null}; })()")
        before = await E("Math.max(...Array.from(__lathe.activeDoc().ch[0].subarray(96000, 144000), Math.abs))")
        await E("void __lathe.command('proc:gain')"); await ok_dialog(); await idle()
        after = await E("Math.max(...Array.from(__lathe.activeDoc().ch[0].subarray(96000, 144000), Math.abs))")
        print(">", 'gain_3db', flush=True); out['gain_3db'] = round(20 * __import__('math').log10(after / before), 2)
        await E("void __lathe.command('undo')")
        # normalize, loudness normalize, time stretch, pitch, resample, dc, reverse, fades
        await E("__lathe.activeDoc().view.sel = null")
        await E("void __lathe.command('proc:loudness')"); await ok_dialog(); await idle()
        print(">", 'loudness_norm', flush=True); out['loudness_norm'] = await E("SP_L = window.Lathe.DSP.loudness(__lathe.activeDoc().snd()); [+SP_L.integrated.toFixed(2), +(window.Lathe.DSP.gainToDb(Math.max(...__lathe.activeDoc().ch.map(x => window.Lathe.DSP.truePeak(x).peak)))).toFixed(2)]")
        await E("void __lathe.command('undo')")
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 0, b: 48000*4, ch: null}; })()")
        await E("void __lathe.command('proc:stretch')"); await ok_dialog(); await idle()
        print(">", 'stretch_len', flush=True); out['stretch_len'] = await E("+((__lathe.activeDoc().length - 34*48000) / 48000).toFixed(3)")
        await E("void __lathe.command('undo')")
        await E("__lathe.activeDoc().view.sel = null")
        await E("void __lathe.command('proc:resample')"); await ok_dialog(); await idle()
        print(">", 'resample', flush=True); out['resample'] = await E("[__lathe.activeDoc().sr, __lathe.activeDoc().length, __lathe.activeDoc().markers.map(m => m.pos)]")
        await E("void __lathe.command('undo')")
        print(">", 'after_undo_sr', flush=True); out['after_undo_sr'] = await E("[__lathe.activeDoc().sr, __lathe.activeDoc().length]")
        # --- master section: preset, play, meters
        await E("Lathe.Master.loadPreset('Streaming master')")
        print(">", 'master_chain', flush=True); out['master_chain'] = await E("__lathe.master.fx.map(f => f.type)")
        await E("(() => { const d = __lathe.activeDoc(); d.view.sel = null; d.view.cursor = 48000 * 4; })()")
        await pg.keyboard.press('Space'); await pg.wait_for_timeout(2500)
        print(">", 'playing', flush=True); out['playing'] = await E("[__lathe.engine.playing, +(__lathe.engine.position() || 0).toFixed(1), Lathe.Meters.blocks.length, +Lathe.Meters.shortTerm().toFixed(1), __lathe.engine.sampleRate]")
        print(">", 'gr', flush=True); out['gr'] = await E("__lathe.engine.reductions().map(r => +r.toFixed(1))")
        await pg.screenshot(path='/tmp/l_playing.png')
        await pg.keyboard.press('Space'); await pg.wait_for_timeout(200)
        print(">", 'stopped', flush=True); out['stopped'] = await E("__lathe.engine.playing")
        # smart bypass
        await E("void __lathe.command('smart-bypass')"); await idle()
        print(">", 'smart', flush=True); out['smart'] = await E("[__lathe.master.smart, +__lathe.master.smartDb.toFixed(2)]")
        await E("void __lathe.command('smart-bypass')")
        # render to a new tab through the master section
        await E("void __lathe.command('render')")
        async def set_tab(): await pg.select_option('.modal select >> nth=-1', 'tab')
        await ok_dialog(set_tab); await idle()
        print(">", 'rendered', flush=True); out['rendered'] = await E("(() => { const d = __lathe.activeDoc(); const L = Lathe.DSP.loudness(d.snd()); return [d.name, +d.duration.toFixed(3), +L.integrated.toFixed(2), +Lathe.DSP.gainToDb(Math.max(...d.ch.map(x => Lathe.DSP.truePeak(x).peak))).toFixed(2), d.markers.length]; })()")
        # latency compensation: the rendered file lines up with the source (compare onset of the first kick)
        print(">", 'render_alignment', flush=True); out['render_alignment'] = await E("(async () => { const a = __lathe.docs[0]; const mk = (t, p) => Object.assign(Lathe.FX.create(t), {p: Object.assign(Lathe.FX.defaults(t), p || {})}); const r = await __lathe.engine.renderChain(a.snd(), {fx: [mk('comp', {threshold: -20, ratio: 3}), mk('limiter', {drive: 6})]}); const x = a.ch[0], y = r.ch[0], o = 48000 * 6, n = 48000; let best = 0, bl = 0; for (let lag = -600; lag <= 600; lag++) { let s = 0; for (let i = 0; i < n; i += 2) s += x[o + i] * y[o + i + lag]; if (s > best) { best = s; bl = lag; } } return [bl, r.ch[0].length === a.length]; })()")
        print(">", 'limiter_tp', flush=True); out['limiter_tp'] = await E("(async () => { const d = __lathe.docs[0]; const fx = [Object.assign(Lathe.FX.create('limiter'), {p: Object.assign(Lathe.FX.defaults('limiter'), {drive: 14, ceiling: -1})})]; const r = await __lathe.engine.renderChain(d.snd(), {fx}); const tp = Lathe.DSP.gainToDb(Math.max(...r.ch.map(x => Lathe.DSP.truePeak(x).peak))); const sp = Lathe.DSP.gainToDb(Math.max(...r.ch.map(x => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)))); return [+tp.toFixed(2), +sp.toFixed(2), +Lathe.DSP.loudness(r).integrated.toFixed(1)]; })()")
        print(">", 'mb_flat', flush=True); out['mb_flat'] = await E("""(async () => { const sr = 48000, mk = (t, p) => Object.assign(Lathe.FX.create(t), {p: Object.assign(Lathe.FX.defaults(t), p || {})}); const noise = Lathe.DSP.generate('noise', sr, 3, {db: -40}); const res = {};
          for (const [nm, f] of [['mbcomp', mk('mbcomp')], ['deesser', mk('deesser')], ['comp', mk('comp', {threshold: -18, ratio: 4})]]) { const r = await __lathe.engine.renderChain(noise, {fx: [f]}); const N = 4096, bands = [60, 400, 3000, 10000]; const acc = bands.map(() => [0, 0]);
            for (let o = sr; o + N < sr * 3; o += N) { const a = [noise.ch[0], r.ch[0]].map(x => { const re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < N; i++) re[i] = x[o + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); Lathe.DSP.fft(re, im); return [re, im]; }); bands.forEach((fq, bi) => { const k0 = Math.round(fq * 0.9 / sr * N), k1 = Math.round(fq * 1.1 / sr * N); for (let k = k0; k <= k1; k++) { acc[bi][0] += a[0][0][k] ** 2 + a[0][1][k] ** 2; acc[bi][1] += a[1][0][k] ** 2 + a[1][1][k] ** 2; } }); }
            res[nm] = acc.map(([x, y]) => +(10 * Math.log10(y / x)).toFixed(2)); }
          return res; })()""")
        print(">", 'imager_mono', flush=True); out['imager_mono'] = await E("(async () => { const sr = 48000, n = sr, L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i++) { L[i] = Math.sin(i * 0.01) * 0.5; R[i] = Math.sin(i * 0.013) * 0.5; } const fx = [Object.assign(Lathe.FX.create('imager'), {p: Object.assign(Lathe.FX.defaults('imager'), {width: 0})})]; const r = await __lathe.engine.renderChain({sr, ch: [L, R]}, {fx}); let d = 0; for (let i = 1000; i < n; i++) d = Math.max(d, Math.abs(r.ch[0][i] - r.ch[1][i])); return +d.toExponential(1); })()")
        # loudness report and analysis
        await E("__lathe.activate({kind: 'audio', id: __lathe.docs[0].id})")
        await E("void __lathe.command('loudness-report')"); await idle(); await pg.wait_for_selector('.modal .cmp')
        print(">", 'report', flush=True); out['report'] = await E("[...document.querySelectorAll('.modal .cmp td b')].map(b => b.textContent)")
        await pg.screenshot(path='/tmp/l_report.png'); await pg.click('.modal-foot button.accent')
        await E("void __lathe.command('analysis')"); await idle(); await pg.wait_for_selector('.modal .an-table')
        print(">", 'analysis', flush=True); out['analysis'] = await E("[...document.querySelectorAll('.modal .an-top b')].map(b => b.textContent)")
        await pg.screenshot(path='/tmp/l_analysis.png'); await pg.click('.modal-foot button.accent')
        # error correction: the demo has two clicks
        await E("void __lathe.command('detect-errors')"); await idle()
        print(">", 'errors', flush=True); out['errors'] = await E("__lathe.errors.map(e => [e.type, e.ch, +(e.a / 48000).toFixed(3)])")
        await pg.screenshot(path='/tmp/l_errors.png')
        await E("__lathe.repairErrors(__lathe.activeDoc(), __lathe.errors.filter(e => e.type === 'click'))"); await idle()
        await E("__lathe.detectErrors(__lathe.activeDoc(), {})"); await idle()
        print(">", 'errors_after', flush=True); out['errors_after'] = await E("__lathe.errors.filter(e => e.type === 'click').length")
        # spectral editing
        await E("void __lathe.command('view:both')")
        await E("(() => { const d = __lathe.activeDoc(); d.view.spec = {a: 48000*5, b: 48000*6, f0: 2000, f1: 8000}; __lathe.updateTopbar(); __lathe.waveView.draw(); })()")
        await pg.wait_for_timeout(700); await pg.screenshot(path='/tmp/l_spec.png')
        u0 = await E("__lathe.activeDoc().undoStack.length")
        await pg.click('#specBar button:has-text("Remove")'); await idle()
        print(">", 'spectral', flush=True); out['spectral'] = await E("__lathe.activeDoc().undoStack.length") - u0
        await E("void __lathe.command('view:wave')")
        # markers: add, region, CD from silence
        await E("(() => { const d = __lathe.activeDoc(); d.view.cursor = 48000 * 9; __lathe.command('marker:generic'); d.view.sel = {a: 48000*10, b: 48000*12, ch: null}; __lathe.command('marker:region'); })()")
        print(">", 'markers', flush=True); out['markers'] = await E("__lathe.activeDoc().markers.map(m => [m.type, m.pos, m.end])")
        # WAV round trip with markers, AIFF, MP3
        print(">", 'wav_rt', flush=True); out['wav_rt'] = await E("""(() => { const d = __lathe.activeDoc(); const b = Lathe.AudioFile.encodeWav(d.snd(), 24, d.markers); const r = Lathe.AudioFile.parseWav(b); let e = 0; for (let i = 0; i < d.length; i += 97) e = Math.max(e, Math.abs(r.ch[0][i] - d.ch[0][i])); return [r.sr, r.bits, r.ch[0].length === d.length, e < 2e-7, r.markers.map(m => [m.type, m.pos, m.end, m.name])]; })()""")
        print(">", 'aiff_rt', flush=True); out['aiff_rt'] = await E("""(() => { const d = __lathe.activeDoc(); const b = Lathe.AudioFile.encodeAiff(d.snd(), 24); const r = Lathe.AudioFile.parseAiff(b); let e = 0; for (let i = 0; i < d.length; i += 97) e = Math.max(e, Math.abs(r.ch[1][i] - d.ch[1][i])); return [r.sr, r.ch[0].length === d.length, e < 2e-7]; })()""")
        print(">", 'mp3', flush=True); out['mp3'] = await E("""(async () => { const d = __lathe.activeDoc(); const b = await Lathe.AudioFile.encodeMp3({sr: d.sr, ch: d.ch.map(c => c.slice(0, 48000*3))}, 320); const r = await Lathe.AudioFile.decodeFile('x.mp3', b); return [b.length > 50000, r.sr, +(r.ch[0].length / r.sr).toFixed(2)]; })()""")
        # save (download in a plain browser)
        async with pg.expect_download() as dl:
            await E("void __lathe.command('save')"); await ok_dialog()
        d = await dl.value; out['saved_download'] = d.suggested_filename
        await idle()
        # --- montage: two clips, crossfade, play, render, CD tracks
        await E("void __lathe.command('new-montage')")
        await E("__lathe.addOpenDocsToMontage(__lathe.activeMon(), -2)")
        print(">", 'montage', flush=True); out['montage'] = await E("(() => { const m = __lathe.activeMon(); return m.clips.map(c => [c.name, +c.pos.toFixed(2), +c.len.toFixed(2), +c.fadeIn.len.toFixed(2), +c.fadeOut.len.toFixed(2)]); })()")
        await E("__lathe.toolTab.montage = 'cd'; __lathe.refreshToolWin()")
        await pg.wait_for_timeout(300); await pg.screenshot(path='/tmp/l_montage.png')
        await E("(() => { const m = __lathe.activeMon(); m.view.cursor = 30; })()")
        await pg.keyboard.press('Space'); await pg.wait_for_timeout(1500)
        print(">", 'montage_play', flush=True); out['montage_play'] = await E("[__lathe.engine.playing, __lathe.engine.mode, +(__lathe.engine.position() || 0).toFixed(1)]")
        await pg.keyboard.press('Space')
        print(">", 'montage_raw', flush=True); out['montage_raw'] = await E("(async () => { const m = __lathe.activeMon(); const r = await __lathe.engine.renderMontageRaw(m); return [+(r.ch[0].length / r.sr).toFixed(2), +Lathe.DSP.loudness(r).integrated.toFixed(1)]; })()")
        # crossfade continuity: the sum around the crossfade has no gap
        print(">", 'xfade_rms', flush=True); out['xfade_rms'] = await E("""(async () => { const m = __lathe.activeMon(); const c2 = m.clips[1]; const r = await __lathe.engine.renderMontageRaw(m, c2.pos - 0.5, c2.pos + 2.5); const w = 4800; const v = []; for (let i = 0; i + w <= r.ch[0].length; i += w) { let s = 0; for (let k = i; k < i + w; k++) s += r.ch[0][k] ** 2; v.push(+(10 * Math.log10(s / w + 1e-12)).toFixed(1)); } return Math.min(...v.slice(1, -1)); })()""")
        await E("__lathe.levelClips(__lathe.activeMon(), Lathe.Montage.cdTracks(__lathe.activeMon()))"); await idle()
        print(">", 'levelled', flush=True); out['levelled'] = await E("__lathe.activeMon().clips.map(c => c.gain)")
        print(">", 'montage_undo', flush=True); out['montage_undo'] = await E("(() => { const m = __lathe.activeMon(); const n = m.undoStack.length; __lathe.command('undo'); const g = m.clips.map(c => c.gain); __lathe.command('redo'); return [n, g]; })()")
        # split a clip and clip effects
        print(">", 'split', flush=True); out['split'] = await E("(() => { const m = __lathe.activeMon(); const c = m.clips[0]; m.view.cursor = 10; Lathe.Montage.split(m, c, 10); c.fx.push(Lathe.FX.create('eq')); Lathe.Montage.commit(m, 'x'); return m.clips.map(c => [+c.pos.toFixed(2), +c.len.toFixed(2), +c.srcOffset.toFixed(2), c.fx.length]); })()")
        print(">", 'montage_fx_render', flush=True); out['montage_fx_render'] = await E("(async () => { const r = await __lathe.engine.renderMontageRaw(__lathe.activeMon(), 0, 12); return +Lathe.DSP.loudness(r).integrated.toFixed(1); })()")
        # cue sheet text
        print(">", 'cue', flush=True); out['cue'] = await E("Lathe.AudioFile.cueSheet({title: 'A', file: 'a.wav', tracks: Lathe.Montage.cdTracks(__lathe.activeMon()).map((c, i, a) => ({title: c.title, start: c.pos, pregap: 0}))}).split('\\r\\n').filter(l => l.includes('INDEX'))")
        # --- record with the fake microphone
        await E("void __lathe.command('record')"); await pg.wait_for_timeout(1200)
        await pg.click('.modal-foot button.rec'); await pg.wait_for_timeout(1300); await pg.click('.modal-foot button.rec'); await pg.wait_for_timeout(600)
        await pg.click('.modal-foot button:has-text("Close")'); await pg.wait_for_timeout(300)
        print(">", 'recorded', flush=True); out['recorded'] = await E("(() => { const d = __lathe.activeDoc(); return d ? [d.name.startsWith('Recording'), +d.duration.toFixed(1), d.sr, Math.max(...Array.from(d.ch[0], Math.abs)) > 0.01] : null; })()")
        print(">", 'tabs', flush=True); out['tabs'] = await E("__lathe.tabs.length")
        print(json.dumps(out, indent=1))
        print('errors:', errs or 'none')
        await br.close()
asyncio.run(main())
