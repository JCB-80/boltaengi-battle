// Boltaengi Battle — Phase 2/3 Commercial UI Controller
// 1) 3-Social Login (Google / Apple / Kakao — 게스트 없음, 네이티브 OAuth 브리지 경유)
// 2) 3-Card Diet Main Lobby (1v1 Quick / 2v2 Friend Duo / National School TOP 100)
// 3) 2:2 Duo 4-Digit Party Code (?party=XXXX) & Ghost Support Bar
// 4) 확정형 상점: 코인 꾸미기 + 스타터팩 ₩1,900 · 광고 제거 ₩4,900 · 시즌 패스 ₩6,900 (확률형 없음)
// 5) 오늘의 오븐: 하루 3회 '정해진' 보상 순환(확률 없음) + 보상형 광고(옵트인)·전면 광고 쿨다운
// 6) 인앱 리뷰 훅(승리·연승 직후, 별점 게이팅 없음)
import {
  AUTH_PROVIDERS,
  PROVIDER_LABELS,
  accountLabelFor,
  clearSession,
  hasAuthBridge,
  lastProvider,
  loadSession,
  nicknameTaken,
  sanitizeNickname,
  saveSession,
  signIn,
  upsertAccount,
} from './authBridge.js';
import {
  AD_POLICY,
  canShowInterstitial,
  canShowRewarded,
  createAdState,
  normalizeAdState,
  recordInterstitial,
  recordRewarded,
} from './adPolicy.js';
import {
  FIXED_PRODUCTS,
  SEASON_PASS_TIERS,
  applyPurchase,
  formatKrw,
  hasBillingBridge,
  livePrice,
  loadEntitlements,
  ownedKind,
  priceLabel,
  productByKind,
  productBySku,
  requestPurchase,
  requestRestore,
  saveEntitlements,
  seasonPassPendingTiers,
} from './monetization.js';
import { maybeRequestStoreReview } from './reviewHook.js';

const ECONOMY_KEY = 'boltaengi_economy_v2';
const AD_STATE_KEY = 'boltaengi_ad_state_v1';
const SESSION_STARTED_KEY = 'boltaengi_session_started_v1';

const DEFAULT_TOP_RANKERS = [
  { name: '번지마스터_K', score: 42800, bestSec: 16, wins: 14 },
  { name: '크루아상원샷', score: 36450, bestSec: 19, wins: 12 },
  { name: '딸기잼스나이퍼', score: 31200, bestSec: 21, wins: 10 },
  { name: '모찌펀치99', score: 26850, bestSec: 23, wins: 9 },
  { name: '버터식빵킬러', score: 22400, bestSec: 25, wins: 8 },
  { name: '시럽폭격기', score: 18900, bestSec: 27, wins: 7 },
  { name: '마카롱에이스', score: 14550, bestSec: 30, wins: 5 },
  { name: '푸딩트릭샷', score: 10200, bestSec: 34, wins: 4 },
  { name: '와플저격수', score: 6400, bestSec: 39, wins: 2 },
  { name: '초코도넛루키', score: 3100, bestSec: 45, wins: 1 },
];

const COSMETIC_ITEMS = {
  hats: [
    { id: 'hat_chef', name: '👨‍🍳 마스터 파티시에 모자', price: 300, rarity: 'RARE', desc: '스탯 보너스 0% · 순수 꾸미기' },
    { id: 'hat_crown', name: '👑 버터 크루아상 왕관', price: 650, rarity: 'EPIC', desc: '스탯 보너스 0% · 황금 광택' },
    { id: 'hat_strawberry', name: '🍓 생딸기 베레모', price: 400, rarity: 'RARE', desc: '스탯 보너스 0% · 달콤 솜털' },
    { id: 'hat_macaron', name: '🎀 파스텔 마카롱 리본', price: 500, rarity: 'EPIC', desc: '스탯 보너스 0% · 젤리 흔들림' },
  ],
  trails: [
    { id: 'trail_strawberry', name: '🍓 딸기 잼 시럽 궤적', price: 350, rarity: 'RARE', desc: '탄환 비행 시 딸기 시럽 반짝임' },
    { id: 'trail_choco', name: '🍫 벨기에 초코 퐁듀 궤적', price: 450, rarity: 'EPIC', desc: '초콜릿 리본 + 골드 스파클' },
    { id: 'trail_rainbow', name: '🌈 무지개 슈가파우더', price: 700, rarity: 'LEGEND', desc: '파스텔 레인보우 반짝이 트레일' },
  ],
  bungee: [
    { id: 'vfx_confetti', name: '🎉 베이커리 꽃가루 폭죽', price: 400, rarity: 'RARE', desc: '번지 아웃 시 마카롱 폭죽 연출' },
    { id: 'vfx_milk', name: '🥛 생크림 대폭발 스플래시', price: 550, rarity: 'EPIC', desc: '번지 아웃 시 거대 크림 파도' },
    { id: 'vfx_star', name: '⭐ 슈가 스타 피날레', price: 800, rarity: 'LEGEND', desc: '번지 아웃 시 황금 별빛 피날레' },
  ],
};

// ────────────────────────────────────────────────────────────────────────────
// 오늘의 오븐 — 확률형 뽑기를 없애고 '정해진 보상 3개'를 순서대로 지급한다.
// · 확률·천장·등급표를 쓰지 않으므로 2024-03 확률 표시 의무, 2025-08 3배 배상 대상이 아니다.
// · 보상은 날짜(UTC)로 결정론적으로 순환하고, 카드에 무엇이 나오는지 미리 다 보여 준다.
// ────────────────────────────────────────────────────────────────────────────
const DAILY_OVEN_SIZE = 3;
const DAILY_OVEN_POOL = [
  { type: 'coin', amount: 200, label: '🪙 코인 200' },
  { type: 'coin', amount: 300, label: '🪙 코인 300' },
  { type: 'item', id: 'hat_crown', label: '👑 버터 크루아상 왕관' },
  { type: 'item', id: 'trail_choco', label: '🍫 초코 퐁뒤 궤적' },
  { type: 'item', id: 'vfx_confetti', label: '🎉 베이커리 꽃가루 폭죽' },
  { type: 'coin', amount: 250, label: '🪙 코인 250' },
  { type: 'item', id: 'hat_macaron', label: '🎀 파스텔 마카롱 리본' },
  { type: 'item', id: 'trail_rainbow', label: '🌈 무지개 슈가파우더' },
  { type: 'coin', amount: 350, label: '🪙 코인 350' },
];

function getAllCosmetics() {
  return [...COSMETIC_ITEMS.hats, ...COSMETIC_ITEMS.trails, ...COSMETIC_ITEMS.bungee];
}

function utcDayIndex(now = Date.now()) {
  return Math.floor(now / 86400000);
}

// 오늘 지급할 보상 3개 — 날짜로만 결정되고 사용자·결제·운에 따라 달라지지 않는다.
function dailyOvenPlan(now = Date.now()) {
  const base = utcDayIndex(now) % DAILY_OVEN_POOL.length;
  const plan = [];
  for (let i = 0; i < DAILY_OVEN_SIZE; i++) {
    const entry = DAILY_OVEN_POOL[(base + i) % DAILY_OVEN_POOL.length];
    plan.push({ index: i + 1, ...entry });
  }
  return plan;
}

function loadAdState() {
  try {
    return normalizeAdState(JSON.parse(localStorage.getItem(AD_STATE_KEY) || '{}'));
  } catch {
    return createAdState();
  }
}

function saveAdState(state) {
  try {
    localStorage.setItem(AD_STATE_KEY, JSON.stringify(state));
  } catch {}
  return state;
}

function sessionStartedAt() {
  try {
    const raw = Number(localStorage.getItem(SESSION_STARTED_KEY) || 0);
    if (raw > 0) return raw;
    const now = Date.now();
    localStorage.setItem(SESSION_STARTED_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

function loadEconomy() {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const raw = JSON.parse(localStorage.getItem(ECONOMY_KEY) || '{}');
    const gachaDate = raw.gachaDate === today ? today : today;
    const gachaUsed = raw.gachaDate === today ? Number(raw.gachaUsed || 0) : 0;
    return {
      coins: Number.isFinite(raw.coins) ? raw.coins : 500,
      owned: Array.isArray(raw.owned) ? raw.owned : ['hat_chef'],
      equipped: raw.equipped || { hats: 'hat_chef', trails: null, bungee: null },
      gachaDate,
      gachaUsed,
      winStreak: Number(raw.winStreak || 0),
      rewardDay: raw.rewardDay || '',
      claimedPassTier: Number(raw.claimedPassTier || 0),
      seasonPassLevel: Number(raw.seasonPassLevel || 1),
      cumulativeScore: Number(raw.cumulativeScore || 0),
      bestClearSec: Number(raw.bestClearSec || 0),
      totalWins: Number(raw.totalWins || 0),
    };
  } catch {
    return {
      coins: 500,
      owned: ['hat_chef'],
      equipped: { hats: 'hat_chef', trails: null, bungee: null },
      gachaDate: today,
      gachaUsed: 0,
      winStreak: 0,
      rewardDay: '',
      claimedPassTier: 0,
      seasonPassLevel: 1,
      cumulativeScore: 0,
      bestClearSec: 0,
      totalWins: 0,
    };
  }
}

function saveEconomy(econ) {
  try {
    localStorage.setItem(ECONOMY_KEY, JSON.stringify(econ));
  } catch {}
}

export function loadSocialSession() {
  return loadSession();
}

function saveSocialSession(session) {
  saveSession(session);
}

function normalizeNick(nick) {
  return String(nick || '').trim().toLowerCase().replace(/\s+/g, '');
}

// 닉네임 중복은 이 기기에서 확인한 계정들 + 연습용 AI 랭커 이름과 비교한다.
function isNicknameTaken(nick, accountKey = '') {
  const key = normalizeNick(nick);
  if (!key) return false;
  if (DEFAULT_TOP_RANKERS.some((r) => normalizeNick(r.name) === key)) return true;
  return nicknameTaken(nick, accountKey);
}

export function initBakeryCommercialUi({ engine, ui, launchMatchSpec, saveUserProfile, loadUserProfile, onlineClient = null, handleOnlineRoomState = null, syncProfileWithServer = null }) {
  let econ = loadEconomy();
  let currentShopTab = 'hats';
  let activePartyCode = '';
  let serverOnline = false;

  const el = {
    loginOverlay: document.getElementById('socialLoginOverlay'),
    loginStepProviders: document.getElementById('socialStepProviders'),
    loginStepNickname: document.getElementById('socialStepNickname'),
    loginConnectedBadge: document.getElementById('socialConnectedBadge'),
    loginBackBtn: document.getElementById('socialBackToProvidersBtn'),
    loginConfirmNickBtn: document.getElementById('socialConfirmNickBtn'),
    loginBtns: Array.from(document.querySelectorAll('.social-oauth-btn')),
    loginSchoolInput: document.getElementById('socialLoginSchoolInput'),
    coinBalancePill: document.getElementById('coinBalancePill'),
    openShopBtn: document.getElementById('openShopBtn'),
    quick1v1Card: document.getElementById('heroCard1v1'),
    duo2v2Card: document.getElementById('heroCard2v2'),
    schoolWarCard: document.getElementById('heroCardSchool'),
    duoPartyModal: document.getElementById('duoPartyModal'),
    duoServerBadge: document.getElementById('duoServerBadge'),
    duoCodeDisplay: document.getElementById('duoCodeDisplay'),
    duoJoinInput: document.getElementById('duoJoinInput'),
    duoJoinCodeBtn: document.getElementById('duoJoinCodeBtn'),
    duoCopyLinkBtn: document.getElementById('duoCopyLinkBtn'),
    duoCopyToast: document.getElementById('duoCopyToast'),
    duoStartBattleBtn: document.getElementById('duoStartBattleBtn'),
    duoCloseBtn: document.getElementById('duoCloseBtn'),
    duoAllySlotName: document.getElementById('duoAllySlotName'),
    schoolTopModal: document.getElementById('schoolTopModal'),
    schoolTopList: document.getElementById('schoolTopList'),
    myRankerSummaryBox: document.getElementById('myRankerSummaryBox'),
    schoolMyInput: document.getElementById('schoolMyAffiliationInput'),
    schoolSaveBtn: document.getElementById('schoolSaveAffiliationBtn'),
    schoolStartBtn: document.getElementById('schoolStartBattleBtn'),
    schoolCloseBtn: document.getElementById('schoolCloseBtn'),
    scoreBreakdownText: document.getElementById('scoreBreakdownText'),
    shopModal: document.getElementById('shopModal'),
    shopCloseBtn: document.getElementById('shopCloseBtn'),
    shopTabs: Array.from(document.querySelectorAll('.shop-tab-btn')),
    shopItemsGrid: document.getElementById('shopItemsGrid'),
    shopCoinText: document.getElementById('shopCoinText'),
    goldenOvenBtn: document.getElementById('dailyOvenBtn'),
    goldenOvenStatus: document.getElementById('dailyOvenStatus'),
    ghostSupportBar: document.getElementById('ghostSupportBar'),
    ghostWindBtn: document.getElementById('ghostWindShieldBtn'),
    ghostSugarBtn: document.getElementById('ghostSugarBoostBtn'),
    doubleRewardAdBtn: document.getElementById('doubleRewardAdBtn'),
    rewindAdBtn: document.getElementById('rewindTurnAdBtn'),
    rewardAdToast: document.getElementById('rewardAdToast'),
    mapQuickPills: Array.from(document.querySelectorAll('.map-quick-pill')),
    dailyOvenList: document.getElementById('dailyOvenList'),
    dailyOvenNote: document.getElementById('dailyOvenNote'),
    fixedShopGrid: document.getElementById('fixedShopGrid'),
    passTrackList: document.getElementById('passTrackList'),
    billingStatus: document.getElementById('billingStatus'),
    starterTopBtn: document.getElementById('starterTopBtn'),
    passTopBtn: document.getElementById('passTopBtn'),
  };

  // 오늘의 오븐 — 확률 없이 '오늘 받을 보상 3개'를 그대로 보여 준다.
  function renderDailyOvenPlan() {
    const plan = dailyOvenPlan();
    if (el.dailyOvenList) {
      const frag = document.createDocumentFragment();
      for (const item of plan) {
        const li = document.createElement('li');
        const done = econ.gachaUsed >= item.index;
        li.className = `daily-oven-row${done ? ' claimed' : ''}`;
        li.textContent = `${done ? '✅' : `회차 ${item.index}`} ${item.label}${done ? ' · 수령 완료' : ''}`;
        frag.appendChild(li);
      }
      el.dailyOvenList.replaceChildren(frag);
    }
    if (el.dailyOvenNote) {
      el.dailyOvenNote.textContent = '확률·뽑기 없음 · 하루 3회, 위 3개 보상을 순서대로 확정 지급합니다. 매일 00:00(UTC)에 새로 고침됩니다.';
    }
  }

  function updateEconomyHud() {
    if (el.coinBalancePill) el.coinBalancePill.textContent = `🪙 ${econ.coins.toLocaleString()}`;
    if (el.shopCoinText) el.shopCoinText.textContent = `보유 코인: 🪙 ${econ.coins.toLocaleString()}`;
    const remain = Math.max(0, DAILY_OVEN_SIZE - econ.gachaUsed);
    if (el.goldenOvenBtn) {
      el.goldenOvenBtn.textContent = remain > 0
        ? `🎁 오늘의 오븐 보상 받기 (${remain}/${DAILY_OVEN_SIZE}회 남음)`
        : '🎁 오늘 보상 완료 (내일 다시!)';
      el.goldenOvenBtn.disabled = remain <= 0;
    }
    renderDailyOvenPlan();
  }

  // 정해진 순서대로만 지급한다(난수 없음). 이미 보유한 꾸미기면 같은 가치의 코인으로 바꿔 준다.
  function claimDailyOvenReward() {
    const plan = dailyOvenPlan();
    const step = Math.max(0, Math.min(DAILY_OVEN_SIZE - 1, Number(econ.gachaUsed) || 0));
    const item = plan[step];
    let reward = item;
    if (item.type === 'coin') {
      econ.coins += item.amount;
    } else if (econ.owned.includes(item.id)) {
      const dup = 250;
      econ.coins += dup;
      reward = { ...item, label: `이미 보유 → 🪙 코인 ${dup}`, duplicate: true };
    } else {
      econ.owned.push(item.id);
    }
    econ.gachaUsed += 1;
    return reward;
  }

  let pendingAccount = null;
  const loginErrorEl = document.getElementById('socialLoginError');

  const providerNoteEl = document.getElementById('socialProviderNote');

  function showLoginError(message, tone = 'error') {
    const color = tone === 'ok' ? '#4ADE80' : '#FB7185';
    const onNicknameStep = el.loginStepNickname && !el.loginStepNickname.classList.contains('hidden');
    const target = onNicknameStep ? loginErrorEl : providerNoteEl;
    if (!target) return;
    target.style.color = color;
    target.textContent = message;
    target.classList.remove('hidden');
  }

  function hideLoginError() {
    loginErrorEl?.classList.add('hidden');
    providerNoteEl?.classList.add('hidden');
  }

  function showProviderStep() {
    pendingAccount = null;
    el.loginStepProviders?.classList.remove('hidden');
    el.loginStepNickname?.classList.add('hidden');
    hideLoginError();
    syncProviderButtons();
  }

  // 네이티브가 알려 준 provider 설정 여부를 버튼에 그대로 표시한다(되는 척하지 않는다).
  function syncProviderButtons() {
    if (!el.loginBtns.length) return;
    for (const btn of el.loginBtns) {
      const provider = btn.dataset.provider || 'google';
      const configured = Boolean(window.BoltaengAuth?.isConfigured?.(provider)) || provider === 'google' && hasAuthBridge() && !window.BoltaengAuth?.isConfigured;
      btn.dataset.configured = configured ? '1' : '0';
      btn.removeAttribute('aria-disabled');
    }
    if (!hasAuthBridge()) {
      showLoginError('휴대폰에 설치한 《볼탱이 대전》 앱에서 Google·Apple·카카오 로그인을 사용할 수 있어요.', 'error');
      return;
    }
    const hint = document.getElementById('socialLastProviderHint');
    const last = lastProvider();
    if (hint) {
      hint.textContent = last ? `지난번 ${PROVIDER_LABELS[last]} 계정으로 로그인했어요. 같은 계정이면 닉네임 입력 없이 바로 이어집니다.` : '';
      hint.classList.toggle('hidden', !last);
    }
  }

  function applySessionToProfile(session) {
    if (!session) return;
    const badge = PROVIDER_LABELS[session.provider] || 'Social';
    if (ui.profileSummaryText) {
      ui.profileSummaryText.textContent = `[${badge}] ${session.nickname} · 🏆 랭킹ID: ${session.nickname}`;
    }
    if (ui.hudLeftName) {
      ui.hudLeftName.textContent = session.nickname;
    }
    if (engine?.carts?.[0] && engine.carts[0].controller === 'human') {
      engine.carts[0].displayName = session.nickname;
    }
    try {
      const profile = {
        userId: session.userId,
        nickname: session.nickname,
        schoolName: '',
        className: '',
      };
      saveUserProfile?.(profile);
      void syncProfileWithServer?.(profile);
    } catch {}
  }

  function finalizeSocialLogin(account, nickname) {
    const cleanNick = sanitizeNickname(nickname);
    if (cleanNick.length < 2) return;
    upsertAccount({
      provider: account.provider,
      uid: account.uid,
      nickname: cleanNick,
      accountLabel: account.accountLabel || '',
    });
    const session = {
      provider: account.provider,
      uid: account.uid,
      userId: `${account.provider}_${account.uid}`,
      accountLabel: account.accountLabel || '',
      nickname: cleanNick,
      loggedInAt: Date.now(),
    };
    saveSocialSession(session);
    applySessionToProfile(session);
    el.loginOverlay?.classList.add('hidden');
    el.loginStepNickname?.classList.add('hidden');
    el.loginStepProviders?.classList.remove('hidden');
    hideLoginError();
    engine.audio.ensureContext();
    engine.audio.startLobbyBgm();
    engine.audio.playSkillCharge();
  }

  async function beginProviderLogin(provider) {
    if (!AUTH_PROVIDERS.includes(provider)) return;
    hideLoginError();
    const label = PROVIDER_LABELS[provider] || '소셜';
    const btn = el.loginBtns.find((b) => (b.dataset.provider || 'google') === provider);
    btn?.classList.add('is-busy');
    const result = await signIn(provider);
    btn?.classList.remove('is-busy');
    if (!result.ok) {
      if (result.code !== 'cancelled') showLoginError(`⚠️ ${result.error}`);
      return;
    }
    const account = {
      provider: result.provider,
      uid: result.uid,
      accountLabel: result.accountLabel || accountLabelFor(result.provider, result),
    };
    // 같은 계정으로 다시 로그인(기기 변경 포함) → 저장된 닉네임으로 즉시 복귀
    if (result.returning && result.savedNickname) {
      upsertAccount({ ...account, nickname: result.savedNickname });
      finalizeSocialLogin(account, result.savedNickname);
      return;
    }
    pendingAccount = account;
    if (el.loginConnectedBadge) {
      const detail = account.accountLabel ? ` (${account.accountLabel})` : '';
      el.loginConnectedBadge.textContent = `✅ ${label} 계정 연결됨${detail}`;
    }
    el.loginStepProviders?.classList.add('hidden');
    el.loginStepNickname?.classList.remove('hidden');
    if (el.loginSchoolInput) {
      el.loginSchoolInput.value = '';
      setTimeout(() => el.loginSchoolInput?.focus(), 60);
    }
  }

  // 1) 3-Social Login Flow (Google / Apple / 카카오 → 닉네임 → 랭킹 ID)
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('logout') === '1') {
    clearSession();
    urlParams.delete('logout');
    const cleanUrl = `${window.location.pathname}${urlParams.toString() ? '?' + urlParams.toString() : ''}`;
    try { window.history.replaceState({}, '', cleanUrl); } catch {}
  }
  const existingSession = loadSocialSession();
  if (existingSession && existingSession.nickname) {
    // 같은 기기 재실행은 저장된 세션으로 바로 이어 간다(기기 변경 시에는 다시 로그인).
    el.loginOverlay?.classList.add('hidden');
    applySessionToProfile(existingSession);
  } else {
    showProviderStep();
    el.loginOverlay?.classList.remove('hidden');
  }

  document.getElementById('socialLogoutBtn')?.addEventListener('click', () => {
    clearSession();
    engine.audio.stopBgm();
    if (el.loginSchoolInput) el.loginSchoolInput.value = '';
    showProviderStep();
    el.loginOverlay?.classList.remove('hidden');
  });

  el.loginBackBtn?.addEventListener('click', () => {
    showProviderStep();
  });

  el.loginSchoolInput?.addEventListener('input', () => {
    const val = sanitizeNickname(el.loginSchoolInput.value);
    if (val.length < 2) {
      hideLoginError();
      return;
    }
    if (isNicknameTaken(val, pendingAccount ? `${pendingAccount.provider}:${pendingAccount.uid}` : '')) {
      showLoginError('⚠️ 이미 사용 중인 랭킹 아이디(닉네임)입니다! 다른 이름을 입력해 주세요.');
    } else {
      showLoginError('✅ 사용 가능한 랭킹 아이디입니다!', 'ok');
    }
  });

  function submitChosenNickname() {
    if (!pendingAccount) return;
    const customNick = sanitizeNickname(el.loginSchoolInput?.value || '');
    if (customNick.length < 2) {
      showLoginError('⚠️ 랭킹 아이디로 사용할 닉네임을 2자 이상 입력해 주세요!');
      el.loginSchoolInput?.focus();
      return;
    }
    if (isNicknameTaken(customNick, `${pendingAccount.provider}:${pendingAccount.uid}`)) {
      showLoginError('⚠️ 이미 사용 중인 랭킹 아이디입니다! 중복되지 않는 닉네임을 입력해 주세요.');
      el.loginSchoolInput?.focus();
      return;
    }
    finalizeSocialLogin(pendingAccount, customNick);
  }

  el.loginConfirmNickBtn?.addEventListener('click', submitChosenNickname);
  el.loginSchoolInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitChosenNickname();
    }
  });

  el.loginBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const provider = btn.dataset.provider || 'google';
      engine.audio.ensureContext();
      void beginProviderLogin(provider);
    });
  });

  // 2) Map Quick Picker Pills (8 Bakery Maps + Random)
  el.mapQuickPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const mapId = pill.dataset.map || 'random';
      if (ui.mapSelect) ui.mapSelect.value = mapId;
      el.mapQuickPills.forEach((p) => p.classList.toggle('active', p === pill));
      engine.audio.ensureContext();
      if (mapId !== 'random') {
        engine.audio.startBattleBgm(mapId);
      } else {
        engine.audio.startLobbyBgm();
      }
    });
  });

  // 3) 3-Card Diet Main Lobby Handlers
  // Card 1: 1:1 Quick Battle
  el.quick1v1Card?.addEventListener('click', () => {
    engine.audio.ensureContext();
    if (ui.modeSelect) ui.modeSelect.value = '1v1_ai';
    launchMatchSpec({
      gameMode: '1v1_ai',
      matchLabel: '🔥 1:1 빠른 대전',
      customRoster: null,
    });
  });

  // Card 2: Real-Time Server Friend Invite & 2:2 Duo
  async function checkBattleServerHealth() {
    try {
      const res = await fetch('/api/battle/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        serverOnline = Boolean(data?.ok);
        return serverOnline;
      }
    } catch {}
    serverOnline = false;
    return false;
  }

  async function joinServerInviteCode(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code || code.length < 4) {
      if (el.duoCopyToast) {
        el.duoCopyToast.style.color = '#FB7185';
        el.duoCopyToast.textContent = '⚠️ 친구 초대 코드를 정확히 입력해 주세요!';
        el.duoCopyToast.classList.remove('hidden');
      }
      return;
    }
    const online = await checkBattleServerHealth();
    if (online && onlineClient && handleOnlineRoomState) {
      const sess = loadSocialSession();
      const myNick = sess?.nickname || '게스트볼탱';
      const playerChar = ui.charSelect?.value || 'M01_MOCHI';
      try {
        await syncProfileWithServer?.(loadUserProfile?.());
        await onlineClient.joinRoom({ inviteCode: code, charKey: playerChar, name: myNick });
        el.duoPartyModal?.classList.add('hidden');
        if (el.duoCopyToast) {
          el.duoCopyToast.style.color = '#4ADE80';
          el.duoCopyToast.textContent = `✅ 서버 방 [${code}] 입장 성공! 호스트 승인을 기다립니다...`;
          el.duoCopyToast.classList.remove('hidden');
        }
        const st = await onlineClient.fetchState();
        handleOnlineRoomState(st);
        onlineClient.startPolling(handleOnlineRoomState, 65);
        return;
      } catch (err) {
        if (el.duoCopyToast) {
          el.duoCopyToast.style.color = '#FB7185';
          el.duoCopyToast.textContent = `❌ 방 입장 실패: ${err.message}`;
          el.duoCopyToast.classList.remove('hidden');
        }
        return;
      }
    }
    // Static host fallback
    activePartyCode = code;
    if (el.duoCodeDisplay) el.duoCodeDisplay.textContent = code;
    if (el.duoAllySlotName) el.duoAllySlotName.textContent = `초대 친구 (#${code}) 합류 완료!`;
  }

  async function openDuoPartyModal(prefillCode = '') {
    el.duoCopyToast?.classList.add('hidden');
    el.duoPartyModal?.classList.remove('hidden');
    if (el.duoServerBadge) el.duoServerBadge.textContent = '📡 실시간 서버 연결 확인 중...';

    const online = await checkBattleServerHealth();
    if (online && onlineClient && handleOnlineRoomState) {
      if (el.duoServerBadge) {
        el.duoServerBadge.style.color = '#4ADE80';
        el.duoServerBadge.textContent = '🟢 실시간 권위형 서버 연결됨 (/api/battle)';
      }
      if (prefillCode) {
        if (el.duoJoinInput) el.duoJoinInput.value = prefillCode;
        await joinServerInviteCode(prefillCode);
        return;
      }
      const sess = loadSocialSession();
      const myNick = sess?.nickname || '호스트볼탱';
      const playerChar = ui.charSelect?.value || 'M01_MOCHI';
      try {
        await syncProfileWithServer?.(loadUserProfile?.());
        const res = await onlineClient.createRoom({
          mapPreset: ui.mapSelect?.value || 'random',
          charKey: playerChar,
          name: myNick,
          roomTitle: `${myNick}의 친구 초대방`,
          maxPlayers: 2,
        });
        activePartyCode = res.inviteCode;
        if (el.duoCodeDisplay) el.duoCodeDisplay.textContent = activePartyCode;
        if (el.duoAllySlotName) el.duoAllySlotName.textContent = '🔵 친구 입장 대기 중... (코드/링크 공유)';
        onlineClient.startPolling((st) => {
          if (st?.players?.length >= 2 && el.duoAllySlotName) {
            el.duoAllySlotName.textContent = `✅ ${st.players[1].name} 입장 완료!`;
            el.duoPartyModal?.classList.add('hidden');
          }
          handleOnlineRoomState(st);
        }, 120);
        return;
      } catch (err) {
        if (el.duoServerBadge) {
          el.duoServerBadge.style.color = '#FBBF24';
          el.duoServerBadge.textContent = `🟡 서버 방 생성 실패(${err.message}) — 로컬 AI 듀오 모드`;
        }
      }
    } else if (el.duoServerBadge) {
      el.duoServerBadge.style.color = '#FBBF24';
      el.duoServerBadge.textContent = '🟡 정적 호스팅 모드 (AI 듀오 즉시 출격 지원)';
    }

    activePartyCode = prefillCode || String(Math.floor(1000 + Math.random() * 9000));
    if (el.duoCodeDisplay) el.duoCodeDisplay.textContent = activePartyCode;
    if (el.duoJoinInput && prefillCode) el.duoJoinInput.value = prefillCode;
    if (el.duoAllySlotName) {
      el.duoAllySlotName.textContent = prefillCode
        ? `초대 친구 (#${prefillCode}) 합류 완료!`
        : '단짝 친구 대기 중 (바로 출격 시 AI 파트너 합류)';
    }
  }

  el.duo2v2Card?.addEventListener('click', () => {
    engine.audio.ensureContext();
    openDuoPartyModal('');
  });

  el.duoJoinCodeBtn?.addEventListener('click', () => {
    joinServerInviteCode(el.duoJoinInput?.value || '');
  });

  el.duoCopyLinkBtn?.addEventListener('click', async () => {
    const code = (el.duoJoinInput?.value || '').trim().toUpperCase().slice(0, 8) || activePartyCode;
    const url = new URL(window.location.href);
    url.searchParams.set('party', code);
    try {
      await navigator.clipboard.writeText(url.toString());
    } catch {}
    if (el.duoCopyToast) {
      el.duoCopyToast.style.color = '#4ADE80';
      el.duoCopyToast.textContent = `🔗 초대 링크 복사 완료! (?party=${code}) 친구에게 공유하세요!`;
      el.duoCopyToast.classList.remove('hidden');
    }
  });

  el.duoStartBattleBtn?.addEventListener('click', () => {
    const code = (el.duoJoinInput?.value || '').trim().toUpperCase().slice(0, 8) || activePartyCode;
    el.duoPartyModal?.classList.add('hidden');
    if (onlineClient?.roomId) onlineClient.clearSession();
    const sess = loadSocialSession();
    const myNick = sess?.nickname || '나';
    const playerChar = ui.charSelect?.value || 'M01_MOCHI';
    launchMatchSpec({
      gameMode: '2v2_team',
      matchLabel: `🤝 2:2 듀오 팀전 (#${code})`,
      customRoster: [
        { teamId: 1, charKey: playerChar, x: 180, facing: 1, controller: 'human', name: `[블루1] ${myNick}` },
        { teamId: 2, charKey: 'F11_BERRY', x: 1210, facing: -1, controller: 'ai', name: '[레드1] 크림에이스' },
        { teamId: 1, charKey: 'M03_CHOCO', x: 360, facing: 1, controller: 'ai', name: `[블루2] 듀오파트너` },
        { teamId: 2, charKey: 'F14_MACARON', x: 1420, facing: -1, controller: 'ai', name: '[레드2] 마카롱킹' },
      ],
    });
  });

  el.duoCloseBtn?.addEventListener('click', () => {
    el.duoPartyModal?.classList.add('hidden');
    if (onlineClient?.roomId) onlineClient.clearSession();
  });

  // Auto-open Friend Invite modal if ?party=XXXX is in URL!
  const urlParty = new URLSearchParams(window.location.search).get('party');
  // A restored room session already belongs to this player. Replaying the
  // invite on reload would leave that room before trying to join it again.
  if (urlParty && !onlineClient?.roomId && /^[A-Za-z0-9]{4,8}$/.test(urlParty)) {
    openDuoPartyModal(urlParty.toUpperCase());
  }

  // Card 3: Speed-Kill Cumulative Score Ranker Leaderboard
  function renderScoreRankers() {
    if (!el.schoolTopList) return;
    const sess = loadSocialSession();
    const myNick = sess?.nickname || '말랑랭커';
    if (el.schoolMyInput && !el.schoolMyInput.value) el.schoolMyInput.value = myNick;

    if (el.myRankerSummaryBox) {
      const bestTxt = econ.bestClearSec > 0 ? `⚡ 최단 ${econ.bestClearSec}초 컷` : '첫 빠른 처치 도전!';
      const label = document.createElement('span'); label.className = 'sr-rank'; label.textContent = '내 연습';
      const name = document.createElement('span'); name.className = 'sr-name';
      name.textContent = `${myNick} · ${bestTxt} (${econ.totalWins}승)`;
      const score = document.createElement('span'); score.className = 'sr-score';
      score.textContent = `${econ.cumulativeScore.toLocaleString()}점`;
      el.myRankerSummaryBox.replaceChildren(label, name, score);
    }
    // Preserve the AI practice opponents without presenting their invented
    // scores as an online ranking.
    el.schoolTopList.replaceChildren(...DEFAULT_TOP_RANKERS.map((r) => {
      const row = document.createElement('div'); row.className = 'school-rank-row';
      const label = document.createElement('span'); label.className = 'sr-rank'; label.textContent = '연습 AI';
      const name = document.createElement('span'); name.className = 'sr-name'; name.textContent = r.name;
      row.append(label, name);
      return row;
    }));
  }

  el.schoolWarCard?.addEventListener('click', () => {
    engine.audio.ensureContext();
    renderScoreRankers();
    el.schoolTopModal?.classList.remove('hidden');
  });

  el.schoolSaveBtn?.addEventListener('click', () => {
    const newNick = (el.schoolMyInput?.value || '').trim().slice(0, 16);
    if (newNick.length < 2) {
      if (el.myRankerSummaryBox) el.myRankerSummaryBox.querySelector('.sr-name').textContent = '⚠️ 닉네임은 2자 이상 입력해 주세요.';
      return;
    }
    const sess = loadSocialSession() || { provider: 'google', uid: 'local', userId: 'google_local', nickname: newNick };
    if (isNicknameTaken(newNick, `${sess.provider}:${sess.uid}`)) {
      if (el.myRankerSummaryBox) {
        const nameEl = el.myRankerSummaryBox.querySelector('.sr-name');
        if (nameEl) nameEl.innerHTML = `<span style="color:#FB7185;">⚠️ "${newNick}"은(는) 이미 사용 중인 랭커 닉네임입니다!</span>`;
      }
      return;
    }
    sess.nickname = newNick;
    upsertAccount({ provider: sess.provider, uid: sess.uid, nickname: newNick, accountLabel: sess.accountLabel || '' });
    saveSocialSession(sess);
    applySessionToProfile(sess);
    renderScoreRankers();
  });

  el.schoolStartBtn?.addEventListener('click', () => {
    el.schoolTopModal?.classList.add('hidden');
    const sess = loadSocialSession();
    const myNick = sess?.nickname || '랭커도전자';
    const topRival = DEFAULT_TOP_RANKERS[Math.floor(Math.random() * 5)];
    const playerChar = ui.charSelect?.value || 'M01_MOCHI';
    launchMatchSpec({
      gameMode: '1v1_ai',
      matchLabel: `🎯 AI 연습 (${myNick} vs ${topRival.name})`,
      customRoster: [
        { teamId: 1, charKey: playerChar, x: 205, facing: 1, controller: 'human', name: myNick },
        { teamId: 2, charKey: 'F11_BERRY', x: 1395, facing: -1, controller: 'ai', name: `👑 ${topRival.name}` },
      ],
    });
  });

  el.schoolCloseBtn?.addEventListener('click', () => el.schoolTopModal?.classList.add('hidden'));

  // 4) 상점 — 코인 꾸미기 + 확정형 유료 3종 (확률형 없음)
  let entitlements = loadEntitlements();
  let adState = loadAdState();
  let matchesSinceInterstitial = 0;
  let pendingRewardKinds = new Set();

  function syncBillingStatus(message = '', tone = '') {
    if (!el.billingStatus) return;
    el.billingStatus.textContent = message;
    el.billingStatus.style.color = tone === 'error' ? '#FB7185' : tone === 'ok' ? '#4ADE80' : '#CBD5E1';
  }

  function renderFixedProducts() {
    if (!el.fixedShopGrid) return;
    el.fixedShopGrid.innerHTML = FIXED_PRODUCTS.map((product) => {
      const owned = ownedKind(entitlements, product.kind);
      const price = priceLabel(product, livePrice(product.sku));
      const lines = product.lines.map((l) => `<li>${l}</li>`).join('');
      return `<div class="fixed-pack-card${owned ? ' owned' : ''}" data-kind="${product.kind}">
        <div class="fixed-pack-head">
          <strong>${product.title}</strong>
          <span class="fixed-pack-price">${owned ? '✅ 보유 중' : price}</span>
        </div>
        <ul class="fixed-pack-lines">${lines}</ul>
        <p class="fixed-pack-note">${product.note}</p>
        <button type="button" class="shop-buy-btn fixed-pack-buy" data-sku="${product.sku}" ${owned ? 'disabled' : ''}>
          ${owned ? '✅ 적용됨' : `${price} 구매`}
        </button>
      </div>`;
    }).join('');
    el.fixedShopGrid.querySelectorAll('.fixed-pack-buy').forEach((btn) => {
      btn.addEventListener('click', () => buyFixedProduct(btn.dataset.sku));
    });
    const adfree = productByKind('adfree');
    if (el.starterTopBtn) el.starterTopBtn.classList.toggle('purchased', Boolean(entitlements.starter));
    if (el.passTopBtn) el.passTopBtn.classList.toggle('purchased', Boolean(entitlements.seasonPass?.purchasedAt));
    renderPassTrack();
  }

  function renderPassTrack() {
    if (!el.passTrackList) return;
    const owned = Boolean(entitlements.seasonPass?.purchasedAt);
    const claimed = Number(econ.claimedPassTier || 0);
    el.passTrackList.innerHTML = SEASON_PASS_TIERS.map((t) => {
      const reached = owned && econ.cumulativeScore >= t.score;
      const done = owned && claimed >= t.tier;
      return `<li class="pass-track-row${done ? ' done' : reached ? ' ready' : ''}">
        <span>Tier ${t.tier}</span><span>${t.label}</span><span>${done ? '✅' : reached ? '🎁 수령 가능' : `${t.score.toLocaleString()}점`}</span>
      </li>`;
    }).join('') + (owned ? '' : '<li class="pass-track-row muted"><span>잠김</span><span>시즌 패스를 구매하면 위 5단계 고정 보상을 받습니다.</span><span>-</span></li>');
    const pending = seasonPassPendingTiers(econ.cumulativeScore, claimed, owned);
    if (pending.length) {
      for (const t of pending) {
        if (t.reward.type === 'coin') econ.coins += t.reward.amount;
        else if (!econ.owned.includes(t.reward.id)) econ.owned.push(t.reward.id);
        econ.claimedPassTier = t.tier;
      }
      econ.seasonPassLevel = Math.max(1, Number(econ.claimedPassTier) || 1);
      saveEconomy(econ);
      updateEconomyHud();
      syncBillingStatus(`🎁 시즌 패스 ${pending.map((t) => `Tier ${t.tier}`).join(', ')} 보상 지급 완료!`, 'ok');
    }
  }

  // 구매 확정 처리 — 네이티브 결제 결과(또는 복원)가 왔을 때만 재화를 준다.
  function grantPurchase(sku) {
    const result = applyPurchase(entitlements, sku);
    if (!result.granted) {
      const reason = result.reason === 'already_owned' ? '이미 보유한 상품이에요.' : '상품 정보를 확인하지 못했어요.';
      syncBillingStatus(reason, 'error');
      return;
    }
    entitlements = saveEntitlements(result.entitlements);
    const product = result.product;
    if (product.grants.coins) econ.coins += product.grants.coins;
    for (const id of product.grants.items || []) if (!econ.owned.includes(id)) econ.owned.push(id);
    saveEconomy(econ);
    engine.audio.playApplause();
    syncBillingStatus(`✅ ${product.title} 적용 완료! ${product.lines.join(' · ')}`, 'ok');
    renderShop();
    syncRemoveAdsUi();
  }

  function buyFixedProduct(sku) {
    const product = productBySku(sku);
    if (!product) return;
    engine.audio.ensureContext();
    if (ownedKind(entitlements, product.kind)) {
      syncBillingStatus('이미 보유한 상품이에요.', 'ok');
      return;
    }
    if (!hasBillingBridge()) {
      syncBillingStatus('스토어 결제는 휴대폰에 설치한 《볼탱이 대전》 앱에서 진행할 수 있어요.', 'error');
      return;
    }
    const res = requestPurchase(sku);
    if (!res.ok) {
      syncBillingStatus(`⚠️ ${res.error}`, 'error');
      return;
    }
    syncBillingStatus('🛒 스토어 결제창을 여는 중입니다...');
  }

  window.__onBoltaengPurchaseResult = (payload) => {
    let parsed = payload;
    try {
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    } catch {}
    if (!parsed || typeof parsed !== 'object') return;
    if (parsed.ok && parsed.sku) {
      grantPurchase(String(parsed.sku));
      return;
    }
    if (parsed.code === 'cancelled') {
      syncBillingStatus('결제를 취소했어요.');
      return;
    }
    syncBillingStatus(`⚠️ 결제를 마치지 못했어요. (${parsed.message || parsed.code || 'unknown'})`, 'error');
  };

  function handleRestoreList(skus) {
    const list = Array.isArray(skus) ? skus : [];
    let restored = 0;
    for (const sku of list) {
      const before = entitlements;
      const result = applyPurchase(before, sku);
      if (result.granted) {
        entitlements = result.entitlements;
        restored += 1;
      }
    }
    if (restored) {
      entitlements = saveEntitlements(entitlements);
      for (const sku of list) {
        const product = productBySku(sku);
        if (!product) continue;
        if (product.grants.coins) econ.coins += product.grants.coins;
        for (const id of product.grants.items || []) if (!econ.owned.includes(id)) econ.owned.push(id);
      }
      saveEconomy(econ);
      syncBillingStatus(`🔄 구매 복원 완료 (${restored}건)`, 'ok');
    } else {
      syncBillingStatus('복원할 구매 내역이 없어요.');
    }
    renderShop();
    syncRemoveAdsUi();
  }

  window.__onBoltaengRestoreResult = (payload) => {
    let parsed = payload;
    try {
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    } catch {}
    handleRestoreList(parsed?.skus);
  };

  function renderShop() {
    updateEconomyHud();
    renderFixedProducts();
    if (!el.shopItemsGrid) return;
    const items = COSMETIC_ITEMS[currentShopTab] || [];
    el.shopItemsGrid.innerHTML = items.map((item) => {
      const owned = econ.owned.includes(item.id);
      const equipped = econ.equipped[currentShopTab] === item.id;
      const btnLabel = equipped ? '✅ 장착 중' : owned ? '장착하기' : `🪙 ${item.price}`;
      return `<div class="shop-item-card${equipped ? ' equipped' : ''}">
        <div class="shop-item-head">
          <span class="shop-rarity ${item.rarity.toLowerCase()}">${item.rarity}</span>
          <strong>${item.name}</strong>
        </div>
        <p class="shop-item-desc">${item.desc}</p>
        <button type="button" class="shop-buy-btn${equipped ? ' active' : ''}" data-item-id="${item.id}" data-price="${item.price}">
          ${btnLabel}
        </button>
      </div>`;
    }).join('');

    el.shopItemsGrid.querySelectorAll('.shop-buy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.itemId;
        const price = Number(btn.dataset.price || 0);
        if (econ.owned.includes(id)) {
          econ.equipped[currentShopTab] = id;
          saveEconomy(econ);
          engine.audio.playSkillCharge();
          renderShop();
        } else if (econ.coins >= price) {
          econ.coins -= price;
          econ.owned.push(id);
          econ.equipped[currentShopTab] = id;
          saveEconomy(econ);
          engine.audio.playApplause();
          renderShop();
        } else if (el.goldenOvenStatus) {
          el.goldenOvenStatus.textContent = '🪙 코인이 부족해요! 대전 승리·오늘의 오븐 보상·시즌 패스로 모을 수 있어요.';
        }
      });
    });
  }

  el.openShopBtn?.addEventListener('click', () => {
    engine.audio.ensureContext();
    renderShop();
    el.shopModal?.classList.remove('hidden');
    maybeShowInterstitial('lobby_return');
  });
  el.shopCloseBtn?.addEventListener('click', () => el.shopModal?.classList.add('hidden'));

  el.shopTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      currentShopTab = tab.dataset.shopTab || 'hats';
      el.shopTabs.forEach((t) => t.classList.toggle('active', t === tab));
      renderShop();
    });
  });

  el.goldenOvenBtn?.addEventListener('click', () => {
    if (econ.gachaUsed >= DAILY_OVEN_SIZE) return;
    const reward = claimDailyOvenReward();
    if (el.goldenOvenStatus) {
      el.goldenOvenStatus.textContent = reward.duplicate
        ? `🎁 ${reward.label} (오늘 ${econ.gachaUsed}/${DAILY_OVEN_SIZE}회)`
        : `🎁 ${reward.label} 확정 지급! (오늘 ${econ.gachaUsed}/${DAILY_OVEN_SIZE}회 · 확률 없음)`;
    }
    saveEconomy(econ);
    engine.audio.playApplause();
    renderShop();
  });

  // 5) 2v2 Ghost Support Bar + 보상형 광고(옵트인) + 전면 광고 쿨다운 + 인앱 리뷰 훅
  el.ghostWindBtn?.addEventListener('click', () => engine.useGhostSupport('wind_shield'));
  el.ghostSugarBtn?.addEventListener('click', () => engine.useGhostSupport('sugar_boost'));

  let doubledThisMatch = false;
  let scoreRecordedThisMatch = false;
  let lastEarnedScore = 0;
  let pendingRewardKind = '';

  function hasRewardedBridge() {
    return typeof window.BoltaengAds?.showRewarded === 'function';
  }

  function toastReward(message) {
    if (!el.rewardAdToast) return;
    el.rewardAdToast.textContent = message;
    el.rewardAdToast.classList.remove('hidden');
  }

  function rewardAvailabilityText(ctx) {
    if (!hasRewardedBridge()) return '광고는 휴대폰에 설치한 앱에서 볼 수 있어요.';
    if (ctx.inGrace) return '';
    if (ctx.remainingToday <= 0) return '오늘 볼 수 있는 보상형 광고를 모두 보셨어요(내일 다시).';
    if (ctx.cooldownLeftMs > 0) return `광고는 ${Math.ceil(ctx.cooldownLeftMs / 1000)}초 뒤에 다시 볼 수 있어요.`;
    return '';
  }

  function requestRewardedAd(kind) {
    if (kind === 'double' && doubledThisMatch) return;
    if (pendingRewardKind) return;
    const ctx = canShowRewarded(adState, { now: Date.now(), sessionStartedAt: sessionStartedAt() });
    if (!ctx.ok) {
      toastReward(`⏳ ${rewardAvailabilityText(ctx) || '지금은 광고를 볼 수 없어요.'}`);
      return;
    }
    if (!hasRewardedBridge()) {
      toastReward('🎬 보상형 광고는 휴대폰에 설치한 《볼탱이 대전》 앱에서 볼 수 있어요.');
      return;
    }
    pendingRewardKind = kind;
    adState = saveAdState(recordRewarded(adState));
    try {
      window.BoltaengAds.showRewarded();
      toastReward('🎬 광고를 불러오는 중입니다...');
    } catch {
      pendingRewardKind = '';
      toastReward('⚠️ 광고를 열지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  function grantRewarded(kind) {
    if (kind === 'double') {
      doubledThisMatch = true;
      const bonusScore = Math.max(200, lastEarnedScore);
      econ.coins += 200;
      econ.cumulativeScore += bonusScore;
      saveEconomy(econ);
      updateEconomyHud();
      applySessionToProfile(loadSocialSession());
      engine.audio.playApplause();
      toastReward(`🎬 2배 보상 완료! 코인 +200🪙 & 스코어 +${bonusScore.toLocaleString()}점 추가 누적 (총 ${econ.cumulativeScore.toLocaleString()}점)!`);
      if (el.doubleRewardAdBtn) {
        el.doubleRewardAdBtn.disabled = true;
        el.doubleRewardAdBtn.textContent = '✅ 2배 보상 수령 완료!';
      }
      return;
    }
    if (kind === 'rewind') rewindOneTurn();
  }

  window.__onBoltaengRewardEarned = () => {
    const kind = pendingRewardKind;
    pendingRewardKind = '';
    if (kind) grantRewarded(kind);
  };

  window.__onBoltaengRewardClosed = (earned) => {
    if (earned === true) return;
    pendingRewardKind = '';
  };

  el.doubleRewardAdBtn?.addEventListener('click', () => requestRewardedAd('double'));
  el.rewindAdBtn?.addEventListener('click', () => requestRewardedAd('rewind'));

  function rewindOneTurn() {
    if (engine.gameMode !== '1v1_ai') return;
    const me = engine.carts[0];
    if (!me) return;
    me.alive = true;
    me.droppedOut = false;
    me.hp = Math.max(45, Math.round(me.maxHp * 0.45));
    me.y = Math.min(me.y, 460);
    engine.phase = 'AIM';
    engine.activeActor = me;
    engine.turnTimerFrames = 18 * 60;
    engine.turnTimeLeft = 18;
    ui.gameOverModal?.classList.add('hidden');
    engine.spawnFloatingText(me.x, me.y - 70, '⏪ 1턴 되감기 부활! 역전 찬스!', '#38BDF8', 22);
    engine.audio.playSkillCharge();
    engine.notifyHud();
  }

  // 전면 광고 — 로비 복귀 시점에만, 3분 간격·2판 경과·보상형 직후 금지.
  function maybeShowInterstitial(surface) {
    const ctx = canShowInterstitial(adState, {
      now: Date.now(),
      surface,
      adsRemoved: checkIsAdsRemoved(),
      matchesSinceLast: matchesSinceInterstitial,
    });
    if (!ctx.ok) return false;
    try {
      if (typeof window.AndroidBridge?.showInterstitialAd === 'function') {
        window.AndroidBridge.showInterstitialAd();
      } else if (typeof window.BoltaengAds?.showInterstitial === 'function') {
        window.BoltaengAds.showInterstitial();
      } else {
        return false;
      }
      adState = saveAdState(recordInterstitial(adState));
      matchesSinceInterstitial = 0;
      return true;
    } catch {
      return false;
    }
  }

  // Sync Ghost Support Bar, Speed-Kill Cumulative Score & Rewarded Ad buttons
  const origOnHudUpdate = engine.onHudUpdate;
  engine.onHudUpdate = (state) => {
    origOnHudUpdate?.(state);
    if (el.ghostSupportBar) {
      const hasGhost = state.gameMode === '2v2_team' &&
        state.phase !== 'GAME_OVER' &&
        state.carts?.some((c) => c.teamId === 1 && !c.alive && c.ghostSupportReady) &&
        state.carts?.some((c) => c.teamId === 1 && c.alive);
      el.ghostSupportBar.classList.toggle('hidden', !hasGhost);
    }
    if (state.phase === 'GAME_OVER') {
      if (!scoreRecordedThisMatch && state.lastMatchScoreInfo) {
        scoreRecordedThisMatch = true;
        const info = state.lastMatchScoreInfo;
        lastEarnedScore = info.totalScore;
        econ.cumulativeScore += info.totalScore;
        econ.coins += info.won ? 150 : 40;
        if (info.won) {
          econ.totalWins = (econ.totalWins || 0) + 1;
          econ.winStreak = (econ.winStreak || 0) + 1;
          if (!econ.bestClearSec || info.elapsedSec < econ.bestClearSec) {
            econ.bestClearSec = info.elapsedSec;
          }
        } else {
          econ.winStreak = 0;
        }
        matchesSinceInterstitial += 1;
        saveEconomy(econ);
        updateEconomyHud();
        applySessionToProfile(loadSocialSession());
        if (el.scoreBreakdownText) {
          if (info.won) {
            const bungeeTxt = info.bungeeBonus > 0 ? ` + 번지 +${info.bungeeBonus}` : '';
            el.scoreBreakdownText.textContent = `🏆 +${info.totalScore.toLocaleString()}점 누적! (기본 ${info.baseScore} + ⚡빠른 처치 보너스 +${info.speedBonus.toLocaleString()}${bungeeTxt} · ${info.elapsedSec}초/${info.turns}턴 컷 | 총 ${econ.cumulativeScore.toLocaleString()}점)`;
          } else {
            el.scoreBreakdownText.textContent = `참여 점수 +${info.totalScore}점 누적 (총 ${econ.cumulativeScore.toLocaleString()}점)`;
          }
        }
        // 인앱 리뷰 — 승리 직후(첫 승리·3연승·5승 단위)에만, 별점 게이팅 없음.
        if (info.won) {
          maybeRequestStoreReview({
            victory: true,
            firstWin: econ.totalWins === 1,
            winStreak: econ.winStreak,
            totalWins: econ.totalWins,
          });
        }
        renderPassTrack();
      }
      if (el.doubleRewardAdBtn && !doubledThisMatch) {
        el.doubleRewardAdBtn.disabled = false;
        el.doubleRewardAdBtn.textContent = '🎬 광고 보고 코인·스코어 2배!';
      }
      if (el.rewindAdBtn) {
        const lostSingle = state.gameMode === '1v1_ai' && state.carts?.[0] && !state.carts[0].alive;
        el.rewindAdBtn.classList.toggle('hidden', !lostSingle);
      }
    } else {
      doubledThisMatch = false;
      scoreRecordedThisMatch = false;
      lastEarnedScore = 0;
      el.rewardAdToast?.classList.add('hidden');
      if (el.scoreBreakdownText) el.scoreBreakdownText.textContent = '';
    }
  };

  updateEconomyHud();

  // 6) Landscape Soft-Keyboard Protection (Never let keyboard cover Nickname / Invite / Affiliation inputs!)
  let focusedTextInput = null;
  let nativeKeyboardOpen = false;

  function syncKeyboardOpenClass() {
    const vv = window.visualViewport;
    const vvShrunk = Boolean(vv && window.innerHeight > 220 && vv.height < window.innerHeight * 0.82);
    const activeTag = document.activeElement?.tagName;
    const hasInputFocus = Boolean(
      focusedTextInput ||
      (activeTag === 'INPUT' && document.activeElement?.type !== 'range' && document.activeElement?.type !== 'radio' && document.activeElement?.type !== 'checkbox') ||
      activeTag === 'TEXTAREA'
    );
    const kbdActive = Boolean(nativeKeyboardOpen || vvShrunk || (hasInputFocus && window.innerHeight <= 520));
    document.body.classList.toggle('kbd-open', kbdActive);
  }

  window.__onBoltaengKeyboardState = (isOpen) => {
    nativeKeyboardOpen = Boolean(isOpen);
    syncKeyboardOpenClass();
    window.dispatchEvent(new Event('resize'));
  };

  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['range', 'radio', 'checkbox', 'button', 'submit'].includes(t.type)))) {
      focusedTextInput = t;
      syncKeyboardOpenClass();
      setTimeout(() => {
        try { t.scrollIntoView({ block: 'nearest', behavior: 'instant' }); } catch {}
      }, 60);
    }
  });

  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      const stillInput = a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['range', 'radio', 'checkbox', 'button', 'submit'].includes(a.type)));
      if (!stillInput) focusedTextInput = null;
      syncKeyboardOpenClass();
    }, 80);
  });

  window.visualViewport?.addEventListener('resize', syncKeyboardOpenClass);

  // 7) 하단 배너(safe area) + 확정형 광고 영구 제거 ₩4,900 (Google Play/App Store 결제)
  const ADS_REMOVED_KEY = 'boltaengi_ads_removed_v1';
  const removeAdsTopBtn = document.getElementById('removeAdsTopBtn');
  const shopRemoveAdsBox = document.getElementById('shopRemoveAdsBox');
  const shopRemoveAdsBtn = document.getElementById('shopRemoveAdsBtn');
  const shopRestoreAdsBtn = document.getElementById('shopRestoreAdsBtn');
  const webBottomBannerBar = document.getElementById('webBottomBannerBar');
  const webBannerRemoveAdsBtn = document.getElementById('webBannerRemoveAdsBtn');

  function checkIsAdsRemoved() {
    try {
      if (ownedKind(entitlements, 'adfree')) return true;
      if (typeof window.AndroidBridge?.isAdsRemoved === 'function' && window.AndroidBridge.isAdsRemoved()) {
        localStorage.setItem(ADS_REMOVED_KEY, '1');
        return true;
      }
      return localStorage.getItem(ADS_REMOVED_KEY) === '1';
    } catch {
      return false;
    }
  }

  function getFormattedRemoveAdsPrice() {
    const product = productByKind('adfree');
    return priceLabel(product, livePrice(product.sku));
  }

  function syncRemoveAdsUi() {
    const removed = checkIsAdsRemoved();
    const isNativeAndroid = Boolean(window.AndroidBridge);
    const priceTxt = getFormattedRemoveAdsPrice();

    // Android 앱에서는 네이티브 AdMob 배너 바가 WebView 아래에 따로 그려진다.
    // 웹/브라우저에서는 #webBottomBannerBar를 safe-area 위에 띄운다.
    const showWebBanner = !isNativeAndroid && !removed;
    if (webBottomBannerBar) {
      webBottomBannerBar.classList.toggle('hidden', !showWebBanner);
    }
    document.body.classList.toggle('has-web-bottom-banner', showWebBanner);

    if (removeAdsTopBtn) {
      if (removed) {
        removeAdsTopBtn.textContent = '✅ 광고제거됨';
        removeAdsTopBtn.classList.add('purchased');
      } else {
        removeAdsTopBtn.textContent = `🚫 광고제거 ${priceTxt}`;
        removeAdsTopBtn.classList.remove('purchased');
      }
    }
    if (shopRemoveAdsBtn) {
      shopRemoveAdsBtn.disabled = removed;
      shopRemoveAdsBtn.textContent = removed ? '✅ 영구 적용됨' : `${priceTxt} 구매`;
    }
    if (shopRemoveAdsBox) {
      shopRemoveAdsBox.classList.toggle('purchased', removed);
    }
    window.dispatchEvent(new Event('resize'));
  }

  function triggerRemoveAdsPurchase() {
    engine.audio.ensureContext();
    if (checkIsAdsRemoved()) {
      syncBillingStatus('✅ 이미 배너·전면 광고 영구 제거가 적용되어 있습니다!', 'ok');
      return;
    }
    buyFixedProduct(productByKind('adfree').sku);
  }

  window.__onBoltaengAdsRemoved = (removed) => {
    try {
      if (removed) localStorage.setItem(ADS_REMOVED_KEY, '1');
      else localStorage.removeItem(ADS_REMOVED_KEY);
    } catch {}
    if (removed && !ownedKind(entitlements, 'adfree')) {
      grantPurchase(productByKind('adfree').sku);
      return;
    }
    syncRemoveAdsUi();
  };

  removeAdsTopBtn?.addEventListener('click', triggerRemoveAdsPurchase);
  shopRemoveAdsBtn?.addEventListener('click', triggerRemoveAdsPurchase);
  webBannerRemoveAdsBtn?.addEventListener('click', triggerRemoveAdsPurchase);
  el.starterTopBtn?.addEventListener('click', () => buyFixedProduct(productByKind('starter').sku));
  el.passTopBtn?.addEventListener('click', () => buyFixedProduct(productByKind('season_pass').sku));
  shopRestoreAdsBtn?.addEventListener('click', () => {
    if (requestRestore()) {
      syncBillingStatus('🔄 스토어 구매 내역을 확인하고 있습니다...');
    } else {
      syncBillingStatus('스토어 결제는 휴대폰에 설치한 앱에서 진행할 수 있어요.', 'error');
    }
  });

  // 스토어에서 '광고 제거'만 남은 경우에도 복원 결과로 전체 상품을 맞춘다.
  if (hasBillingBridge()) {
    setTimeout(() => {
      try {
        requestRestore();
      } catch {}
    }, 1500);
  }

  syncRemoveAdsUi();
  renderFixedProducts();
}
