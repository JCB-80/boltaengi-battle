// 볼탱이 대전 — 톱니형(sawtooth) 난이도 곡선 + 기승전결 4단계 메커니즘 교육
// - 매 턴을 '웨이브'로 보고 긴장(tension) → 완화(breather)를 톱니처럼 반복한다.
// - 초반 2턴은 완만한 진입(기), 3~4턴은 조합(승), 5~6턴은 반전(전), 7턴 이후는 숙련 보상(결).

export const SAWTOOTH_DIFFICULTY_CURVE = [
  // 웨이브(턴)별 난이도 예산: 낮게 진입 → 3턴 상승 → 4번째에 한 번 쉬어가는 톱니형
  { tension: 0.20, aiNoiseMult: 1.45, breather: true },
  { tension: 0.35, aiNoiseMult: 1.25, breather: false },
  { tension: 0.55, aiNoiseMult: 1.05, breather: false },
  { tension: 0.90, aiNoiseMult: 0.75, breather: false },
  { tension: 0.30, aiNoiseMult: 1.30, breather: true },
  { tension: 0.50, aiNoiseMult: 1.10, breather: false },
  { tension: 0.72, aiNoiseMult: 0.90, breather: false },
  { tension: 1.00, aiNoiseMult: 0.70, breather: false },
  { tension: 0.35, aiNoiseMult: 1.20, breather: true },
];

export const KISHOTENKETSU_STAGES = [
  {
    key: 'ki',
    label: '기(起)',
    title: '기 · 무위험 체험',
    objective: '이동 · 각도 · 파워를 마음껏 만져 보세요',
    fromTurn: 1,
    toTurn: 2,
    tip: '🎒 기(起): 첫 두 턴은 완만한 연습 구간!',
  },
  {
    key: 'sho',
    label: '승(承)',
    title: '승 · 조합 배우기',
    objective: '구슬 + 스킬 모드를 바꿔 연계 발사!',
    fromTurn: 3,
    toTurn: 4,
    tip: '🎒 승(承): 구슬과 스킬을 조합해 보세요!',
  },
  {
    key: 'ten',
    label: '전(轉)',
    title: '전 · 판 뒤집기 반전',
    objective: '바람 · 날씨가 바뀌는 반전 구간을 돌파!',
    fromTurn: 5,
    toTurn: 6,
    stageTwist: '전(轉) 반전 — 바람과 날씨가 판을 뒤집습니다',
    tip: '🎒 전(轉): 반전 구간! 바람과 날씨를 읽으세요!',
  },
  {
    key: 'ketsu',
    label: '결(結)',
    title: '결 · 숙련 시험과 보상',
    objective: '치명타 · 콤보로 숙련을 증명하고 보상을 받으세요',
    fromTurn: 7,
    toTurn: Infinity,
    masteryTest: true,
    tip: '🎒 결(結): 숙련 시험! 치명타·콤보로 보너스 획득!',
  },
];

export function getSawtoothTurnConfig(turnNumber = 1, performanceBias = 0) {
  const idx = Math.max(0, (Math.max(1, turnNumber) - 1) % SAWTOOTH_DIFFICULTY_CURVE.length);
  const base = SAWTOOTH_DIFFICULTY_CURVE[idx];
  // 성과 기반 DDA: 연승·체력 우위면 살짝 조이고, 밀리면 완화한다(범위 -0.15 ~ +0.10).
  const bias = Math.max(-0.15, Math.min(0.10, Number(performanceBias) || 0));
  const tension = Math.max(0.1, Math.min(1.0, base.tension + bias));
  // tension 0.2 → 노이즈 1.45x(쉬움), tension 1.0 → 0.70x(긴장)
  const aiNoiseMult = Math.max(0.65, Math.min(1.5, 1.65 - tension * 0.95));
  return {
    wave: idx + 1,
    tension: Number(tension.toFixed(2)),
    aiNoiseMult: Number(aiNoiseMult.toFixed(2)),
    breather: Boolean(base.breather) && bias >= -0.1,
    label: base.breather ? '휴식 웨이브' : tension >= 0.8 ? '긴장 웨이브' : '상승 웨이브',
  };
}

export function getKishotenketsuStage(turnNumber = 1) {
  const t = Math.max(1, Number(turnNumber) || 1);
  return KISHOTENKETSU_STAGES.find((stage) => t >= stage.fromTurn && t <= stage.toTurn)
    || KISHOTENKETSU_STAGES[KISHOTENKETSU_STAGES.length - 1];
}
