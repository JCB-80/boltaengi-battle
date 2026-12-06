"""Opt-in two-way voice in isolated Chrome using fake media devices only."""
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

MEDIA_HOOK = """(() => {
  window.__qaMediaCalls = 0; window.__qaStreams = []; window.__qaPeers = []; window.__qaDenyNext = false;
  window.__qaDeferNext = false; window.__qaReleaseMedia = null;
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (...args) => {
    window.__qaMediaCalls++;
    if (window.__qaDenyNext) { window.__qaDenyNext = false; throw new DOMException('denied', 'NotAllowedError'); }
    const stream = await get(...args); window.__qaStreams.push(stream);
    if (window.__qaDeferNext) {
      window.__qaDeferNext = false;
      await new Promise(resolve => { window.__qaReleaseMedia = resolve; });
    }
    return stream;
  };
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = function(...args) { const pc = new Original(...args); window.__qaPeers.push(pc); return pc; };
  window.RTCPeerConnection.prototype = Original.prototype;
})();"""


def login(page, base, name):
    page.goto(base, wait_until='domcontentloaded', timeout=45000)
    page.locator('#socialLoginOverlay').wait_for(state='visible', timeout=30000)
    page.locator('#socialLoginSchoolInput').fill(name)
    page.locator('.social-oauth-btn[data-provider="google"]').click()
    page.locator('#socialLoginOverlay').wait_for(state='hidden', timeout=10000)


def main():
    report = {'cases': [], 'limitations': ['Fake microphone and muted headless Chrome on one PC; no physical microphone, phone or production server.',
        'Wi-Fi/LTE and TURN connectivity are not verified.']}
    process = None; stage = 'startup'; host = guest = None
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-voice-browser-') as data:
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
                    args=['--enable-unsafe-swiftshader', '--disable-background-networking',
                          '--use-fake-device-for-media-stream', '--mute-audio'])
                contexts = [support.new_context(browser, base) for _ in range(3)]
                for ctx in contexts: ctx.grant_permissions(['microphone'], origin=base.rstrip('/'))
                host, guest, solo = [ctx.new_page() for ctx in contexts]
                errors = []
                for page in (host, guest, solo):
                    page.add_init_script(MEDIA_HOOK)
                    page.on('pageerror', lambda exc: errors.append(str(exc).splitlines()[0]))
                try:
                    stage = 'solo_has_no_voice'
                    login(solo, base, 'voicesolo')
                    solo.locator('#heroCard1v1').click()
                    solo.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=20000)
                    assert solo.locator('#voiceOpenBtn').is_hidden()
                    assert solo.evaluate('window.__qaMediaCalls') == 0
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    stage = 'join_room'
                    login(host, base, 'voicehost')
                    login(guest, base, 'voiceguest')
                    host.locator('#heroCard2v2').click()
                    host.wait_for_function("() => /^[A-Z0-9]{6}$/.test(document.querySelector('#duoCodeDisplay').textContent.trim())", timeout=20000)
                    code = host.locator('#duoCodeDisplay').inner_text().strip()
                    guest.goto(base + '?party=' + code, wait_until='domcontentloaded', timeout=45000)
                    for page in (host, guest):
                        page.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=25000)
                        page.locator('#voiceOpenBtn').wait_for(state='visible', timeout=10000)
                        assert page.evaluate('window.__qaMediaCalls') == 0
                    report['cases'].append({'name': 'default_off', 'status': 'PASS'})
                    stage = 'permission_denied'
                    guest.locator('#voiceOpenBtn').click()
                    guest.evaluate('window.__qaDenyNext = true')
                    guest.locator('#voiceJoinBtn').click()
                    guest.get_by_text('마이크 권한을 허용하지 않았습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    assert guest.evaluate('window.__qaStreams.length') == 0
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    stage = 'two_way_audio'
                    host.locator('#voiceOpenBtn').click()
                    host.locator('#voiceJoinBtn').click()
                    guest.locator('#voiceJoinBtn').click()
                    for page in (host, guest):
                        page.wait_for_function("() => window.__qaPeers.some(pc => pc.connectionState === 'connected')", timeout=30000)
                        page.wait_for_function("""async () => {
                          for (const pc of window.__qaPeers) {
                            const stats = await pc.getStats(); let sent = false, received = false;
                            stats.forEach(s => { if (s.type === 'outbound-rtp' && s.kind === 'audio' && s.bytesSent > 0) sent = true;
                              if (s.type === 'inbound-rtp' && s.kind === 'audio' && s.bytesReceived > 0) received = true; });
                            if (sent && received) return true;
                          } return false;
                        }""", timeout=30000)
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    host.set_viewport_size({'width': 740, 'height': 360})
                    host.wait_for_timeout(250)
                    layout = host.evaluate("""() => {
                      const r=document.querySelector('#voiceModal .modal-card').getBoundingClientRect();
                      const buttons=[...document.querySelectorAll('#voiceModal button')].filter(e => e.offsetParent);
                      return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,
                        wrapped:buttons.some(e => {const range=document.createRange(); range.selectNodeContents(e); return range.getClientRects().length > 1;}),
                        clipped: [...buttons, document.querySelector('#voiceReportReason')].some(e => {
                          const b=e.getBoundingClientRect(); return b.top < r.top || b.bottom > r.bottom || b.left < r.left || b.right > r.right; })};
                    }""")
                    assert layout['left'] >= 0 and layout['right'] <= 740 and layout['top'] >= 0 and layout['bottom'] <= 360 and not layout['wrapped'] and not layout['clipped'], f'voice panel layout: {layout}'
                    host.screenshot(path=str(OUT / 'voice_740x360.png'))
                    host.set_viewport_size({'width': 915, 'height': 412})
                    host.screenshot(path=str(OUT / 'voice_915x412.png'))
                    report['cases'].append({'name': 'voice_layout', 'status': 'PASS', 'layout': layout})
                    stage = 'mute_block_report'
                    host.locator('#voiceMuteBtn').click()
                    assert host.evaluate('window.__qaStreams.at(-1).getAudioTracks()[0].enabled') is False
                    host.locator('[data-voice-slot="1"] [data-action="block"]').click()
                    host.get_by_text('차단됨', exact=False).wait_for(state='visible', timeout=10000)
                    for page in (host, guest):
                        page.wait_for_function("() => window.__qaPeers.length > 0 && window.__qaPeers.every(pc => pc.connectionState === 'closed')", timeout=10000)
                    host.locator('#voiceReportReason').select_option('OTHER')
                    host.locator('[data-voice-slot="1"] [data-action="report"]').click()
                    host.get_by_text('신고가 접수되었습니다.', exact=False).wait_for(state='visible', timeout=10000)
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    stage = 'leave_stops_microphone'
                    guest.locator('#voiceCloseBtn').click()
                    guest.locator('#backToLobbyBtn').click()
                    guest.wait_for_function("() => window.__qaStreams.every(s => s.getTracks().every(t => t.readyState === 'ended'))", timeout=10000)
                    host.wait_for_function("() => window.__qaStreams.every(s => s.getTracks().every(t => t.readyState === 'ended'))", timeout=10000)
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    stage = 'late_permission_after_leaving'
                    host.locator('#modalLobbyBtn').click()
                    old_code = code
                    host.locator('#heroCard2v2').click()
                    host.wait_for_function("old => { const value=document.querySelector('#duoCodeDisplay').textContent.trim(); return /^[A-Z0-9]{6}$/.test(value) && value !== old; }", arg=old_code, timeout=20000)
                    code = host.locator('#duoCodeDisplay').inner_text().strip()
                    guest.goto(base + '?party=' + code, wait_until='domcontentloaded', timeout=45000)
                    host.locator('#voiceOpenBtn').wait_for(state='visible', timeout=25000)
                    host.locator('#voiceOpenBtn').click()
                    host.evaluate('window.__qaDeferNext = true')
                    host.locator('#voiceJoinBtn').click()
                    host.wait_for_function("() => typeof window.__qaReleaseMedia === 'function'", timeout=15000)
                    host.locator('#voiceCloseBtn').click()
                    host.locator('#backToLobbyBtn').click()
                    host.evaluate('window.__qaReleaseMedia()')
                    host.wait_for_function("() => window.__qaStreams.every(s => s.getTracks().every(t => t.readyState === 'ended'))", timeout=10000)
                    report['cases'].append({'name': stage, 'status': 'PASS'})
                    assert not errors, f'browser errors: {errors}'
                except Exception:
                    for label, page in (('host', host), ('guest', guest)):
                        try: page.screenshot(path=str(OUT / f'{label}_failure.png'))
                        except Exception: pass
                    raise
                finally:
                    for ctx in contexts: ctx.close()
                    browser.close()
    except Exception as exc:
        report['cases'].append({'name': stage, 'status': 'FAIL', 'error': str(exc).splitlines()[0][:250]})
    finally:
        if process and process.poll() is None: process.terminate(); process.wait(timeout=10)
        (OUT / 'voice-browser-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / 'voice-browser-results.json'), flush=True)
    return 0 if report['cases'] and all(c['status'] == 'PASS' for c in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
