// 볼탱이 대전 — Transient 햅틱 유틸 (10~20ms)
// Android는 HapticFeedbackConstants(KEYBOARD_TAP/VIRTUAL_KEY/CONTEXT_CLICK) 권장 API를 우선 사용하고,
// 브리지가 없으면 WebView Vibration API(navigator.vibrate 10~20ms)로 폴백한다.
// 진동 길이 20ms 초과(Continuous)는 충전·드래그 같은 지속 동작에만 허용한다.
export const HAPTIC_TRANSIENT_MS = {
  tick: 10,
  hit: 15,
  crit: 18,
};

export function hapticFeedback(kind = 'tick') {
  const style = kind === 'crit'
    ? 'HapticFeedbackConstants.CONTEXT_CLICK'
    : kind === 'hit'
      ? 'HapticFeedbackConstants.VIRTUAL_KEY'
      : 'HapticFeedbackConstants.KEYBOARD_TAP';
  try {
    if (typeof window !== 'undefined' && typeof window.AndroidBridge?.performHapticFeedback === 'function') {
      window.AndroidBridge.performHapticFeedback(style);
      return true;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      if (kind === 'crit') navigator.vibrate(18);
      else if (kind === 'hit') navigator.vibrate(15);
      else navigator.vibrate(10);
      return true;
    }
  } catch {
    // 햅틱 미지원 환경은 조용히 무시
  }
  return false;
}

export function hapticTick() {
  return hapticFeedback('tick');
}

export function hapticHit() {
  return hapticFeedback('hit');
}

export function hapticCrit() {
  return hapticFeedback('crit');
}
