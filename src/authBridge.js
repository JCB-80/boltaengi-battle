// 소셜 로그인 브리지 — Google · Apple · 카카오 3종 전용, 게스트 모드 없음.
//
// 실제 OAuth는 네이티브 껍데기가 수행하고 결과만 돌려준다.
//  · Android: window.BoltaengAuth.signIn(provider) → JSON 문자열
//  · iOS:     window.webkit.messageHandlers.boltaengAuth.postMessage({action:'signIn', provider})
//             → window.__onBoltaengAuthResult(JSON 문자열)
//  · 웹(브리지 없음): 로그인할 수 없다고 그대로 알린다(가짜 계정 생성 금지).
//
// 계정 키는 `provider:uid`다. 같은 계정으로 다시 로그인하면(기기 변경 포함) 저장된
// 닉네임을 그대로 되살려 닉네임 입력을 건너뛴다.

export const AUTH_PROVIDERS = ['google', 'apple', 'kakao'];

export const PROVIDER_LABELS = {
  google: 'Google',
  apple: 'Apple',
  kakao: '카카오',
};

const ACCOUNTS_KEY = 'boltaengi_auth_accounts_v3';
const SESSION_KEY = 'boltaengi_social_session_v3';
const LAST_PROVIDER_KEY = 'boltaengi_last_provider_v3';

export function isAuthProvider(value) {
  return AUTH_PROVIDERS.includes(value);
}

export function hasAuthBridge() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.BoltaengAuth?.signIn || window.webkit?.messageHandlers?.boltaengAuth);
}

// 네이티브가 provider별 설정 여부를 알려 주면 그 값을 믿는다(키 미발급 상태를 숨기지 않는다).
export function isProviderConfigured(provider) {
  if (typeof window === 'undefined' || !isAuthProvider(provider)) return false;
  const bridge = window.BoltaengAuth;
  if (bridge && typeof bridge.isConfigured === 'function') {
    try {
      return Boolean(bridge.isConfigured(provider));
    } catch {
      return false;
    }
  }
  if (window.webkit?.messageHandlers?.boltaengAuth) {
    const configured = window.BoltaengAuthConfigured;
    return configured ? configured[provider] !== false : true;
  }
  return false;
}

export function loadAccounts() {
  try {
    const raw = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((a) => a && isAuthProvider(a.provider) && typeof a.uid === 'string' && a.uid);
  } catch {
    return [];
  }
}

function saveAccounts(list) {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list.slice(-10)));
  } catch {}
}

export function accountKey(provider, uid) {
  return `${provider}:${uid}`;
}

export function findAccount(provider, uid) {
  return loadAccounts().find((a) => a.provider === provider && a.uid === uid) || null;
}

export function upsertAccount({ provider, uid, nickname, accountLabel = '' }) {
  const list = loadAccounts();
  const idx = list.findIndex((a) => a.provider === provider && a.uid === uid);
  const entry = {
    provider,
    uid,
    nickname: String(nickname || '').slice(0, 16),
    accountLabel: String(accountLabel || '').slice(0, 40),
    createdAt: idx >= 0 ? list[idx].createdAt : new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  saveAccounts(list);
  return entry;
}

export function loadSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!parsed || !isAuthProvider(parsed.provider) || typeof parsed.uid !== 'string' || !parsed.uid) return null;
    if (typeof parsed.nickname !== 'string' || parsed.nickname.length < 2) return null;
    return {
      provider: parsed.provider,
      uid: parsed.uid,
      userId: parsed.userId || `${parsed.provider}_${parsed.uid}`,
      accountLabel: parsed.accountLabel || '',
      nickname: parsed.nickname,
      loggedInAt: Number(parsed.loggedInAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveSession(session) {
  try {
    if (!session) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    if (session?.provider) localStorage.setItem(LAST_PROVIDER_KEY, session.provider);
  } catch {}
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {}
  try {
    window.BoltaengAuth?.signOut?.();
  } catch {}
}

export function lastProvider() {
  try {
    const p = localStorage.getItem(LAST_PROVIDER_KEY);
    return isAuthProvider(p) ? p : '';
  } catch {
    return '';
  }
}

export function nicknameTaken(rawNick, selfKey = '') {
  const nick = String(rawNick || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!nick) return false;
  return loadAccounts().some(
    (a) => accountKey(a.provider, a.uid) !== selfKey && String(a.nickname || '').trim().toLowerCase().replace(/\s+/g, '') === nick,
  );
}

export function sanitizeNickname(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 16);
}

function parseNativeResult(raw, requested) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('로그인 응답을 확인하지 못했어요. 다시 시도해 주세요.');
  }
  if (!parsed || parsed.ok !== true) {
    const code = parsed?.code || 'failed';
    const error = new Error(parsed?.message || '로그인에 실패했어요. 잠시 뒤 다시 시도해 주세요.');
    error.code = code;
    throw error;
  }
  const uid = String(parsed.uid || '').trim();
  const provider = isAuthProvider(parsed.provider) ? parsed.provider : requested;
  if (!uid || uid.length > 160 || provider !== requested) {
    const error = new Error('로그인 계정 정보를 확인하지 못했어요.');
    error.code = 'invalid_result';
    throw error;
  }
  return {
    uid,
    provider,
    displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
    email: typeof parsed.email === 'string' ? parsed.email : '',
  };
}

function signInThroughWebView(provider) {
  return new Promise((resolve, reject) => {
    const handler = window.webkit?.messageHandlers?.boltaengAuth;
    if (!handler) {
      const error = new Error('이 기기에서는 앱 로그인만 지원해요.');
      error.code = 'no_bridge';
      reject(error);
      return;
    }
    const timer = window.setTimeout(() => {
      if (window.__onBoltaengAuthResult === onResult) window.__onBoltaengAuthResult = undefined;
      const error = new Error('로그인 응답이 없어요. 다시 시도해 주세요.');
      error.code = 'timeout';
      reject(error);
    }, 120000);
    const onResult = (payload) => {
      window.clearTimeout(timer);
      window.__onBoltaengAuthResult = undefined;
      resolve(payload);
    };
    window.__onBoltaengAuthResult = onResult;
    try {
      handler.postMessage({ action: 'signIn', provider });
    } catch {
      window.clearTimeout(timer);
      window.__onBoltaengAuthResult = undefined;
      const error = new Error('이 기기에서는 앱 로그인만 지원해요.');
      error.code = 'no_bridge';
      reject(error);
    }
  });
}

export async function signIn(provider) {
  if (!isAuthProvider(provider)) {
    return { ok: false, error: '지원하지 않는 로그인 방식이에요.' };
  }
  if (!hasAuthBridge()) {
    return {
      ok: false,
      code: 'no_bridge',
      error: '휴대폰에 설치한 《볼탱이 대전》 앱에서 Google·Apple·카카오 로그인을 사용할 수 있어요.',
    };
  }
  try {
    const bridge = window.BoltaengAuth;
    let raw;
    if (bridge?.signIn) {
      raw = await bridge.signIn(provider);
    } else {
      raw = await signInThroughWebView(provider);
    }
    const result = parseNativeResult(String(raw ?? ''), provider);
    const existing = findAccount(result.provider, result.uid);
    return {
      ok: true,
      provider: result.provider,
      uid: result.uid,
      displayName: result.displayName,
      email: result.email,
      returning: Boolean(existing && existing.nickname && existing.nickname.length >= 2),
      savedNickname: existing?.nickname || '',
      accountLabel: existing?.accountLabel || '',
    };
  } catch (err) {
    const code = err?.code || 'failed';
    if (code === 'cancelled') return { ok: false, code, error: '로그인을 취소했어요.' };
    if (code === 'not_configured') {
      return {
        ok: false,
        code,
        error: `${PROVIDER_LABELS[provider] || '소셜'} 로그인이 이 버전에는 아직 연결되지 않았어요. Google로 로그인하거나 다음 업데이트를 기다려 주세요.`,
      };
    }
    return { ok: false, code, error: err?.message || '로그인에 실패했어요. 잠시 후 다시 시도해 주세요.' };
  }
}

export function accountLabelFor(provider, result = {}) {
  const email = String(result.email || '');
  if (email.includes('@')) {
    const [id, domain] = email.split('@');
    return `${id.slice(0, 2)}***@${domain}`;
  }
  if (result.displayName) return String(result.displayName).slice(0, 24);
  return `${PROVIDER_LABELS[provider] || '소셜'} 계정`;
}
