"""Capture the same local battle fixtures before/after a renderer-only change.

The browser serves the real app with a QA-only reference to its engine and
renderer appended in memory. No production server or profile is used.
"""
import importlib.util
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ['BOLTAENGI_QA_OUT'])
STAGE = os.environ['BOLTAENGI_CAPTURE_STAGE']
spec = importlib.util.spec_from_file_location('rematch_browser', ROOT / 'tests' / 'verify-rematch-browser.py')
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)

INIT = """(() => {
  let seed = 123456789;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  window.__setBattleSeed = value => { seed = value >>> 0; };
  window.requestAnimationFrame = () => 1;
  window.cancelAnimationFrame = () => {};
})();"""

SCENE = """({kind}) => {
  const {engine, renderer: r} = window.__battleVisualQA;
  const actor = engine.carts.find(c => c.controller === 'human');
  if (!actor) throw new Error('No local actor in fixture');
  r.resize();
  r.camera.position.copy(r.baseCamPos);
  r.shake = 0; r.flashAlpha = 0; r.terrainJiggle = 0; r.bungeeZoomTimer = 0;
  r.time = 10;
  actor.aimElevation = 34; actor.aimPower = 70; actor.facing = 1;
  engine.wind = 0; engine.weather = 'CLEAR';
  engine.notifyHud();
  const ground = engine.terrain.findTopSurface(800);
  if (!Number.isFinite(ground)) throw new Error('Fixture terrain has no ground');
  const trail = Array.from({length: 12}, (_, i) => ({x: 602 + i * 18, y: ground - 11 - Math.sin(i / 11 * Math.PI) * 10}));
  const shot = {id: 'qa-flight', ownerId: 'qa', shellKey: 'ACORN_SPLIT',
    x: trail.at(-1).x, y: trail.at(-1).y, vx: 8, vy: 2, active: true, trail, isUltimate: false};
  const shockwave = {x: 800, y: ground, r: 42, maxR: 80, alpha: 0.84, color: '#FFF1D5'};
  const particles = [
    {x: 786, y: ground - 10, size: 6, color: '#FDE68A', life: 22, maxLife: 30},
    {x: 811, y: ground - 18, size: 5, color: '#FFF1F2', life: 23, maxLife: 30},
    {x: 823, y: ground - 6, size: 5, color: '#FB7185', life: 20, maxLife: 30},
  ];
  const state = {terrain: engine.terrain, structures: engine.structures, carts: engine.carts,
    activeActor: actor, phase: kind === 'aim' ? 'AIM' : 'FLIGHT',
    dragState: {active: kind === 'aim', currentX: actor.x - 50, currentY: actor.y + 30},
    projectiles: kind === 'flight' ? [shot] : [],
    shockwaves: kind === 'impact' ? [shockwave] : [], particles: kind === 'impact' ? particles : [],
    floatingTexts: [], tacticalPings: [], wind: 0, weather: 'CLEAR'};
  window.__battleVisualState = state;
  const arcs = [];
  const ctx = r.ctx, originalArc = ctx.arc;
  ctx.arc = function(x, y, radius, ...rest) { arcs.push({x, y, radius}); return originalArc.call(this, x, y, radius, ...rest); };
  try { r.render(state); } finally { ctx.arc = originalArc; }
  const project = (x, y, z) => {
    const v = r.camera.position.clone().set((x - 800) * .02, (450 - y) * .02, z).project(r.camera);
    return {x: (v.x + 1) * r.viewW / 2, y: (1 - v.y) * r.viewH / 2};
  };
  const sample = point => {
    const px = Math.round(point.x), py = Math.round(point.y);
    if (px < 2 || py < 2 || px >= r.viewW - 2 || py >= r.viewH - 2) return false;
    const ratio = r.canvas.width / r.viewW;
    const data = ctx.getImageData(Math.round((px - 2) * ratio), Math.round((py - 2) * ratio), Math.max(1, Math.round(5 * ratio)), Math.max(1, Math.round(5 * ratio))).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] >= 64) return true;
    return false;
  };
  const impactCenter = project(shockwave.x, shockwave.y, .25);
  const impactEdge = project(shockwave.x + shockwave.r, shockwave.y, .25);
  const trailSamples = trail.slice(1, -1).map(p => sample(project(p.x, p.y, 1.05)));
  const top = document.querySelector('#topScorePill').getBoundingClientRect();
  const fire = document.querySelector('#fireActionBtn').getBoundingClientRect();
  return {ground, impactCenter, impactRadius: Math.abs(impactEdge.x - impactCenter.x),
    impactArc: kind === 'impact' ? arcs[0] : null, trailSamples: kind === 'flight' ? trailSamples : [],
    hud: {top: {x:top.x,y:top.y,width:top.width,height:top.height},
          fire: {x:fire.x,y:fire.y,width:fire.width,height:fire.height}}};
}"""

ONLINE_SCENE = """() => {
  const {renderer: r} = window.__battleVisualQA;
  const state = {...window.__battleVisualState, shockwaves: [], particles: [], floatingTexts: [],
    phase: 'FLIGHT', dragState: {active: false}};
  const ground = state.terrain.findTopSurface(800);
  const positions = Array.from({length: 9}, (_, i) => ({x: 625 + i * 20, y: ground - 22}));
  // The server sends a fresh projectile object on each snapshot, with the same id.
  for (const pos of positions) {
    state.projectiles = [{id: 17, ownerId: 'slot_0', shellKey: 'ACORN_SPLIT',
      x: pos.x, y: pos.y, vx: 8, vy: 0, active: true, trail: [], isUltimate: false}];
    r.render(state);
  }
  window.__battleOnlineVisualState = state;
  const sample = p => {
    const v = r.camera.position.clone().set((p.x - 800) * .02, (450 - p.y) * .02, 1.05).project(r.camera);
    const x = Math.round((v.x + 1) * r.viewW / 2), y = Math.round((1 - v.y) * r.viewH / 2);
    const pixels = r.ctx.getImageData(x - 2, y - 2, 5, 5).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] >= 64) return true;
    return false;
  };
  window.__battleOnlineSamples = positions.slice(1, -1);
  return {visibleSamples: window.__battleOnlineSamples.map(sample)};
}"""

ONLINE_CLEAR = """() => {
  const {renderer: r} = window.__battleVisualQA;
  const state = {...window.__battleOnlineVisualState, projectiles: []};
  r.render(state);
  const samples = window.__battleOnlineSamples.map(p => {
    const v = r.camera.position.clone().set((p.x - 800) * .02, (450 - p.y) * .02, 1.05).project(r.camera);
    const x = Math.round((v.x + 1) * r.viewW / 2), y = Math.round((1 - v.y) * r.viewH / 2);
    const pixels = r.ctx.getImageData(x - 2, y - 2, 5, 5).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] >= 64) return true;
    return false;
  });
  return {visibleSamplesAfterClear: samples, remainingTracks: r.visualProjectileTrails.size};
}"""


def main():
    report = {'stage': STAGE, 'cases': [], 'limitations': [
        'Deterministic in-memory scene uses the real renderer and fixed projectile/impact state.',
        'It is a local headless browser, not physical touch or a production server.']}
    proc = None
    try:
        with tempfile.TemporaryDirectory(prefix='boltaengi-visual-data-') as data:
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
                    for width, height in ((740, 360), (915, 412)):
                        context = browser.new_context(viewport={'width': width, 'height': height},
                            device_scale_factor=1, is_mobile=True, has_touch=True)
                        def route_local(route):
                            url = route.request.url
                            if url.startswith(base):
                                if urlsplit(url).path == '/src/main.js':
                                    source = (ROOT / 'src' / 'main.js').read_text(encoding='utf-8')
                                    return route.fulfill(body=source + '\nwindow.__battleVisualQA = {engine, renderer};\n',
                                                         content_type='application/javascript')
                                return route.continue_()
                            if url.startswith(support.CDN):
                                path = (support.THREE / url[len(support.CDN):].split('?', 1)[0]).resolve()
                                if path.is_relative_to(support.THREE) and path.is_file():
                                    return route.fulfill(path=str(path), content_type='application/javascript',
                                                         headers={'Access-Control-Allow-Origin': '*'})
                            return route.abort()
                        context.route('**/*', route_local)
                        page = context.new_page()
                        page.add_init_script(INIT)
                        errors = []
                        page.on('pageerror', lambda exc: errors.append(str(exc).splitlines()[0]))
                        try:
                            support.login_locally(page, base, f'qa{width}')
                            page.add_style_tag(content='*, *::before, *::after { animation: none !important; transition: none !important; }')
                            page.locator('[data-map="bridge"]').click()
                            page.evaluate("""() => { window.__setBattleSeed(20261206); document.querySelector('#heroCard1v1').click(); }""")
                            page.locator('#gameScreen:not(.hidden)').wait_for(state='visible', timeout=15000)
                            page.wait_for_function("() => window.__battleVisualQA?.engine?.carts?.length >= 2", timeout=10000)
                            page.wait_for_timeout(1200)
                            page.evaluate(SCENE, {'kind': 'aim'})
                            page.wait_for_timeout(800)
                            for kind in ('aim', 'flight', 'impact'):
                                metrics = page.evaluate(SCENE, {'kind': kind})
                                page.screenshot(path=str(OUT / f'{STAGE}_{width}x{height}_{kind}.png'))
                                case = {'name': f'{width}x{height}_{kind}', 'status': 'PASS', **metrics}
                                if STAGE == 'after' and kind == 'flight':
                                    assert sum(metrics['trailSamples']) >= 7, f'flight trail lacks visible overlay samples: {metrics}'
                                if STAGE == 'after' and kind == 'impact':
                                    arc, center = metrics['impactArc'], metrics['impactCenter']
                                    assert arc and abs(arc['x'] - center['x']) < 2 and abs(arc['y'] - center['y']) < 2, f'impact is not aligned: {metrics}'
                                    assert abs(arc['radius'] - metrics['impactRadius']) < 2, f'impact radius is not projected: {metrics}'
                                report['cases'].append(case)
                            if STAGE == 'after':
                                online = page.evaluate(ONLINE_SCENE)
                                page.screenshot(path=str(OUT / f'{STAGE}_{width}x{height}_online_flight.png'))
                                assert sum(online['visibleSamples']) >= 5, f'online snapshot trail missing: {online}'
                                cleared = page.evaluate(ONLINE_CLEAR)
                                assert cleared['remainingTracks'] == 0 and not any(cleared['visibleSamplesAfterClear']), f'online trail was not cleared: {cleared}'
                                report['cases'].append({'name': f'{width}x{height}_online_trail', 'status': 'PASS', **online, **cleared})
                            assert not errors, f'browser errors: {errors}'
                        except Exception as exc:
                            page.screenshot(path=str(OUT / f'{STAGE}_{width}x{height}_failure.png'))
                            report['cases'].append({'name': f'{width}x{height}', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:300], 'page_errors': errors})
                        finally:
                            context.close()
                finally:
                    browser.close()
    except Exception as exc:
        report['cases'].append({'name': 'setup', 'status': 'FAIL', 'error': str(exc).splitlines()[0][:300]})
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
        (OUT / f'{STAGE}_results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=True), flush=True)
        print('QA_RESULTS=' + str(OUT / f'{STAGE}_results.json'), flush=True)
    return 0 if report['cases'] and all(c['status'] == 'PASS' for c in report['cases']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
