"""Headless local-only gameplay observations against a pinned isolated copy."""

import json
import os
import queue
import re
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ['BOLTAENGI_QA_OUT'])
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
THREE_DIR = Path(os.environ['BOLTAENGI_THREE_DIR'])
THREE_PREFIX = 'https://cdn.jsdelivr.net/npm/three@0.164.1/'
results = {'revision': 'cdd251582812d4198439ee783a8942add04bc6b1', 'cases': [], 'limitations': [
    'Headless Chrome simulates touch; it does not measure physical input feel.',
    'External requests are blocked; the pinned Three.js package is served from an isolated local copy.',
    'The battle server uses temporary local data; external fonts are blocked.',
]}


def record(name, status, **details):
    item = {'name': name, 'status': status, **details}
    results['cases'].append(item)
    print(json.dumps(item, ensure_ascii=True), flush=True)


def safe_error(exc):
    text = str(exc).splitlines()[0][:300]
    return re.sub(r'\?party=[A-Za-z0-9]+', '?party=<redacted>', text)


def touch(cdp, kind, x=None, y=None):
    points = [] if x is None else [{'x': x, 'y': y}]
    cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points})


def context_for(browser, base, width, height):
    context = browser.new_context(viewport={'width': width, 'height': height},
                                  device_scale_factor=1, is_mobile=True, has_touch=True)
    def route_local(route):
        url = route.request.url
        if url.startswith(base):
            route.continue_()
            return
        if url.startswith(THREE_PREFIX):
            relative = url[len(THREE_PREFIX):].split('?', 1)[0]
            target = (THREE_DIR / relative).resolve()
            if target.is_relative_to(THREE_DIR.resolve()) and target.is_file():
                route.fulfill(path=str(target), content_type='application/javascript',
                              headers={'Access-Control-Allow-Origin': '*'})
                return
        route.abort()
    context.route('**/*', route_local)
    return context


def open_with_test_identity(page, base, nickname):
    page.goto(base, wait_until='domcontentloaded', timeout=20000)
    overlay = page.locator('#socialLoginOverlay')
    overlay.wait_for(state='visible', timeout=30000)
    page.locator('#socialLoginSchoolInput').fill(nickname)
    # This app's button creates only local test storage; external requests are blocked.
    page.locator('.social-oauth-btn[data-provider="google"]').click()
    overlay.wait_for(state='hidden', timeout=10000)


def local_case(browser, base, width, height):
    name = f'local_{width}x{height}'
    context = context_for(browser, base, width, height)
    page = context.new_page()
    page_errors = []
    page.on('pageerror', lambda error: page_errors.append(safe_error(error)))
    try:
        open_with_test_identity(page, base, f'qa{width}')
        page.locator('#heroCard1v1').wait_for(state='visible', timeout=15000)
        page.screenshot(path=str(OUT / f'{name}_lobby.png'))
        page.locator('#heroCard1v1').click(timeout=10000)
        page.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=15000)
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / f'{name}_battle.png'))
        canvas = page.locator('#gameCanvas').bounding_box()
        if not canvas or canvas['width'] < 1 or canvas['height'] < 1:
            raise AssertionError('Battle canvas has no visible area')
        cdp = context.new_cdp_session(page)
        x = canvas['x'] + canvas['width'] * .50
        y = canvas['y'] + canvas['height'] * .36
        touch(cdp, 'touchStart', x, y)
        touch(cdp, 'touchMove', x - 38, y + 31)
        touch(cdp, 'touchCancel')
        page.wait_for_timeout(150)
        if not page.locator('#fireActionBtn').is_enabled():
            raise AssertionError('Cancelling a touch changed the firing state')
        touch(cdp, 'touchStart', x, y)
        touch(cdp, 'touchMove', x - 38, y + 31)
        page.wait_for_timeout(200)
        angle = page.locator('#angleValueText').inner_text()
        power = page.locator('#powerValueText').inner_text()
        page.screenshot(path=str(OUT / f'{name}_aim.png'))
        touch(cdp, 'touchEnd')
        page.wait_for_timeout(200)
        action = page.locator('#fireActionBtn').inner_text()
        turn_before = page.locator('#turnTimelineBadge').inner_text()
        if '볼살 발사' in action and not re.search(r'T(?:[2-9]|[1-9][0-9])(?:[^0-9]|$)', turn_before):
            raise AssertionError('Releasing the drag did not start a shot')
        page.wait_for_function("""() => {
          const el = document.querySelector('#turnTimelineBadge');
          return el && /T(?:[2-9]|[1-9][0-9])(?:[^0-9]|$)/.test(el.textContent);
        }""", timeout=20000)
        turn_after = page.locator('#turnTimelineBadge').inner_text()
        layout = page.evaluate("""() => ({width: innerWidth, scrollWidth: document.documentElement.scrollWidth})""")
        if page_errors:
            raise AssertionError('Browser script error: ' + page_errors[0])
        if layout['scrollWidth'] > layout['width'] + 1:
            raise AssertionError(f'Horizontal overflow: {layout}')
        record(name, 'PASS', canvas=canvas, angle=angle, power=power,
               after_release=action, turn_before=turn_before, turn_after=turn_after, layout=layout,
               previous_shot_visible=page.locator('#prevShotText').is_visible())
    except Exception as exc:
        try:
            page.screenshot(path=str(OUT / f'{name}_failure.png'))
        except Exception:
            pass
        record(name, 'FAIL', error=safe_error(exc), page_errors=page_errors)
    finally:
        context.close()


def online_case(browser, base):
    host_context = context_for(browser, base, 915, 412)
    guest_context = context_for(browser, base, 915, 412)
    host = host_context.new_page()
    guest = guest_context.new_page()
    try:
        open_with_test_identity(host, base, 'qahost')
        open_with_test_identity(guest, base, 'qaguest')
        host.locator('#heroCard2v2').click(timeout=15000)
        host.wait_for_function("""() => {
          const el = document.querySelector('#duoCodeDisplay');
          return el && /^[A-Z0-9]{6}$/.test(el.textContent.trim());
        }""", timeout=15000)
        code = host.locator('#duoCodeDisplay').inner_text().strip()
        guest.goto(base + '?party=' + code, wait_until='domcontentloaded', timeout=20000)
        host.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
        guest.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
        host.screenshot(path=str(OUT / 'online_started.png'))
        had_session = host.evaluate("Boolean(sessionStorage.getItem('boltaengi_online_session_v1'))")
        if not had_session:
            raise AssertionError('Host has no online session after both players entered')
        shooter = host if host.locator('#fireActionBtn').is_enabled() else guest
        shooter.locator('#fireActionBtn').click(timeout=10000)
        host.wait_for_function("""() => {
          const el = document.querySelector('#turnTimelineBadge');
          return el && /T(?:[2-9]|[1-9][0-9])(?:[^0-9]|$)/.test(el.textContent);
        }""", timeout=20000)
        online_turn_after = host.locator('#turnTimelineBadge').inner_text()
        guest.locator('#backToLobbyBtn').click(timeout=10000)
        host.locator('#gameOverModal:not(.hidden)').wait_for(state='visible', timeout=20000)
        host.screenshot(path=str(OUT / 'online_result.png'))
        button_text = host.locator('#modalRestartBtn').inner_text()
        host.locator('#modalRestartBtn').click(timeout=10000)
        host.wait_for_timeout(500)
        retained = host.evaluate("Boolean(sessionStorage.getItem('boltaengi_online_session_v1'))")
        host.screenshot(path=str(OUT / 'online_after_restart.png'))
        record('online_rematch_after_guest_leaves', 'PASS' if retained else 'FAIL',
               online_before=had_session, online_after=retained, button=button_text,
               online_turn_after=online_turn_after,
               note='Opponent forfeit creates the result screen; this is not a complete played loss.')
    except Exception as exc:
        try:
            host.screenshot(path=str(OUT / 'online_failure.png'))
        except Exception:
            pass
        record('online_rematch_after_guest_leaves', 'UNCONFIRMED', error=safe_error(exc))
    finally:
        host_context.close()
        guest_context.close()


def main():
    server = None
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-local-data-') as data:
            env = os.environ.copy()
            env['BOLTAENGI_QA_DATA'] = data
            creation_flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
            server = subprocess.Popen(['node', str(ROOT / 'qa' / 'isolated-server.mjs')], cwd=ROOT,
                                      env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                      text=True, encoding='utf-8', errors='replace', creationflags=creation_flags)
            lines = queue.Queue()
            threading.Thread(target=lambda: lines.put(server.stdout.readline()), daemon=True).start()
            first = lines.get(timeout=25).strip()
            if not re.fullmatch(r'QA_PORT=\d+', first):
                raise RuntimeError('Isolated server did not return a usable port: ' + first[:250])
            base = 'http://127.0.0.1:' + first.split('=')[1] + '/'
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True, executable_path=CHROME,
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking'])
                try:
                    for width, height in [(915, 412), (740, 360)]:
                        local_case(browser, base, width, height)
                    online_case(browser, base)
                finally:
                    browser.close()
            server.terminate()
            server.wait(timeout=10)
            server = None
    except Exception as exc:
        record('setup', 'UNCONFIRMED', error=safe_error(exc))
    finally:
        if server is not None and server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                record('isolated_server_shutdown', 'UNCONFIRMED', error='Local QA server did not exit promptly')
        (OUT / 'results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
        print('QA_RESULTS=' + str(OUT / 'results.json'), flush=True)
    return 0 if results['cases'] and all(c['status'] == 'PASS' for c in results['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
