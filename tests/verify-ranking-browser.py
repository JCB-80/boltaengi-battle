"""Exercise the visible online-ranking entry with local-only test accounts."""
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


def login(page, base, nickname):
    page.goto(base, wait_until='domcontentloaded', timeout=45000)
    page.locator('#socialLoginOverlay').wait_for(state='visible', timeout=30000)
    page.locator('.social-oauth-btn[data-provider="google"]').click()
    if page.locator('#socialStepNickname').is_visible():
        page.locator('#socialLoginSchoolInput').fill(nickname)
        page.locator('#socialConfirmNickBtn').click()
    page.locator('#socialLoginOverlay').wait_for(state='hidden', timeout=10000)


def main():
    report = {'cases': [], 'limitations': ['Isolated local server and test accounts only; no operating leaderboard was changed.']}
    process = None
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-ranking-browser-') as data:
            env = os.environ.copy(); env['BOLTAENGI_QA_DATA'] = data
            process = subprocess.Popen(['node', str(ROOT / 'qa' / 'isolated-server.mjs')], cwd=ROOT, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            lines = queue.Queue(); threading.Thread(target=lambda: lines.put(process.stdout.readline()), daemon=True).start()
            first = lines.get(timeout=25).strip()
            if not re.fullmatch(r'QA_PORT=\d+', first): raise RuntimeError('Isolated server did not start')
            base = 'http://127.0.0.1:' + first.split('=')[1] + '/'
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, executable_path=support.CHROME,
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking'])
                contexts = [support.new_context(browser, base) for _ in range(3)]
                host, guest, newcomer = [ctx.new_page() for ctx in contexts]
                errors = []
                for page in (host, guest, newcomer): page.on('pageerror', lambda exc: errors.append(str(exc).splitlines()[0]))
                try:
                    login(host, base, 'rankhost')
                    login(guest, base, 'rankguest')
                    login(newcomer, base, 'ranknew')
                    newcomer.locator('#verifiedRankOpenBtn').click()
                    newcomer.get_by_text('아직 집계된 온라인 대전이 없습니다.', exact=True).wait_for(state='visible', timeout=15000)
                    assert 'ranknew' not in newcomer.locator('#verifiedRankList').inner_text()
                    newcomer.locator('#verifiedRankCloseBtn').click()
                    report['cases'].append({'name': 'unplayed_not_ranked', 'status': 'PASS'})
                    host.locator('#heroCard2v2').click()
                    host.wait_for_function("() => /^[A-Z0-9]{6}$/.test(document.querySelector('#duoCodeDisplay').textContent.trim())", timeout=20000)
                    code = host.locator('#duoCodeDisplay').inner_text().strip()
                    guest.goto(base + '?party=' + code, wait_until='domcontentloaded', timeout=45000)
                    host.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=25000)
                    guest.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=25000)
                    guest.locator('#backToLobbyBtn').click()
                    host.locator('#gameOverModal:not(.hidden)').wait_for(state='visible', timeout=20000)
                    host.locator('#modalLobbyBtn').click()
                    host.locator('#verifiedRankOpenBtn').click()
                    host.get_by_text('내 순위 1위', exact=False).wait_for(state='visible', timeout=15000)
                    rows = host.locator('#verifiedRankList').inner_text()
                    assert 'rankhost' in rows and 'rankguest' in rows and 'ranknew' not in rows
                    host.screenshot(path=str(OUT / 'online_ranking_915x412.png'))
                    host.set_viewport_size({'width': 740, 'height': 360})
                    host.wait_for_timeout(200)
                    layout = host.evaluate("""() => {
                      const card=document.querySelector('#verifiedRankModal .modal-card').getBoundingClientRect();
                      const controls=[...document.querySelectorAll('#verifiedRankModal button')];
                      return {left:card.left,right:card.right,top:card.top,bottom:card.bottom,
                        clipped:controls.some(e => {const r=e.getBoundingClientRect(); return r.left<card.left || r.right>card.right || r.top<card.top || r.bottom>card.bottom;}),
                        wrapped:controls.some(e => {const r=document.createRange(); r.selectNodeContents(e); return r.getClientRects().length > 1;})};
                    }""")
                    assert layout['left'] >= 0 and layout['right'] <= 740 and layout['top'] >= 0 and layout['bottom'] <= 360 and not layout['clipped'] and not layout['wrapped'], f'ranking layout: {layout}'
                    host.screenshot(path=str(OUT / 'online_ranking_740x360.png'))
                    report['cases'].append({'name': 'server_result_and_my_rank', 'status': 'PASS'})
                    host.locator('#verifiedRankCloseBtn').click()
                    host.locator('#heroCardSchool').click()
                    host.get_by_text('연습 상대는 AI입니다.', exact=False).wait_for(state='visible', timeout=10000)
                    ai_rows = host.locator('#schoolTopList').inner_text()
                    assert '연습 AI' in ai_rows and '위' not in ai_rows and '점' not in ai_rows
                    report['cases'].append({'name': 'ai_practice_not_fake_online_ranking', 'status': 'PASS'})
                    assert not errors, f'browser errors: {errors}'
                finally:
                    for ctx in contexts: ctx.close()
                    browser.close()
    except Exception as exc:
        report['cases'].append({'name': 'browser_flow', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:250]})
    finally:
        if process and process.poll() is None:
            process.terminate(); process.wait(timeout=10)
        (OUT / 'ranking-browser-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / 'ranking-browser-results.json'), flush=True)
    return 0 if report['cases'] and all(c['status'] == 'PASS' for c in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
