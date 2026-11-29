# Starts the real Electron app under a virtual display, with a WAV file on the command line, and drives it over DevTools.
import asyncio, subprocess, time, json, os, signal, wave, struct, math
from playwright.async_api import async_playwright
def make_wav(path):
    sr = 44100
    with wave.open(path, 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
        frames = b''.join(struct.pack('<hh', int(8000 * math.sin(2 * math.pi * 440 * i / sr)), int(8000 * math.sin(2 * math.pi * 660 * i / sr))) for i in range(sr * 3))
        w.writeframes(frames)
async def main():
    wav = '/tmp/lathe_smoke.wav'; make_wav(wav)
    env = dict(os.environ, ELECTRON_DISABLE_SANDBOX='1')
    proc = subprocess.Popen(['xvfb-run', '-a', '-s', '-screen 0 1600x1000x24', 'node_modules/electron/dist/electron', '.', '--no-sandbox', '--remote-debugging-port=9334', wav], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, preexec_fn=os.setsid)
    try:
        async with async_playwright() as p:
            br = None
            for _ in range(80):
                try: br = await p.chromium.connect_over_cdp('http://127.0.0.1:9334'); break
                except Exception: time.sleep(0.5)
            pg = None
            for _ in range(40):
                pages = [x for c in br.contexts for x in c.pages]
                if pages: pg = pages[0]; break
                await asyncio.sleep(0.25)
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            E = pg.evaluate
            for _ in range(80):
                if await E('!!(window.__lathe && __lathe.activeDoc())'): break
                await asyncio.sleep(0.25)
            out = {}
            out['native'] = await E('!!window.latheNative && window.latheNative.platform')
            out['opened_from_argv'] = await E('(() => { const d = __lathe.activeDoc(); return d && [d.name, d.path, d.sr, d.channels, +d.duration.toFixed(2), d.format.key]; })()')
            out['title'] = await pg.title()
            # edit, so the window shows as edited
            await E("(() => { const d = __lathe.activeDoc(); d.view.sel = {a: 0, b: 22050, ch: null}; __lathe.command('delete'); })()")
            await asyncio.sleep(0.2); out['title_dirty'] = await pg.title()
            await E("Lathe.Master.loadPreset('Loud master')")
            await pg.keyboard.press('Space'); await asyncio.sleep(1.5)
            out['playing'] = await E("[__lathe.engine.playing, __lathe.engine.sampleRate, Lathe.Meters.blocks.length > 5, +Lathe.Meters.shortTerm().toFixed(1)]")
            await pg.keyboard.press('Space')
            out['render'] = await E("(async () => { const d = __lathe.activeDoc(); const r = await __lathe.engine.renderChain(d.snd(), {fx: __lathe.master.fx, gain: __lathe.master.gain}); return [r.sr, r.ch[0].length === d.length, +Lathe.DSP.loudness(r).integrated.toFixed(1), +Lathe.DSP.gainToDb(Math.max(...r.ch.map(x => Lathe.DSP.truePeak(x).peak))).toFixed(2)]; })()")
            # save in place (WAV 16-bit, as the file was) and read it back from disk
            await E("void __lathe.command('save')"); await asyncio.sleep(1.0)
            out['saved'] = await E("(async () => { const d = __lathe.activeDoc(); const f = await window.latheNative.readPath(d.path); const r = await Lathe.AudioFile.decodeFile(f.name, f.data); return [d.dirty, r.bits, +(r.ch[0].length / r.sr).toFixed(2)]; })()")
            out['title_saved'] = await pg.title()
            # a montage saved next to the file links to it relatively and reopens
            await E("void __lathe.command('new-montage')"); await E("__lathe.addOpenDocsToMontage(__lathe.activeMon(), 1)")
            out['montage_json'] = await E("""(async () => { const m = __lathe.activeMon(); m.path = '/tmp/lathe_smoke.lathemon'; await __lathe.saveMontage(m, false); const f = await window.latheNative.readPath('/tmp/lathe_smoke.lathemon'); const j = JSON.parse(f.data); return [Object.values(j.sources).map(s => [s.rel, s.abs]), j.clips.length]; })()""")
            await pg.screenshot(path='/tmp/l_electron.png')
            print(json.dumps(out, indent=1)); print('errors:', errs or 'none')
            await br.close()
    finally:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
asyncio.run(main())
