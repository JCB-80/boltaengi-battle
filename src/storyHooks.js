// 볼탱이 대전 — 스토리 훅 UI (story_writer.py + Azure OpenAI gpt-5-mini 생성 팩 연동)
// 레포 루트의 boltaengi-battle.story.json(opening_hook 3컷/15초·28자 이내, character_barks)을 불러와
// 오프닝 1~2줄 훅과 전투 중 짧은 바크를 비차단 토스트로 보여 준다. 모든 컷은 스킵 가능.

const STORY_PACK_URL = './docs/story/boltaengi-battle.story.json';

let storyPack = null;
let packPromise = null;
let hookTimer = null;
let barkTimer = null;
let hookHiddenAt = 0;
const barkHistory = new Map();

export function loadStoryPack(url = STORY_PACK_URL) {
  if (packPromise) return packPromise;
  packPromise = fetch(url, { cache: 'no-cache' })
    .then((res) => (res.ok ? res.json() : null))
    .then((doc) => {
      if (doc && doc.opening_hook && Array.isArray(doc.opening_hook.cuts)) {
        storyPack = doc;
      }
      return storyPack;
    })
    .catch(() => null);
  return packPromise;
}

export function getStoryPack() {
  return storyPack;
}

function ensureStoryDom() {
  let overlay = document.getElementById('storyHookOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'storyHookOverlay';
    overlay.className = 'story-hook-overlay hidden';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    const card = document.createElement('div');
    card.className = 'story-hook-card';
    const speaker = document.createElement('span');
    speaker.className = 'story-hook-speaker';
    const line = document.createElement('p');
    line.className = 'story-hook-line';
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'story-hook-skip';
    skip.textContent = '건너뛰기';
    skip.addEventListener('click', () => hideOpeningHook());
    card.append(speaker, line, skip);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) hideOpeningHook();
    });
    document.body.appendChild(overlay);
  }
  let toast = document.getElementById('storyBarkToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'storyBarkToast';
    toast.className = 'story-bark-toast hidden';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }
  return { overlay, toast };
}

export function hideOpeningHook() {
  if (hookTimer) {
    clearTimeout(hookTimer);
    hookTimer = null;
  }
  const overlay = document.getElementById('storyHookOverlay');
  if (overlay) overlay.classList.add('hidden');
  hookHiddenAt = Date.now();
}

export async function showOpeningHook({ force = false } = {}) {
  if (!force && Date.now() - hookHiddenAt < 25000) return; // 같은 판에서 반복 노출 방지
  const pack = storyPack || (await loadStoryPack());
  if (!pack) return;
  const cuts = pack.opening_hook.cuts.slice(0, 3);
  if (!cuts.length) return;
  const { overlay } = ensureStoryDom();
  const speakerEl = overlay.querySelector('.story-hook-speaker');
  const lineEl = overlay.querySelector('.story-hook-line');
  overlay.classList.remove('hidden');
  let i = 0;
  const showNext = () => {
    if (i >= cuts.length) {
      hideOpeningHook();
      return;
    }
    const cut = cuts[i++];
    speakerEl.textContent = cut.speaker || '해설';
    lineEl.textContent = cut.line || '';
    hookTimer = setTimeout(showNext, 1700);
  };
  showNext();
}

export function pickBark(characterName, event) {
  if (!storyPack) return null;
  const list = storyPack.character_barks || [];
  const match = list.find((c) => c.name === characterName)
    || list.find((c) => characterName && (characterName.includes(c.name) || c.name.includes(characterName)));
  if (!match) return null;
  const lines = match.barks?.[event]?.lines || [];
  if (!lines.length) return null;
  const key = `${match.name}:${event}`;
  const idx = (barkHistory.get(key) || 0) % lines.length;
  barkHistory.set(key, idx + 1);
  return { speaker: match.name, line: lines[idx] };
}

export function showBark(characterName, event) {
  const bark = pickBark(characterName, event);
  if (!bark) return false;
  const { toast } = ensureStoryDom();
  toast.textContent = `${bark.speaker}: ${bark.line}`;
  toast.classList.remove('hidden');
  if (barkTimer) clearTimeout(barkTimer);
  barkTimer = setTimeout(() => toast.classList.add('hidden'), 1900);
  return true;
}

export function initStoryHooks({ engine }) {
  void loadStoryPack();
  if (!engine) return;
  let enterShown = false;
  engine.onStoryEvent = (evt) => {
    if (!evt || !evt.type) return;
    if (evt.type === 'enter') {
      if (enterShown) return;
      enterShown = true;
      showBark(evt.actor?.spec?.name, 'enter');
    } else if (evt.type === 'attack') {
      showBark(evt.actor?.spec?.name, 'attack');
    } else if (evt.type === 'hit' || evt.type === 'crit') {
      showBark(evt.cart?.spec?.name, 'hit');
    } else if (evt.type === 'kill') {
      showBark(evt.actor?.spec?.name, 'kill');
      showBark(evt.cart?.spec?.name, 'down');
    } else if (evt.type === 'victory') {
      showBark(evt.actor?.spec?.name, 'kill');
    }
  };
  // 새 판이 시작되면 다시 입장 대사 허용
  const originalStartMatch = engine.startMatch.bind(engine);
  engine.startMatch = (opts) => {
    enterShown = false;
    return originalStartMatch(opts);
  };
}
