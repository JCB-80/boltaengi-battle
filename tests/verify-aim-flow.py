"""Local gameplay input and rendered HUD checks at two landscape sizes."""
import importlib.util
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ['BOLTAENGI_QA_OUT'])
spec = importlib.util.spec_from_file_location('rematch_browser', ROOT / 'tests' / 'verify-rematch-browser.py')
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)


def touch(cdp, kind, x=None, y=None):
    points = [] if x is None else [{'x': x, 'y': y}]
    cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points})


def main():
    report = {'cases': [], 'limitations': ['Isolated local server and synthetic touch in headless Chrome; not a physical device.']}
    proc = None
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-aim-data-') as data:
            env = os.environ.copy()
            env['BOLTAENGI_QA_DATA'] = data
            proc = subprocess.Popen(['node', str(ROOT / 'qa' / 'isolated-server.mjs')], cwd=ROOT,
                env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8',
                errors='replace', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            lines = queue.Queue()
            threading.Thread(target=lambda: lines.put(proc.stdout.readline()), daemon=True).start()
            first = lines.get(timeout=25).strip()
            if not re.fullmatch(r'QA_PORT=\d+', first):
                raise RuntimeError('Isolated server did not start')
            base = 'http://127.0.0.1:' + first.split('=')[1] + '/'
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, executable_path=support.CHROME,
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking'])
                try:
                    measurements = []
                    for width, height in ((915, 412), (740, 360)):
                        context = browser.new_context(viewport={'width': width, 'height': height}, is_mobile=True, has_touch=True)
                        def route_local(route):
                            url = route.request.url
                            if url.startswith(base):
                                return route.continue_()
                            if url.startswith(support.CDN):
                                path = (support.THREE / url[len(support.CDN):].split('?', 1)[0]).resolve()
                                if path.is_relative_to(support.THREE) and path.is_file():
                                    return route.fulfill(path=str(path), content_type='application/javascript', headers={'Access-Control-Allow-Origin': '*'})
                            return route.abort()
                        context.route('**/*', route_local)
                        page = context.new_page()
                        page.add_init_script("""(() => {
                            window.__battleTurnCallouts = [];
                            const draw = CanvasRenderingContext2D.prototype.fillText;
                            CanvasRenderingContext2D.prototype.fillText = function(text, x, y, ...rest) {
                                if (typeof text === 'string' && text.includes('차례!')) {
                                    const m = this.measureText(text), c = this.canvas.getBoundingClientRect();
                                    window.__battleTurnCallouts.push({ text, left: c.left + x - m.width / 2,
                                        right: c.left + x + m.width / 2,
                                        top: c.top + y - m.actualBoundingBoxAscent,
                                        bottom: c.top + y + m.actualBoundingBoxDescent });
                                    if (window.__battleTurnCallouts.length > 300) window.__battleTurnCallouts.shift();
                                }
                                return draw.call(this, text, x, y, ...rest);
                            };
                        })();""")
                        errors = []
                        page.on('pageerror', lambda exc: errors.append(str(exc).splitlines()[0]))
                        try:
                            support.login_locally(page, base, f'qa{width}')
                            if width == 740:
                                page.locator('[data-map="matcha_cliff"]').click()
                            page.locator('#heroCard1v1').click()
                            page.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=15000)
                            page.wait_for_timeout(500)
                            page.screenshot(path=str(OUT / f'aim_{width}x{height}_before.png'))
                            box = page.locator('#gameCanvas').bounding_box()
                            x, y = box['x'] + box['width'] * .5, box['y'] + box['height'] * .36
                            cdp = context.new_cdp_session(page)
                            touch(cdp, 'touchStart', x, y)
                            touch(cdp, 'touchMove', x - 38, y + 31)
                            touch(cdp, 'touchCancel')
                            assert page.locator('#fireActionBtn').is_enabled(), 'touch cancellation fired'
                            touch(cdp, 'touchStart', x, y)
                            touch(cdp, 'touchMove', x - 38, y + 31)
                            page.wait_for_timeout(250)
                            angle = page.locator('#angleValueText').inner_text()
                            power = page.locator('#powerValueText').inner_text()
                            page.screenshot(path=str(OUT / f'aim_{width}x{height}_pull.png'))
                            touch(cdp, 'touchEnd')
                            page.wait_for_function("""() => /T(?:[2-9]|[1-9][0-9])(?:[^0-9]|$)/.test(document.querySelector('#turnTimelineBadge')?.textContent || '')""", timeout=20000)
                            if width == 740:
                                page.wait_for_function("() => window.__battleTurnCallouts.some(c => c.text.includes('AI'))", timeout=5000)
                                overlap = page.evaluate("""() => {
                                    const text = window.__battleTurnCallouts.findLast(c => c.text.includes('AI'));
                                    const hud = document.querySelector('#topScorePill').getBoundingClientRect();
                                    return {text, hud: {left:hud.left, right:hud.right, top:hud.top, bottom:hud.bottom},
                                        overlap: text.left < hud.right && hud.left < text.right && text.top < hud.bottom && hud.top < text.bottom};
                                }""")
                                assert not overlap['overlap'], f'turn callout overlaps the top HUD: {overlap}'
                            previous = page.locator('#prevShotText')
                            assert previous.is_visible(), 'previous shot is hidden after firing'
                            previous_text = previous.inner_text()
                            assert angle in previous_text and power in previous_text, f'previous shot mismatch: {previous_text}'
                            layout = page.evaluate("""() => {
                                const e = document.querySelector('#prevShotText');
                                const r = e.getBoundingClientRect();
                                const range = document.createRange(); range.selectNodeContents(e);
                                return {left:r.left, right:r.right, top:r.top, bottom:r.bottom,
                                    lines:range.getClientRects().length, width:innerWidth, height:innerHeight,
                                    scrollWidth:document.documentElement.scrollWidth};
                            }""")
                            assert layout['lines'] == 1 and layout['left'] >= 0 and layout['right'] <= width and layout['bottom'] <= height, f'previous shot clipped or wrapped: {layout}'
                            assert layout['scrollWidth'] <= width + 1, f'horizontal overflow: {layout}'
                            assert not errors, f'browser errors: {errors}'
                            page.screenshot(path=str(OUT / f'aim_{width}x{height}_previous.png'))
                            measurements.append({'viewport': [width, height], 'angle': angle, 'power': power, 'previous': previous_text, 'layout': layout,
                                                 **({'callout_hud': overlap} if width == 740 else {})})
                            report['cases'].append({'name': f'input_and_previous_{width}x{height}', 'status': 'PASS', **measurements[-1]})
                        except Exception as exc:
                            page.screenshot(path=str(OUT / f'aim_{width}x{height}_failure.png'))
                            report['cases'].append({'name': f'input_and_previous_{width}x{height}', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:250]})
                        finally:
                            context.close()
                    if len(measurements) == 2:
                        same = measurements[0]['power'] == measurements[1]['power'] and measurements[0]['angle'] == measurements[1]['angle']
                        report['cases'].append({'name': 'same_drag_across_sizes', 'status': 'PASS' if same else 'FAIL', 'measurements': measurements})
                finally:
                    browser.close()
    except Exception as exc:
        report['cases'].append({'name': 'setup', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:250]})
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
        (OUT / 'aim-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / 'aim-results.json'), flush=True)
    return 0 if report['cases'] and all(c['status'] == 'PASS' for c in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
