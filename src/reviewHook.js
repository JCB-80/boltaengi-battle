// 인앱 리뷰 훅 — 승리·연승 직후 자연스러운 타이밍에만 요청한다.
// 별점 게이팅 없음(만족한 사람만 유도하지 않는다). 표시 여부는 OS가 결정한다.
//
// 정책: 첫 승리 / 3연승 단위 / 통산 5승, 60일 쿨다운, 연 최대 3회.
export const REVIEW_POLICY = {
  cooldownMs: 60 * 24 * 60 * 60 * 1000,
  maxPerYear: 3,
};

const REVIEW_KEY = 'boltaengi_review_v1';

export function defaultReviewState() {
  return { lastAt: 0, count: 0, year: new Date().getUTCFullYear() };
}

export function loadReviewState() {
  try {
    const raw = JSON.parse(localStorage.getItem(REVIEW_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return defaultReviewState();
    return {
      lastAt: Number(raw.lastAt) || 0,
      count: Number(raw.count) || 0,
      year: Number(raw.year) || new Date().getUTCFullYear(),
    };
  } catch {
    return defaultReviewState();
  }
}

export function saveReviewState(state) {
  try {
    localStorage.setItem(REVIEW_KEY, JSON.stringify(state));
  } catch {}
  return state;
}

export function evaluateReviewPrompt(state, ctx, now = Date.now()) {
  const s = { ...defaultReviewState(), ...(state || {}) };
  const year = new Date(now).getUTCFullYear();
  const count = s.year === year ? s.count : 0;
  if (!ctx?.victory) return { due: false, trigger: null };
  if (now - Number(s.lastAt || 0) < REVIEW_POLICY.cooldownMs) return { due: false, trigger: null };
  if (count >= REVIEW_POLICY.maxPerYear) return { due: false, trigger: null };

  let trigger = null;
  if (ctx.firstWin) trigger = 'first_win';
  else if (ctx.winStreak > 0 && ctx.winStreak % 3 === 0) trigger = 'win_streak';
  else if (ctx.totalWins > 0 && ctx.totalWins % 5 === 0) trigger = 'win_milestone';
  if (!trigger) return { due: false, trigger: null };
  return { due: true, trigger, next: { lastAt: now, count: count + 1, year } };
}

export function hasReviewBridge() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.BoltaengReview?.requestReview || window.webkit?.messageHandlers?.boltaengReview);
}

export function requestStoreReview() {
  try {
    if (window.BoltaengReview?.requestReview) {
      window.BoltaengReview.requestReview();
      return true;
    }
    if (window.webkit?.messageHandlers?.boltaengReview) {
      window.webkit.messageHandlers.boltaengReview.postMessage('request');
      return true;
    }
  } catch {}
  return false;
}

export function maybeRequestStoreReview(ctx, now = Date.now()) {
  const decision = evaluateReviewPrompt(loadReviewState(), ctx, now);
  if (!decision.due || !decision.next) return { fired: false };
  if (!hasReviewBridge()) return { fired: false, reason: 'no_bridge' };
  if (!requestStoreReview()) return { fired: false, reason: 'bridge_error' };
  saveReviewState(decision.next);
  return { fired: true, trigger: decision.trigger };
}
