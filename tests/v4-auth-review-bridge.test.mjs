import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function installBrowserShims({ bridge = null } = {}) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  globalThis.window = bridge ? { ...bridge } : {};
  return store;
}

test('v4: 로그인은 Google·Apple·카카오 3종뿐이고 게스트 모드가 없다', async () => {
  installBrowserShims();
  const auth = await import('../src/authBridge.js');
  assert.deepEqual(auth.AUTH_PROVIDERS, ['google', 'apple', 'kakao']);
  const html = read('index.html');
  assert.equal(/게스트로 시작|게스트 모드|Guest|guest로/i.test(html), false, '게스트 로그인 없음');
  assert.equal((html.match(/class="social-oauth-btn /g) || []).length, 3, '소셜 버튼 3개');
  assert.equal(/social-oauth-btn naver/.test(html), false, '네이버 제거');
  const src = read('src/authBridge.js');
  assert.equal(/게스트/.test(src.replace(/게스트 없음|게스트 모드 없음/g, '')), false);
  assert.match(src, /no_bridge/, '브리지가 없으면 가짜 계정을 만들지 않고 실패를 돌려준다');
});

test('v4: 브리지가 없으면 로그인은 실패하고 계정을 만들지 않는다', async () => {
  const store = installBrowserShims();
  const auth = await import('../src/authBridge.js');
  const res = await auth.signIn('google');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'no_bridge');
  assert.equal(store.size, 0, 'localStorage에 계정을 만들지 않는다');
  assert.equal(auth.hasAuthBridge(), false);
  assert.equal(auth.isProviderConfigured('google'), false);
});

test('v4: 같은 계정(provider:uid)으로 다시 로그인하면 닉네임을 되살린다(기기 변경 훅)', async () => {
  const state = { resolver: null };
  installBrowserShims({
    bridge: {
      BoltaengAuth: {
        isConfigured: (p) => p === 'google',
        signIn: async (provider) => JSON.stringify(state.resolver(provider)),
      },
    },
  });
  const auth = await import('../src/authBridge.js');
  state.resolver = () => ({ ok: true, provider: 'google', uid: 'uid-1', email: 'user@example.com' });
  const first = await auth.signIn('google');
  assert.equal(first.ok, true);
  assert.equal(first.returning, false);
  const account = { provider: first.provider, uid: first.uid, nickname: '번지스나이퍼', accountLabel: 'us***@example.com' };
  auth.upsertAccount(account);
  auth.saveSession({ ...account, userId: 'google_uid-1', loggedInAt: Date.now() });

  // 새 기기라고 가정: 세션만 지우고 다시 로그인하면 저장된 닉네임이 돌아온다
  auth.clearSession();
  state.resolver = () => ({ ok: true, provider: 'google', uid: 'uid-1' });
  const second = await auth.signIn('google');
  assert.equal(second.ok, true);
  assert.equal(second.returning, true);
  assert.equal(second.savedNickname, '번지스나이퍼');

  // 다른 계정은 새 닉네임을 받아야 한다
  state.resolver = () => ({ ok: true, provider: 'google', uid: 'uid-2' });
  const third = await auth.signIn('google');
  assert.equal(third.returning, false);
});

test('v4: provider 미설정은 정직하게 not_configured로 돌려준다', async () => {
  installBrowserShims({
    bridge: {
      BoltaengAuth: {
        isConfigured: (p) => p === 'google',
        signIn: async (provider) => JSON.stringify({ ok: false, provider, code: 'not_configured', message: 'nope' }),
      },
    },
  });
  const auth = await import('../src/authBridge.js');
  const res = await auth.signIn('kakao');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'not_configured');
  assert.match(res.error, /카카오/);
});

test('v4: 닉네임은 계정별로 중복을 막고 2~16자로 줄인다', async () => {
  installBrowserShims();
  const auth = await import('../src/authBridge.js');
  assert.equal(auth.sanitizeNickname('  번지   마스터  '), '번지 마스터');
  auth.upsertAccount({ provider: 'google', uid: 'a', nickname: '모찌킹' });
  assert.equal(auth.nicknameTaken('모찌킹'), true);
  assert.equal(auth.nicknameTaken('모찌킹', 'google:a'), false, '본인 닉네임은 통과');
  assert.equal(auth.nicknameTaken('다른이름'), false);
});
