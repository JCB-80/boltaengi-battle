import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('v4: 확정형 유료 3종만 있고 확률형(가챠) 상품이 없다', async ()=>{
  const m = await import('../src/monetization.js');
  assert.deepEqual(m.FIXED_PRODUCTS.map((p)=>p.kind), ['starter','adfree','season_pass']);
  assert.deepEqual(m.FIXED_PRODUCTS.map((p)=>p.priceKrw), [1900, 4900, 6900]);
  for (const p of m.FIXED_PRODUCTS) {
    assert.ok(p.lines.length >= 3, `${p.kind} 보상 내역 3줄 이상`);
    assert.ok(p.oneTime === true);
    assert.equal(/확률|뽑기|가챠|gacha/i.test(`${p.title} ${p.lines.join(' ')}`), false);
  }
  const src = read('src/monetization.js');
  assert.equal(/Math\.random/.test(src), false, '유료 상품에 난수 없음');
});

test('v4: 구매는 멱등이고 시즌 패스는 누적 점수 문턱의 고정 보상만 준다', async ()=>{
  const m = await import('../src/monetization.js');
  let ent = { starter:false, adfree:false, seasonPass:null, restoredAt:0 };
  const first = m.applyPurchase(ent, 'boltaengi_adfree_4900');
  assert.equal(first.granted, true);
  ent = first.entitlements;
  assert.equal(m.ownedKind(ent, 'adfree'), true);
  const again = m.applyPurchase(ent, 'boltaengi_adfree_4900');
  assert.equal(again.granted, false);
  assert.equal(again.reason, 'already_owned');
  const pass = m.applyPurchase(ent, 'boltaengi_pass_6900');
  ent = pass.entitlements;
  assert.equal(m.ownedKind(ent, 'season_pass'), true);
  assert.equal(m.seasonPassTierFor(0, true), 0);
  assert.equal(m.seasonPassTierFor(8000, true), 2);
  assert.equal(m.seasonPassTierFor(8000, false), 0);
  const pending = m.seasonPassPendingTiers(16000, 1, true);
  assert.deepEqual(pending.map((t)=>t.tier), [2,3]);
  for (const t of m.SEASON_PASS_TIERS) assert.ok(t.reward && t.label, `tier ${t.tier} 보상 정의`);
});

test('v4: 오늘의 오븐은 날짜로만 정해지는 확정 보상 3개다(난수·확률표 없음)', ()=>{
  const src = read('src/bakeryUi.js');
  assert.match(src, /function dailyOvenPlan\(/);
  assert.match(src, /function claimDailyOvenReward\(/);
  const claim = src.slice(src.indexOf('function claimDailyOvenReward('), src.indexOf('function renderDailyOvenPlan('));
  assert.equal(/Math\.random/.test(claim), false, '보상 지급에 난수 없음');
  assert.equal(/pct|확률표|GOLDEN_OVEN/.test(src), false, '확률표/가챠 상수 제거');
  assert.equal(/황금 오븐|무료 뽑기/.test(src), false);
  const html = read('index.html');
  assert.equal(/goldenOvenGachaBtn|goldenOvenOddsList|황금 오븐/.test(html), false, '상점에 뽑기 UI 없음');
  assert.match(html, /dailyOvenList/);
  assert.match(html, /id="dailyOvenBtn"/);
});

test('v4: 광고는 보상형 옵트인 상한·쿨다운, 전면은 메뉴 전환에서만 3분 간격', async ()=>{
  const a = await import('../src/adPolicy.js');
  const now = Date.UTC(2026, 11, 20, 3, 0, 0);
  let state = a.createAdState({ day: '2026-12-20' });
  const grace = a.canShowRewarded(state, { now, sessionStartedAt: now - 60_000 });
  assert.equal(grace.ok, true, '첫 15분은 광고 없이 지급(면제)');
  assert.equal(grace.inGrace, true);
  const afterGrace = a.canShowRewarded(state, { now, sessionStartedAt: now - 20 * 60_000 });
  assert.equal(afterGrace.ok, true);
  state = a.recordRewarded(state, now);
  const cooling = a.canShowRewarded(state, { now: now + 1000, sessionStartedAt: now - 20 * 60_000 });
  assert.equal(cooling.ok, false);
  assert.ok(cooling.cooldownLeftMs > 0);
  const capped = { ...a.createAdState({ day: '2026-12-20' }), rewardedToday: 30 };
  assert.equal(a.canShowRewarded(capped, { now, sessionStartedAt: 0 }).reason, 'daily_cap');

  assert.equal(a.canShowInterstitial(state, { now, surface: 'game_start', adsRemoved: false, matchesSinceLast: 5 }).ok, false);
  assert.equal(a.canShowInterstitial(state, { now, surface: 'lobby_return', adsRemoved: true, matchesSinceLast: 5 }).ok, false);
  assert.equal(a.canShowInterstitial(state, { now, surface: 'lobby_return', adsRemoved: false, matchesSinceLast: 1 }).ok, false);
  state = a.recordInterstitial(state, now);
  const cooldown = a.canShowInterstitial(state, { now: now + 1000, surface: 'lobby_return', adsRemoved: false, matchesSinceLast: 5 });
  assert.equal(cooldown.ok, false);
  assert.equal(cooldown.reason, 'cooldown');
  const allowed = a.canShowInterstitial(
    { ...state, rewardedAt: 0 },
    { now: now + 4 * 60_000, surface: 'lobby_return', adsRemoved: false, matchesSinceLast: 5 }
  );
  assert.equal(allowed.ok, true);
});

test('v4: 인앱 리뷰는 승리 직후 첫 승리·3연승만, 60일 쿨다운·연 3회', async ()=>{
  const r = await import('../src/reviewHook.js');
  const now = Date.UTC(2026, 11, 20);
  const base = { lastAt: 0, count: 0, year: 2026 };
  assert.equal(r.evaluateReviewPrompt(base, { victory: false, firstWin: true, winStreak: 1, totalWins: 1 }, now).due, false);
  assert.equal(r.evaluateReviewPrompt(base, { victory: true, firstWin: false, winStreak: 2, totalWins: 7 }, now).due, false);
  const first = r.evaluateReviewPrompt(base, { victory: true, firstWin: true, winStreak: 1, totalWins: 1 }, now);
  assert.equal(first.due, true);
  assert.equal(first.trigger, 'first_win');
  const streak = r.evaluateReviewPrompt({ lastAt: 0, count: 1, year: 2026 }, { victory: true, firstWin: false, winStreak: 3, totalWins: 9 }, now);
  assert.equal(streak.trigger, 'win_streak');
  const cooled = r.evaluateReviewPrompt({ lastAt: now - 10 * 86400000, count: 1, year: 2026 }, { victory: true, firstWin: true, winStreak: 1, totalWins: 1 }, now);
  assert.equal(cooled.due, false, '60일 쿨다운');
  const capped = r.evaluateReviewPrompt({ lastAt: 0, count: 3, year: 2026 }, { victory: true, firstWin: true, winStreak: 1, totalWins: 1 }, now);
  assert.equal(capped.due, false, '연 3회 상한');
  assert.equal(/별점|rating/i.test(read('src/reviewHook.js').replace(/별점 게이팅 없음/g, '')), false, '별점 게이팅 없음');
});
