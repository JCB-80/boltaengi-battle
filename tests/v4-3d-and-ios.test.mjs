import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('v4: 13종 .glb가 레지스트리·파일·용량 모두 일치한다', async () => {
  const reg = await import('../src/model3dRegistry.js');
  assert.equal(reg.MODEL3D_CHAR_IDS.length, 13, '13종');
  assert.ok(reg.MODEL3D_TOTAL_BYTES < 7 * 1024 * 1024, `총 용량 ${reg.MODEL3D_TOTAL_BYTES}B < 7MB`);
  for (const [charId, meta] of Object.entries(reg.MODEL3D_MODELS)) {
    const file = path.join(root, 'assets/models3d', meta.file);
    assert.ok(fs.existsSync(file), `${charId} 파일 존재`);
    const stat = fs.statSync(file);
    assert.equal(stat.size, meta.bytes, `${charId} 용량 일치`);
    const head = fs.readFileSync(file).subarray(0, 4).toString('ascii');
    assert.equal(head, 'glTF', `${charId} glb 시그니처`);
    assert.equal(reg.model3dPath(charId), `./assets/models3d/${meta.file}`);
  }
  // 20종 중 3D가 없는 7종은 스프라이트 폴백
  const { CHARACTER_LIST } = await import('../src/config.js');
  const missing = CHARACTER_LIST.filter((c) => !reg.hasModel3D(c.id));
  assert.equal(missing.length, 7);
  assert.equal(reg.hasModel3D('M03_CLOUD'), false);
});

test('v4: 전투 렌더러는 3D 모델 위에 스프라이트 폴백을 남긴다', () => {
  const src = read('src/renderer3d.js');
  assert.match(src, /_attachModel3d\(/);
  assert.match(src, /_detachModel3d\(/);
  assert.match(src, /entry\.card\.visible = false/);
  assert.match(src, /entry\.card\.visible = true/, '모델이 없거나 끄면 스프라이트 복귀');
  assert.match(src, /setModels3dEnabled\(/);
  assert.match(src, /getModel3dStatus\(/);
  const loader = read('src/model3dLoader.js');
  assert.match(loader, /import\('three\/addons\/loaders\/GLTFLoader\.js'\)/, '필요할 때만 동적 import');
  assert.match(loader, /\.catch\(/, '로드 실패 시 null 폴백');
  assert.match(loader, /metalness = 0/, 'TRELLIS 기본 metallic 보정');
  assert.match(loader, /normalizeToUnit/, '높이 1 정규화');
});

test('v4: 로비에 3D 토글·도감이 있고 캐릭터 선택과 연결된다', () => {
  const html = read('index.html');
  assert.match(html, /id="model3dToggleBtn"/);
  assert.match(html, /id="model3dGalleryOpenBtn"/);
  assert.match(html, /id="model3dGalleryCanvas"/);
  const main = read('src/main.js');
  assert.match(main, /initModel3dUi\(renderer\)/);
  const css = read('styles/main.css');
  assert.match(css, /\.model3d-gallery-stage/);
  assert.match(css, /\.model3d-pick\.has-model/);
});

test('v4: iOS 프로젝트는 iPhone 전용(TARGETED_DEVICE_FAMILY = 1)이다', () => {
  const pbx = read('ios/BoltaengiBattle.xcodeproj/project.pbxproj');
  assert.equal(pbx.includes('TARGETED_DEVICE_FAMILY = "1,2"'), false, 'iPad 미지원');
  assert.equal((pbx.match(/TARGETED_DEVICE_FAMILY = 1;/g) || []).length, 2, '앱 타깃 Debug/Release 모두 1');
  assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = com\.boltaengi\.battle;/);
  assert.match(pbx, /INFOPLIST_FILE = BoltaengiBattle\/Info\.plist;/);
  assert.match(pbx, /CODE_SIGN_ENTITLEMENTS = BoltaengiBattle\/BoltaengiBattle\.entitlements;/);
  const plist = read('ios/BoltaengiBattle/Info.plist');
  assert.match(plist, /NSMicrophoneUsageDescription/);
  assert.match(plist, /UIInterfaceOrientationLandscapeLeft/);
  assert.equal(/UISupportedInterfaceOrientations~ipad/.test(plist), false);
  const privacy = read('ios/BoltaengiBattle/PrivacyInfo.xcprivacy');
  assert.match(privacy, /NSPrivacyAccessedAPICategoryUserDefaults/);
  assert.match(privacy, /NSPrivacyTracking<\/key>\s*<false\/>/);
  const scheme = read('ios/BoltaengiBattle.xcodeproj/xcshareddata/xcschemes/BoltaengiBattle.xcscheme');
  assert.match(scheme, /BoltaengiBattle\.app/);
});

test('v4: iOS 껍데기는 3종 로그인·확정형 결제·리뷰 브리지를 갖는다', () => {
  const shell = read('ios/BoltaengiBattle/GameViewController.swift');
  for (const name of ['boltaengAuth', 'boltaengBilling', 'boltaengReview']) {
    assert.ok(shell.includes(`add(self, name: "${name}")`), `${name} 핸들러`);
  }
  assert.match(shell, /BoltaengAuthConfigured/);
  const auth = read('ios/BoltaengiBattle/AuthBridge.swift');
  assert.match(auth, /ASAuthorizationAppleIDProvider/);
  assert.match(auth, /"google": false/, 'Google 미설정을 숨기지 않는다');
  assert.match(auth, /"kakao": false/);
  const billing = read('ios/BoltaengiBattle/BillingBridge.swift');
  for (const sku of ['boltaengi_starter_1900', 'boltaengi_adfree_4900', 'boltaengi_pass_6900']) {
    assert.ok(billing.includes(sku), sku);
  }
  assert.match(read('ios/BoltaengiBattle/ReviewBridge.swift'), /SKStoreReviewController|AppStore\.requestReview/);
});
