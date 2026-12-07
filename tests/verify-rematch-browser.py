"""Two isolated browser players exercise a real match and rematch decisions."""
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
THREE = Path(os.environ['BOLTAENGI_THREE_DIR']).resolve()
CHROME = os.environ.get('BATTLE_CHROMIUM_PATH', r'C:\Program Files\Google\Chrome\Application\chrome.exe')
CDN = 'https://cdn.jsdelivr.net/npm/three@0.164.1/'


def new_context(browser, base):
    context = browser.new_context(viewport={'width': 915, 'height': 412}, is_mobile=True, has_touch=True)
    def route_local(route):
        url = route.request.url
        if url.startswith(base):
            return route.continue_()
        if url.startswith(CDN):
            path = (THREE / url[len(CDN):].split('?', 1)[0]).resolve()
            if path.is_relative_to(THREE) and path.is_file():
                return route.fulfill(path=str(path), content_type='application/javascript',
                                     headers={'Access-Control-Allow-Origin': '*'})
        return route.abort()
    context.route('**/*', route_local)
    return context


def login_locally(page, base, nickname):
    page.goto(base, wait_until='domcontentloaded', timeout=20000)
    page.locator('#socialLoginOverlay').wait_for(state='visible', timeout=30000)
    page.locator('.social-oauth-btn[data-provider="google"]').click()
    if page.locator('#socialStepNickname').is_visible():
        page.locator('#socialLoginSchoolInput').fill(nickname)
        page.locator('#socialConfirmNickBtn').click()
    page.locator('#socialLoginOverlay').wait_for(state='hidden', timeout=10000)


def set_self_shot(page):
    page.locator('#shellCycleBtn').click(timeout=10000)
    page.locator('[data-shell="MEGA_MOCHI_NUKE"]').click(timeout=10000)
    box = page.locator('#gameCanvas').bounding_box()
    x, y = box['x'] + box['width'] * .5, box['y'] + box['height'] * .35
    cdp = page.context.new_cdp_session(page)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x - 1, 'y': y + 35}]})
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchCancel', 'touchPoints': []})
    page.locator('#powerRange').evaluate("el => { el.value = '15'; el.dispatchEvent(new Event('input', {bubbles:true})); }")
    shot = (page.locator('#angleValueText').inner_text(), page.locator('#powerValueText').inner_text())
    page.locator('#fireActionBtn').click(timeout=10000)
    return shot


def finish_match(host, guest):
    deadline = time.monotonic() + 100
    last_turn = ''
    shots = 0
    while time.monotonic() < deadline:
        if host.locator('#gameOverModal:not(.hidden)').is_visible() and guest.locator('#gameOverModal:not(.hidden)').is_visible():
            return shots
        turn = host.locator('#turnTimelineBadge').inner_text()
        turn_id = re.search(r'T\d+', turn)
        turn_id = turn_id.group(0) if turn_id else ''
        if turn_id and turn_id != last_turn:
            for page in (host, guest):
                button = page.locator('#fireActionBtn')
                if button.is_enabled() and '볼살 발사' in button.inner_text():
                    angle, power = set_self_shot(page)
                    if shots == 0:
                        previous = page.locator('#prevShotText')
                        previous.wait_for(state='visible', timeout=10000)
                        assert angle in previous.inner_text() and power in previous.inner_text(), 'online previous shot did not match the accepted aim'
                    last_turn = turn_id
                    shots += 1
                    break
        host.wait_for_timeout(150)
    raise AssertionError(f'isolated match did not end after {shots} UI shots')


def main():
    errors = []
    leave_requests = []
    stage = 'startup'
    process = None
    report = {'cases': [], 'limitations': ['Local headless Chrome; no real phone or production server.',
              'Normal match ended through UI-controlled shots; local test identities only.']}
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-rematch-data-') as data:
            env = os.environ.copy()
            env['BOLTAENGI_QA_DATA'] = data
            process = subprocess.Popen(['node', str(ROOT / 'qa' / 'isolated-server.mjs')], cwd=ROOT,
                env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8',
                errors='replace', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            lines = queue.Queue()
            threading.Thread(target=lambda: lines.put(process.stdout.readline()), daemon=True).start()
            first = lines.get(timeout=25).strip()
            if not re.fullmatch(r'QA_PORT=\d+', first):
                raise RuntimeError('Isolated server did not start')
            base = 'http://127.0.0.1:' + first.split('=')[1] + '/'
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, executable_path=CHROME,
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking'])
                hctx, gctx = new_context(browser, base), new_context(browser, base)
                host, guest = hctx.new_page(), gctx.new_page()
                host.on('pageerror', lambda e: errors.append(str(e).splitlines()[0]))
                guest.on('pageerror', lambda e: errors.append(str(e).splitlines()[0]))
                for label, page in (('host', host), ('guest', guest)):
                    page.on('request', lambda req, who=label: leave_requests.append(who) if '/leave' in req.url else None)
                try:
                    stage = 'join_and_finish'
                    login_locally(host, base, 'qahost')
                    login_locally(guest, base, 'qaguest')
                    host.locator('[data-map="bridge"]').click()
                    host.locator('#heroCard2v2').click()
                    host.wait_for_function("""() => /^[A-Z0-9]{6}$/.test(document.querySelector('#duoCodeDisplay').textContent.trim())""", timeout=15000)
                    code = host.locator('#duoCodeDisplay').inner_text().strip()
                    guest.goto(base + '?party=' + code, wait_until='domcontentloaded')
                    host.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
                    guest.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
                    shots = finish_match(host, guest)
                    report['cases'].append({'name': 'normal_match_finished', 'status': 'PASS', 'shots': shots})
                    stage = 'decline'
                    host.locator('#modalRestartBtn').click()
                    guest.get_by_text('상대가 재대전을 요청했습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    guest.locator('#rematchDeclineBtn').click()
                    host.get_by_text('재대전 요청이 거절되었습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    report['cases'].append({'name': 'decline', 'status': 'PASS'})
                    stage = 'no_response'
                    host.locator('#modalRestartBtn').click()
                    guest.get_by_text('상대가 재대전을 요청했습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    host.get_by_text('응답이 없어', exact=False).wait_for(state='visible', timeout=30000)
                    assert host.locator('#gameOverModal').is_visible() and guest.locator('#gameOverModal').is_visible()
                    host.screenshot(path=str(OUT / 'rematch_timeout.png'))
                    report['cases'].append({'name': 'no_response', 'status': 'PASS'})
                    stage = 'reload_guest'
                    guest.reload(wait_until='domcontentloaded')
                    guest.locator('#gameOverModal:not(.hidden)').wait_for(state='visible', timeout=20000)
                    guest.wait_for_timeout(1000)
                    assert not leave_requests, f'Reload left the room: {leave_requests}'
                    assert guest.evaluate("Boolean(sessionStorage.getItem('boltaengi_online_session_v1'))")
                    stage = 'host_requests_after_reload'
                    host.locator('#modalRestartBtn').click()
                    stage = 'guest_receives_after_reload'
                    guest.get_by_text('상대가 재대전을 요청했습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    stage = 'guest_accepts_after_reload'
                    guest.locator('#modalRestartBtn').click()
                    host.locator('#gameOverModal').wait_for(state='hidden', timeout=15000)
                    guest.locator('#gameOverModal').wait_for(state='hidden', timeout=15000)
                    sessions = [p.evaluate("JSON.parse(sessionStorage.getItem('boltaengi_online_session_v1') || 'null')") for p in (host, guest)]
                    assert all(s and s.get('matchNumber') == 2 for s in sessions)
                    assert sessions[0]['roomId'] == sessions[1]['roomId'] and sessions[0]['slot'] != sessions[1]['slot']
                    assert all(p.locator('#prevShotText').is_hidden() for p in (host, guest)), 'previous shot was not reset for the new match'
                    host.screenshot(path=str(OUT / 'rematch_accepted.png'))
                    report['cases'].append({'name': 'mutual_accept_after_reload', 'status': 'PASS', 'round': 2})
                    stage = 'opponent_left'
                    guest.locator('#backToLobbyBtn').click()
                    host.get_by_text('상대가 대전을 나가', exact=False).wait_for(state='visible', timeout=15000)
                    assert host.locator('#modalRestartBtn').is_disabled()
                    host.screenshot(path=str(OUT / 'rematch_opponent_left.png'))
                    report['cases'].append({'name': 'opponent_left', 'status': 'PASS'})
                    if errors:
                        raise AssertionError('Browser page error: ' + errors[0])
                except Exception:
                    report['failure_stage'] = stage
                    report['leave_requests'] = leave_requests
                    report['ui_at_failure'] = {}
                    for label, page in (('host', host), ('guest', guest)):
                        try:
                            report['ui_at_failure'][label] = page.evaluate("""() => {
                                const button = document.querySelector('#modalRestartBtn');
                                const status = document.querySelector('#rematchStatus');
                                const session = JSON.parse(sessionStorage.getItem('boltaengi_online_session_v1') || 'null');
                                return {buttonText: button?.textContent, disabled: button?.disabled,
                                    status: status?.textContent, hasSession: !!session,
                                    matchNumber: session?.matchNumber};
                            }""")
                            page.screenshot(path=str(OUT / f'{label}_failure.png'))
                        except Exception as detail:
                            report['ui_at_failure'][label] = {'error': str(detail).splitlines()[0][:150]}
                    raise
                finally:
                    hctx.close()
                    gctx.close()
                    browser.close()
            process.terminate()
            process.wait(timeout=10)
            process = None
    except Exception as exc:
        report['cases'].append({'name': 'browser_flow', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:250]})
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        report['page_errors'] = errors
        (OUT / 'rematch-browser-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / 'rematch-browser-results.json'), flush=True)
    return 0 if report['cases'] and all(c['status'] == 'PASS' for c in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
