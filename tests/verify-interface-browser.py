"""Exercise the redesigned interface through local user-facing controls."""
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
spec = importlib.util.spec_from_file_location('rematch_support', ROOT / 'tests' / 'verify-rematch-browser.py')
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)


def main():
    report = {'cases': [], 'limitations': ['Local headless Chrome and an isolated test server; no phone or production service.']}
    process = None
    stage = 'startup'
    page = None
    try:
        with tempfile.TemporaryDirectory(prefix='data-', dir=OUT) as data:
            env = os.environ.copy(); env['BOLTAENGI_QA_DATA'] = data
            process = subprocess.Popen(['node', str(ROOT / 'qa' / 'isolated-server.mjs')], cwd=ROOT, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            lines = queue.Queue(); threading.Thread(target=lambda: lines.put(process.stdout.readline()), daemon=True).start()
            first = lines.get(timeout=30).strip()
            if not re.fullmatch(r'QA_PORT=\d+', first): raise RuntimeError('Isolated server did not start')
            base = 'http://127.0.0.1:' + first.split('=')[1] + '/'
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, executable_path=support.CHROME,
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking'])
                for width, height in [(740, 360), (915, 412), (390, 844)]:
                    stage = f'{width}x{height}_login'
                    ctx = support.new_context(browser, base)
                    page = ctx.new_page(); page.set_viewport_size({'width': width, 'height': height})
                    errors = []; page.on('pageerror', lambda exc: errors.append(str(exc).splitlines()[0]))
                    page.goto(base, wait_until='domcontentloaded', timeout=45000)
                    page.locator('#socialLoginOverlay').wait_for(state='visible', timeout=30000)
                    page.screenshot(path=str(OUT / f'{width}x{height}_login.png'))
                    page.locator('#socialLoginSchoolInput').fill(f'design{width}')
                    page.locator('.social-oauth-btn[data-provider="google"]').click()
                    page.locator('#socialLoginOverlay').wait_for(state='hidden', timeout=10000)
                    page.locator('#heroCard1v1').wait_for(state='visible', timeout=10000)
                    stage = f'{width}x{height}_lobby'
                    assert page.locator('.lobby-header > .brand-badge').is_hidden()
                    if width < height: page.locator('#lobbyScreen').evaluate('(e) => e.scrollTop = 0')
                    page.wait_for_function("() => [...document.querySelectorAll('.lobby-scene img')].every(e => e.complete && e.naturalWidth > 0)", timeout=15000)
                    assert page.locator('.lobby-scene').evaluate("e => getComputedStyle(e).pointerEvents") == 'none'
                    bounds = """() => ['#rankBadgeBtn','#openShopBtn','#lobbyBgmBtn','#openProfileBtn',
                      '#heroCard1v1','#heroCard2v2','#heroCardSchool','#startMatchBtn'].map(s => {
                        const r=document.querySelector(s).getBoundingClientRect();
                        return [s,r.left,r.top,r.width,r.height];})"""
                    # Compare against the same page with the scene and its entire stylesheet disabled.
                    page.locator('.lobby-scene').evaluate("e => e.style.display = 'none'")
                    page.evaluate("document.querySelector('link[href*=\"lobby-scene.css\"]').disabled = true")
                    before_bounds = page.evaluate(bounds)
                    page.screenshot(path=str(OUT / f'{width}x{height}_before.png'))
                    page.evaluate("document.querySelector('link[href*=\"lobby-scene.css\"]').disabled = false")
                    page.locator('.lobby-scene').evaluate("e => e.style.removeProperty('display')")
                    assert page.evaluate(bounds) == before_bounds, 'scene changed a control touch area'
                    page.screenshot(path=str(OUT / f'{width}x{height}_after.png'))
                    if width > height:
                        assert page.evaluate("""() => ['#heroCard1v1','#heroCard2v2','#heroCardSchool','#startMatchBtn'].every(s => {
                          const e=document.querySelector(s), r=e.getBoundingClientRect(),
                            hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                          return hit === e || e.contains(hit);})"""), 'scene intercepted a control'
                    page.screenshot(path=str(OUT / f'{width}x{height}_lobby.png'))
                    if width > height:
                        layout = page.evaluate("""() => {
                          const selectors=['#rankBadgeBtn','#coinBalancePill','#openShopBtn','#lobbyBgmBtn',
                            '#openProfileBtn','#socialLogoutBtn','.lobby-profile-bar a','#heroCard1v1',
                            '#heroCard2v2','#heroCardSchool','#startMatchBtn','.selected-char-stage'];
                          return selectors.map(s => {const e=document.querySelector(s), r=e.getBoundingClientRect();
                            return {selector:s,left:r.left,right:r.right,top:r.top,bottom:r.bottom,
                              overflow:e.scrollWidth > e.clientWidth + 1};});
                        }""")
                        assert all(r['left'] >= 0 and r['right'] <= width and r['top'] >= 0 and r['bottom'] <= height
                                   and not r['overflow'] for r in layout), f'lobby clipping: {layout}'
                        for strong in page.locator('.hero-mode-card strong').all():
                            assert strong.evaluate("e => getComputedStyle(e).whiteSpace") == 'nowrap'
                    page.locator('[data-map="bridge"]').click()
                    page.locator('#charAvatarGrid .char-card-btn').nth(1).click()
                    assert page.locator('#charAvatarGrid .char-card-btn').nth(1).evaluate("e => e.classList.contains('active')")
                    stage = f'{width}x{height}_practice'
                    page.locator('#heroCardSchool').click()
                    page.get_by_text('연습 상대는 AI입니다.', exact=False).wait_for(state='visible', timeout=10000)
                    practice_rows = page.locator('#schoolTopList').inner_text()
                    assert '연습 AI' in practice_rows and '위' not in practice_rows and '점' not in practice_rows
                    page.screenshot(path=str(OUT / f'{width}x{height}_practice.png'))
                    page.locator('#schoolCloseBtn').click()
                    assert page.locator('#schoolTopModal').is_hidden()
                    stage = f'{width}x{height}_battle'
                    page.locator('#heroCard1v1').click()
                    page.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
                    page.wait_for_timeout(350)
                    page.screenshot(path=str(OUT / f'{width}x{height}_battle.png'))
                    assert page.locator('#fireActionBtn').is_visible()
                    if width > height:
                        page.locator('#shellCycleBtn').click()
                        assert page.locator('#shellPopover').is_visible()
                        page.locator('#shellPopover .shell-btn').first.click()
                        assert page.locator('#shellPopover').is_hidden()
                    page.locator('#backToLobbyBtn').click()
                    page.locator('#lobbyScreen:not(.hidden)').wait_for(state='visible', timeout=10000)
                    stage = f'{width}x{height}_friend_dialog'
                    page.locator('#heroCard2v2').click()
                    page.locator('#duoPartyModal:not(.hidden)').wait_for(state='visible', timeout=15000)
                    page.screenshot(path=str(OUT / f'{width}x{height}_friend.png'))
                    if width > height:
                        clipped = page.evaluate("""() => {
                          const card=document.querySelector('#duoPartyModal .modal-card').getBoundingClientRect();
                          return [...document.querySelectorAll('#duoPartyModal button')].some(e => {
                            const r=e.getBoundingClientRect(); return r.left<card.left || r.right>card.right ||
                              r.top<card.top || r.bottom>card.bottom; });
                        }""")
                        assert not clipped, 'friend dialog controls are clipped before scrolling'
                    page.locator('#duoCloseBtn').click()
                    assert page.locator('#duoPartyModal').is_hidden()
                    assert not errors, f'browser errors: {errors}'
                    report['cases'].append({'name': f'{width}x{height}_user_flow', 'status': 'PASS'})
                    ctx.close(); page = None
                browser.close()
    except Exception as exc:
        if page:
            try: page.screenshot(path=str(OUT / 'failure.png'))
            except Exception: pass
        report['cases'].append({'name': stage, 'status': 'FAIL', 'error': str(exc).splitlines()[0][:500]})
    finally:
        if process and process.poll() is None: process.terminate(); process.wait(timeout=10)
        (OUT / 'interface-browser-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / 'interface-browser-results.json'), flush=True)
    return 0 if report['cases'] and all(case['status'] == 'PASS' for case in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
