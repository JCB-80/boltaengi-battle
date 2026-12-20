// 광고 노출 정책 — 보상형(옵트인)과 전면(쿨다운)을 한 곳에서 계산한다.
// 순수 함수만 두어 node --test로 검증하고, 저장은 호출부(bakeryUi)가 localStorage에 한다.
//
// 2026 하만코리아 게임 과금 5층 기준:
//  1) 보상형 광고(옵트인) — 첫 15분 면제, 45초 쿨다운, 일 30회 상한
//  2) 하단 배너 + 전면 광고 — 메뉴 전환·클리어 시점에만, 최소 3분 간격·2판 이상 경과
export const AD_POLICY = {
  rewarded: {
    firstSessionGraceMs: 15 * 60 * 1000,
    cooldownMs: 45 * 1000,
    dailyCap: 30,
  },
  interstitial: {
    minIntervalMs: 3 * 60 * 1000,
    minMatchesBetween: 2,
    rewardedCooldownMs: 60 * 1000,
    lobbyReturnOnly: true,
  },
};

export function createAdState(overrides = {}) {
  return {
    day: '',
    rewardedToday: 0,
    rewardedAt: 0,
    interstitialAt: 0,
    rewardedShown: 0,
    interstitialShown: 0,
    ...overrides,
  };
}

function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

// 자정이 지나면 일일 카운터를 0으로 되돌린다(연속 노출 금지가 아니라 상한 리셋).
export function normalizeAdState(state, now = Date.now()) {
  const base = createAdState(state);
  const today = dayKey(now);
  if (base.day !== today) {
    return { ...base, day: today, rewardedToday: 0 };
  }
  return base;
}

export function sessionElapsed(ctx = {}) {
  const startedAt = Number(ctx.sessionStartedAt) || 0;
  return startedAt > 0 ? Math.max(0, (Number(ctx.now) || Date.now()) - startedAt) : 0;
}

export function canShowRewarded(state, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const s = normalizeAdState(state, now);
  const inGrace = ctx.firstSession !== false && sessionElapsed({ ...ctx, now }) < AD_POLICY.rewarded.firstSessionGraceMs;
  const cooldownLeft = Math.max(0, AD_POLICY.rewarded.cooldownMs - (now - Number(s.rewardedAt || 0)));
  const remainingToday = Math.max(0, AD_POLICY.rewarded.dailyCap - Number(s.rewardedToday || 0));
  return {
    ok: remainingToday > 0 && (inGrace || cooldownLeft === 0),
    inGrace,
    cooldownLeftMs: cooldownLeft,
    remainingToday,
    reason: remainingToday <= 0 ? 'daily_cap' : inGrace ? 'grace' : cooldownLeft > 0 ? 'cooldown' : '',
  };
}

export function recordRewarded(state, now = Date.now()) {
  const s = normalizeAdState(state, now);
  return { ...s, rewardedAt: now, rewardedToday: Number(s.rewardedToday || 0) + 1, rewardedShown: Number(s.rewardedShown || 0) + 1 };
}

// 전면 광고는 "메뉴 전환·클리어 직후"에만, 3분 간격·2판 경과·보상형 직후 금지.
export function canShowInterstitial(state, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const s = normalizeAdState(state, now);
  if (ctx.surface !== 'lobby_return') {
    return { ok: false, reason: 'surface' };
  }
  if (ctx.adsRemoved) return { ok: false, reason: 'ads_removed' };
  const sinceLast = now - Number(s.interstitialAt || 0);
  if (sinceLast < AD_POLICY.interstitial.minIntervalMs) {
    return { ok: false, reason: 'cooldown', cooldownLeftMs: AD_POLICY.interstitial.minIntervalMs - sinceLast };
  }
  if (Number(ctx.matchesSinceLast || 0) < AD_POLICY.interstitial.minMatchesBetween) {
    return { ok: false, reason: 'matches' };
  }
  const sinceRewarded = now - Number(s.rewardedAt || 0);
  if (Number(s.rewardedAt || 0) > 0 && sinceRewarded < AD_POLICY.interstitial.rewardedCooldownMs) {
    return { ok: false, reason: 'after_rewarded' };
  }
  return { ok: true, reason: '' };
}

export function recordInterstitial(state, now = Date.now()) {
  const s = normalizeAdState(state, now);
  return { ...s, interstitialAt: now, interstitialShown: Number(s.interstitialShown || 0) + 1 };
}
