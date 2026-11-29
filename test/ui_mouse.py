# Mouse interactions: selecting in the editor, a spectral box, ruler markers, montage clip moves / trims / fades, dialogs.
import asyncio, json
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
        pg = await br.new_page(viewport={'width': 1560, 'height': 980})
        errs = []
        pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        await pg.goto('file:///home/claude/Lathe/src/index.html'); await pg.wait_for_timeout(300)
        E = pg.evaluate; out = {}
        await pg.click('#welcomeDemo')
        for _ in range(100):
            if await E('!!__lathe.activeDoc()'): break
            await asyncio.sleep(0.1)
        box = await pg.locator('.wv-overlay').bounding_box()
        x0, y0 = box['x'], box['y']
        # drag-select in the middle of the left channel
        await pg.mouse.move(x0 + 300, y0 + 120); await pg.mouse.down(); await pg.mouse.move(x0 + 500, y0 + 140, steps=8); await pg.mouse.up()
        out['sel'] = await E("(() => { const s = __lathe.activeDoc().view.sel; return s && [+(s.a / 48000).toFixed(2), +(s.b / 48000).toFixed(2), s.ch]; })()")
        # left-channel-only selection (top edge of the left lane)
        await pg.mouse.move(x0 + 600, y0 + 8); await pg.mouse.down(); await pg.mouse.move(x0 + 700, y0 + 20, steps=5); await pg.mouse.up()
        out['sel_left'] = await E("__lathe.activeDoc().view.sel && __lathe.activeDoc().view.sel.ch")
        # shift-click extends
        await pg.keyboard.down('Shift'); await pg.mouse.click(x0 + 900, y0 + 200); await pg.keyboard.up('Shift')
        out['extend'] = await E("(() => { const s = __lathe.activeDoc().view.sel; return [+(s.a / 48000).toFixed(2), +(s.b / 48000).toFixed(2)]; })()")
        # zoom with ctrl-wheel, then zoom fit
        await pg.mouse.move(x0 + 500, y0 + 200); await pg.keyboard.down('Control'); await pg.mouse.wheel(0, -600); await pg.keyboard.up('Control')
        out['zoomed_spp'] = await E("+__lathe.activeDoc().view.spp.toFixed(1)")
        await pg.keyboard.press('Control+0')
        # spectral box
        await pg.keyboard.press('2'); await pg.wait_for_timeout(300)
        await pg.mouse.move(x0 + 300, y0 + 60); await pg.mouse.down(); await pg.mouse.move(x0 + 420, y0 + 140, steps=6); await pg.mouse.up()
        out['spec'] = await E("(() => { const s = __lathe.activeDoc().view.spec; return s && [+(s.a / 48000).toFixed(2), +(s.b / 48000).toFixed(2), Math.round(s.f0), Math.round(s.f1)]; })()")
        out['specbar'] = await E("document.querySelector('#specBar').style.display !== 'none'")
        await pg.keyboard.press('1')
        # ruler: double-click adds a marker, drag moves it
        rb = await pg.locator('.wv-ruler').bounding_box()
        await pg.mouse.dblclick(rb['x'] + 800, rb['y'] + 15)
        n1 = await E("__lathe.activeDoc().markers.length")
        await pg.mouse.move(rb['x'] + 800, rb['y'] + 15); await pg.mouse.down(); await pg.mouse.move(rb['x'] + 850, rb['y'] + 15, steps=5); await pg.mouse.up()
        out['markers'] = [n1, await E("__lathe.activeDoc().undoStack.map(u => u.label).slice(-2)")]
        # keyboard: M adds a marker, Space plays, Space stops
        await pg.mouse.click(x0 + 400, y0 + 300)
        await pg.keyboard.press('m'); await pg.keyboard.press(' '); await pg.wait_for_timeout(600); out['kb_play'] = await E("__lathe.engine.playing"); await pg.keyboard.press(' ')
        # context menu
        await pg.mouse.click(x0 + 400, y0 + 300, button='right'); await pg.wait_for_timeout(100); out['ctxmenu'] = await pg.locator('.ctxmenu button').count(); await pg.keyboard.press('Escape'); await pg.mouse.click(5, 970)
        # montage with two clips; drag the second clip, trim it, drag a fade handle
        await E("void __lathe.command('new-montage')"); await E("__lathe.addOpenDocsToMontage(__lathe.activeMon(), 2)")
        await E("(async () => { const d2 = await Lathe.Jobs.run('generate', {kind: 'sine', sr: 48000, sec: 8, opt: {freq: 300, db: -12}}); const doc = new Lathe.AudioDoc({name: 'Tone.wav', sr: 48000, ch: d2.ch, unsaved: true, hidden: true}); __lathe.docs.push(doc); const m = __lathe.activeMon(); Lathe.Montage.addSequence(m, [doc], m.tracks[0].id, 2); Lathe.Montage.commit(m, 'add'); __lathe.montageView.zoomFit(); })()")
        await pg.wait_for_timeout(300)
        mb = await pg.locator('.mv-overlay').bounding_box()
        clip = await E("(() => { const v = __lathe.montageView, c = __lathe.activeMon().clips[1]; return [v.xOf(c.pos), v.xOf(c.pos + c.len), c.pos]; })()")
        mid = (clip[0] + clip[1]) / 2
        await pg.mouse.move(mb['x'] + mid, mb['y'] + 50); await pg.mouse.down(); await pg.mouse.move(mb['x'] + mid - 60, mb['y'] + 50, steps=8); await pg.mouse.up()
        out['moved'] = await E("(() => { const c = __lathe.activeMon().clips[1], a = __lathe.activeMon().clips[0]; return [+c.pos.toFixed(2), +a.fadeOut.len.toFixed(2), +c.fadeIn.len.toFixed(2)]; })()")
        clip = await E("(() => { const v = __lathe.montageView, c = __lathe.activeMon().clips[1]; return [v.xOf(c.pos), v.xOf(c.pos + c.len)]; })()")
        await pg.mouse.move(mb['x'] + clip[1] - 2, mb['y'] + 60); await pg.mouse.down(); await pg.mouse.move(mb['x'] + clip[1] - 40, mb['y'] + 60, steps=5); await pg.mouse.up()
        out['trimmed_len'] = await E("+__lathe.activeMon().clips[1].len.toFixed(2)")
        clip = await E("(() => { const v = __lathe.montageView, c = __lathe.activeMon().clips[1]; return [v.xOf(c.pos + c.fadeIn.len), v.xOf(c.pos + c.len - c.fadeOut.len)]; })()")
        await pg.mouse.move(mb['x'] + clip[1], mb['y'] + 4 + 16); await pg.mouse.down(); await pg.mouse.move(mb['x'] + clip[1] - 30, mb['y'] + 20, steps=5); await pg.mouse.up()
        out['fadeout'] = await E("+__lathe.activeMon().clips[1].fadeOut.len.toFixed(2)")
        out['undo_labels'] = await E("__lathe.activeMon().undoStack.map(u => u.label)")
        await E("__lathe.toolTab.montage = 'clip'; __lathe.refreshToolWin()")
        out['clip_pane'] = await pg.locator('.clip-form input').count()
        await pg.screenshot(path='/tmp/l_mon2.png')
        # dialogs open and close
        for cmd in ['batch', 'help-keys', 'new-audio', 'render']:
            await E(f"void __lathe.command('{cmd}')"); await pg.wait_for_selector('.modal-back', timeout=4000); await pg.wait_for_timeout(150)
            if cmd == 'batch': await pg.screenshot(path='/tmp/l_batch.png')
            if cmd == 'render': await pg.screenshot(path='/tmp/l_render.png')
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(150)
        out['modals_closed'] = await E("!document.querySelector('.modal-back')")
        print(json.dumps(out, indent=1)); print('errors:', errs or 'none')
        await br.close()
asyncio.run(main())
