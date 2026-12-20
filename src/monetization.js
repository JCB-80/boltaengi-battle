// 확정형 과금 카탈로그 — 확률형(가챠) 유료 판매 없음.
//
// 2026 하만코리아 게임 과금 5층 구조 중 유료 3층:
//  · 스타터팩 ₩1,900 (1회 한정, 체감 가치 5~10배)
//  · 영구 광고 제거 ₩4,900 (배너·전면 끄고 보상형 광고 혜택은 유지)
//  · 시즌 패스 ₩6,900 (D3~D7 해금, 고정 보상 트랙 — P2W 아님)
// 모든 상품은 "무엇을 받는지"가 구매 전에 확정 표기된다. 뽑기·확률 요소는 없다.

export const PRICE_KRW = {
  starter: 1900,
  adfree: 4900,
  seasonPass: 6900,
};

export const FIXED_PRODUCTS = [
  {
    sku: 'boltaengi_starter_1900',
    kind: 'starter',
    title: '🥐 스타터팩',
    priceKrw: PRICE_KRW.starter,
    oneTime: true,
    grants: { coins: 1200, items: ['hat_strawberry', 'trail_strawberry'], passTierBonus: 0 },
    lines: ['코인 1,200개', '🍓 생딸기 베레모 (확정)', '🍓 딸기 잼 시럽 궤적 (확정)'],
    note: '1회 한정 · 계정당 1번',
  },
  {
    sku: 'boltaengi_adfree_4900',
    kind: 'adfree',
    title: '🚫 광고 영구 제거',
    priceKrw: PRICE_KRW.adfree,
    oneTime: true,
    grants: { coins: 0, items: [], passTierBonus: 0 },
    lines: ['하단 배너 제거', '전면 광고 제거', '보상형 광고 보상은 그대로'],
    note: '1회 결제로 영구 적용 · 구매 복원 지원',
  },
  {
    sku: 'boltaengi_pass_6900',
    kind: 'season_pass',
    title: '🎫 시즌 패스',
    priceKrw: PRICE_KRW.seasonPass,
    oneTime: true,
    grants: { coins: 300, items: ['vfx_confetti'], passTierBonus: 1 },
    lines: ['고정 보상 5단계 전체 해금', '🎉 베이커리 꽃가루 폭죽 (확정)', '패스 전용 코인 300개'],
    note: '이번 시즌 한정 · 확률 없음',
  },
];

export const ENTITLEMENTS_KEY = 'boltaengi_entitlements_v1';

// 시즌 패스 보상 트랙 — 누적 점수 문턱마다 "정해진" 보상만 준다.
export const SEASON_PASS_TIERS = [
  { tier: 1, score: 3000, reward: { type: 'coin', amount: 200 }, label: '🪙 코인 200' },
  { tier: 2, score: 8000, reward: { type: 'item', id: 'trail_choco' }, label: '🍫 초코 퐁듀 궤적' },
  { tier: 3, score: 15000, reward: { type: 'item', id: 'hat_crown' }, label: '👑 버터 크루아상 왕관' },
  { tier: 4, score: 25000, reward: { type: 'coin', amount: 500 }, label: '🪙 코인 500' },
  { tier: 5, score: 40000, reward: { type: 'item', id: 'vfx_star' }, label: '⭐ 슈가 스타 피날레' },
];

export function loadEntitlements() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENTITLEMENTS_KEY) || '{}');
    return {
      starter: Boolean(raw.starter),
      adfree: Boolean(raw.adfree),
      seasonPass: raw.seasonPass && typeof raw.seasonPass === 'object' ? raw.seasonPass : null,
      restoredAt: Number(raw.restoredAt) || 0,
    };
  } catch {
    return { starter: false, adfree: false, seasonPass: null, restoredAt: 0 };
  }
}

export function saveEntitlements(next) {
  try {
    localStorage.setItem(ENTITLEMENTS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function productBySku(sku) {
  return FIXED_PRODUCTS.find((p) => p.sku === sku) || null;
}

export function productByKind(kind) {
  return FIXED_PRODUCTS.find((p) => p.kind === kind) || null;
}

export function ownedKind(entitlements, kind) {
  if (kind === 'starter') return Boolean(entitlements.starter);
  if (kind === 'adfree') return Boolean(entitlements.adfree);
  if (kind === 'season_pass') return Boolean(entitlements.seasonPass?.purchasedAt);
  return false;
}

// 구매 확정 처리 — 같은 SKU를 두 번 적용해도 재화가 두 배로 늘지 않는다(멱등).
export function applyPurchase(entitlements, sku, now = Date.now()) {
  const product = productBySku(sku);
  if (!product) return { entitlements, granted: false, reason: 'unknown_sku' };
  if (ownedKind(entitlements, product.kind)) {
    return { entitlements, granted: false, reason: 'already_owned', product };
  }
  const next = { ...entitlements };
  if (product.kind === 'starter') next.starter = true;
  else if (product.kind === 'adfree') next.adfree = true;
  else if (product.kind === 'season_pass') next.seasonPass = { purchasedAt: now, season: seasonLabel(now) };
  return { entitlements: next, granted: true, product };
}

export function seasonLabel(now = Date.now()) {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-S${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

export function seasonPassTierFor(score, passOwned) {
  if (!passOwned) return 0;
  let tier = 0;
  for (const t of SEASON_PASS_TIERS) if (score >= t.score) tier = t.tier;
  return tier;
}

export function seasonPassPendingTiers(score, claimedTier, passOwned) {
  const current = seasonPassTierFor(score, passOwned);
  return SEASON_PASS_TIERS.filter((t) => t.tier > claimedTier && t.tier <= current);
}

export function formatKrw(amount) {
  return `₩${Number(amount || 0).toLocaleString('ko-KR')}`;
}

export function hasBillingBridge() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.BoltaengBilling?.purchase || window.webkit?.messageHandlers?.boltaengBilling);
}

// Play/App Store 가격을 못 받아 왔을 때만 쓰는 표기(실제 결제창 가격이 우선).
export function priceLabel(product, livePriceText = '') {
  if (livePriceText && String(livePriceText).trim()) return String(livePriceText).trim();
  return formatKrw(product?.priceKrw);
}

export function requestPurchase(sku) {
  const product = productBySku(sku);
  if (!product) return { ok: false, error: '알 수 없는 상품이에요.' };
  if (!hasBillingBridge()) {
    return { ok: false, error: '스토어 결제는 휴대폰에 설치한 앱에서 진행할 수 있어요.' };
  }
  try {
    if (window.BoltaengBilling?.purchase) {
      window.BoltaengBilling.purchase(sku);
    } else {
      window.webkit.messageHandlers.boltaengBilling.postMessage({ action: 'purchase', sku });
    }
    return { ok: true };
  } catch {
    return { ok: false, error: '결제창을 열지 못했어요. 잠시 후 다시 시도해 주세요.' };
  }
}

export function requestRestore() {
  try {
    if (window.BoltaengBilling?.restore) {
      window.BoltaengBilling.restore();
      return true;
    }
    if (window.webkit?.messageHandlers?.boltaengBilling) {
      window.webkit.messageHandlers.boltaengBilling.postMessage({ action: 'restore' });
      return true;
    }
  } catch {}
  return false;
}

export function livePrice(sku) {
  try {
    const text = window.BoltaengBilling?.getPrice?.(sku);
    if (typeof text === 'string' && text.trim()) return text.trim();
  } catch {}
  return '';
}
