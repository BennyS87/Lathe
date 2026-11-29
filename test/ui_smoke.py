# Loads the page in headless Chrome, opens the demo and takes screenshots.
import asyncio, json, sys
from playwright.async_api import async_playwright
URL = 'file:///home/claude/Lathe/src/index.html'
async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        pg = await br.new_page(viewport={'width': 1560, 'height': 980})
        errs = []
        pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
        await pg.goto(URL); await pg.wait_for_timeout(500)
        await pg.screenshot(path='/tmp/l_welcome.png')
        await pg.click('#welcomeDemo'); await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/tmp/l_demo.png')
        print(json.dumps(await pg.evaluate('({docs: __lathe.docs.length, name: __lathe.activeDoc() && __lathe.activeDoc().name})')))
        print('errors:', errs or 'none')
        await br.close()
asyncio.run(main())
